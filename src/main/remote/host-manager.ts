import { app, clipboard, dialog, safeStorage } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { basename, extname, join } from 'node:path';
import { z } from 'zod';
import type {
  HostContext,
  HostManagementSnapshot,
  LocalHostSettings,
  RemoteHostRecord,
} from '../../shared/remote-host';
import { DEFAULT_HOST_AVATAR, YSRP_PATH } from '../../shared/remote-host';
import type { Service } from '../service';
import { clipboardFiles } from '../clipboard-files';
import {
  RemoteHostClient,
  normalizeRemoteUrl,
  type RemoteClientRecord,
  type WelcomeInfo,
} from './host-client';
import { RemoteHostServer, type DeviceRecord } from './host-server';
import { createServiceHostAdapter } from './service-host-adapter';
import { WebHost, webConfig, type WebConfig } from './web-host';

interface StoredRemote extends RemoteHostRecord {
  tokenCipherText: string;
}

interface StoredConfiguration {
  web?: WebConfig;
  hostId: string;
  settings: LocalHostSettings;
  devices: DeviceRecord[];
  remotes: StoredRemote[];
}

const avatarSchema = z
  .string()
  .trim()
  .max(250_000)
  .refine(
    (value) => !value || value.startsWith('host:') || /^data:image\/(png|jpeg|webp);base64,/.test(value),
    '无效的主机头像格式',
  );
const connectionTypeSchema = z.enum(['direct', 'lan', 'server', 'nat', 'cloud']);

const defaultSettings = (): LocalHostSettings => ({
  enabled: false,
  name: hostname() || 'YiSpace 主机',
  avatar: DEFAULT_HOST_AVATAR,
  port: 17788,
  externalUrl: '',
});
const settingsSchema = z
  .object({
    enabled: z.boolean(),
    name: z.string().trim().min(1).max(80),
    avatar: avatarSchema.optional(),
    port: z.number().int().min(1024).max(65535),
    externalUrl: z.string().trim().max(2048),
  })
  .strict();
const platform = process.platform === 'android' ? 'android' : 'yispace-desktop';

export class HostManager {
  private readonly configPath: string;
  private readonly hostId: string;
  private settings: LocalHostSettings;
  private devices: DeviceRecord[];
  private remotes = new Map<string, RemoteHostRecord & { deviceToken: string }>();
  private clients = new Map<string, RemoteHostClient>();
  private activeHostId = 'local';
  private readonly server: RemoteHostServer;
  private readonly web: WebHost;
  private webSettings?: WebConfig;

  constructor(
    private readonly service: Service,
    root: string,
    private readonly onUiEvent: (
      event: 'changed' | 'work' | 'terminal' | 'host-status',
      data?: unknown,
    ) => void,
  ) {
    this.configPath = join(root, 'config', 'remote-hosts.json');
    const stored = this.readConfiguration();
    this.hostId = stored.hostId;
    this.settings = stored.settings;
    this.devices = stored.devices;
    this.webSettings = stored.web;
    this.web = new WebHost({
      service,
      hostName: () => this.settings.name,
      encrypt: (value) => {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全凭据存储不可用');
        return safeStorage.encryptString(value).toString('base64');
      },
      decrypt: (value) => safeStorage.decryptString(Buffer.from(value, 'base64')),
      save: (config) => {
        const previous = this.webSettings;
        this.webSettings = config;
        try {
          this.persist();
        } catch (error) {
          this.webSettings = previous;
          throw error;
        }
      },
      notify: () => this.notify(false),
    }, this.webSettings);
    for (const remote of stored.remotes) {
      try {
        const deviceToken = safeStorage.decryptString(Buffer.from(remote.tokenCipherText, 'base64'));
        const { tokenCipherText: _tokenCipherText, ...record } = remote;
        this.remotes.set(remote.id, { ...record, deviceToken });
      } catch {
        const { tokenCipherText: _tokenCipherText, ...record } = remote;
        this.remotes.set(remote.id, { ...record, deviceToken: '' });
      }
    }
    this.server = new RemoteHostServer({
      application: createServiceHostAdapter(service),
      hostId: this.hostId,
      hostName: () => this.settings.name,
      hostAvatar: () => this.settings.avatar || DEFAULT_HOST_AVATAR,
      appVersion: app.getVersion(),
      devices: () => this.devices,
      saveDevices: (devices) => {
        this.devices = devices;
        this.persist();
      },
    });
    this.server.on('status', () => this.notify(false));
  }

  async start() {
    this.web.start();
    if (!this.settings.enabled) return;
    await this.server.start(this.settings.port).catch((error: unknown) => {
      this.service.logs.write('error', 'host.server.startFailed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  get isRemote() {
    return this.activeHostId !== 'local';
  }

  async stop() {
    this.web.stop();
    for (const client of this.clients.values()) client.stop(true);
    this.clients.clear();
    await this.server.stop();
  }

  async call(method: string, input?: unknown): Promise<unknown> {
    if (method.startsWith('host.')) return this.callLocal(method, input);
    if (!this.isRemote) return this.service.call(method, input);
    if (method.startsWith('terminal.worktree.') || method === 'git.worktree.repository')
      throw new Error('此操作仅允许在主机本机执行');
    if (method === 'directory.pick') throw new Error('请使用远程目录选择器');
    if (method === 'conversation.workspace' && (!input || typeof input !== 'object' || !('path' in input)))
      throw new Error('请先从远程主机选择工作目录');
    if (
      [
        'attachment.open',
        'attachment.reveal',
        'fileLink.open',
        'fileLink.reveal',
        'terminal.reveal',
      ].includes(method)
    )
      return '此路径位于远程主机，无法在本机文件管理器中打开';
    if (
      [
        'logs.open',
        'logs.location',
        'data.open',
        'codexImport.location',
        'plugin.import',
        'conversation.exportMarkdown',
        'terminal.acp.exportMarkdown',
      ].includes(method)
    )
      throw new Error('此操作需要在远程主机本机执行');
    if (
      [
        'avatar.pick',
        'clipboard.write',
        'clipboard.readText',
        'link.open',
        'update.page',
        'notifications.save',
        'learning.update',
      ].includes(method)
    )
      return this.service.call(method, input);
    const client = this.clients.get(this.activeHostId);
    if (!client || client.status !== 'online') throw new Error(client?.error ?? '远程主机未连接');
    if (method === 'snapshot') {
      const snapshot = await client.call<Record<string, unknown>>(method, input);
      const localSettings = this.service.store.state.settings;
      const remoteSettings =
        snapshot.settings && typeof snapshot.settings === 'object'
          ? (snapshot.settings as Record<string, unknown>)
          : {};
      return {
        ...snapshot,
        settings: {
          ...remoteSettings,
          notifications: localSettings.notifications,
          learning: localSettings.learning,
        },
        hostContext: this.context(),
      };
    }
    if (method === 'attachment.pick') {
      const remaining = z
        .object({ remaining: z.number().int().min(0).max(10) })
        .parse(input ?? { remaining: 10 }).remaining;
      const selected = await dialog.showOpenDialog({
        title: '选择要上传到远程主机的附件',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '所有文件', extensions: ['*'] }],
      });
      if (selected.canceled) return [];
      if (selected.filePaths.length > remaining) throw new Error(`还可添加 ${remaining} 个附件`);
      return this.importLocalFiles(client, selected.filePaths);
    }
    if (method === 'attachment.import') return this.importSources(client, input);
    if (method === 'attachment.clipboard') {
      const remaining = z
        .object({ remaining: z.number().int().min(0).max(10) })
        .parse(input ?? { remaining: 10 }).remaining;
      const paths = await clipboardFiles();
      if (paths.length) {
        if (paths.length > remaining) throw new Error(`还可添加 ${remaining} 个附件`);
        return { attachments: await this.importLocalFiles(client, paths), text: '' };
      }
      const image = await this.clipboardImage();
      if (image) {
        if (!remaining) throw new Error('当前输入不允许再添加附件');
        const imported = await client.call<unknown[]>('attachment.import', [
          { name: `截图-${Date.now()}.png`, data: image.toString('base64') },
        ]);
        return { attachments: imported, text: '' };
      }
      return { attachments: [], text: clipboard.readText() };
    }
    if (method === 'clipboard.terminal') {
      const paths = await clipboardFiles();
      if (paths.length) {
        const attachments = await this.importLocalFiles(client, paths);
        return { paths: attachments.map((attachment) => attachment.path) };
      }
      const image = await this.clipboardImage();
      if (image) {
        const [attachment] = await client.call<Array<{ path: string }>>('attachment.import', [
          { name: `截图-${Date.now()}.png`, data: image.toString('base64') },
        ]);
        return { paths: attachment ? [attachment.path] : [] };
      }
      return { text: clipboard.readText() };
    }
    return client.call(method, input);
  }

  context(): HostContext {
    if (this.activeHostId === 'local')
      return {
        mode: 'local',
        activeHostId: 'local',
        hostName: this.settings.name || '本机 YiSpace',
        avatar: this.settings.avatar || DEFAULT_HOST_AVATAR,
        connectionType: 'direct',
        status: 'local',
      };
    const client = this.clients.get(this.activeHostId);
    const remote = this.remotes.get(this.activeHostId);
    return (
      client?.context(this.activeHostId) ?? {
        mode: 'remote',
        activeHostId: this.activeHostId,
        hostName: remote?.name ?? '远程主机',
        avatar: remote?.avatar,
        connectionType: remote?.connectionType ?? 'direct',
        address: remote?.url,
        status: 'offline',
      }
    );
  }

  snapshot(): HostManagementSnapshot {
    const remotes = [...this.remotes.values()].map(({ deviceToken: _token, ...record }) => {
      const client = this.clients.get(record.id);
      return {
        ...record,
        connectionType: record.connectionType ?? 'direct',
        status: client?.status ?? record.status,
        latencyMs: client?.latencyMs,
        error: client?.error,
      };
    });
    return {
      settings: { ...this.settings, avatar: this.settings.avatar || DEFAULT_HOST_AVATAR },
      web: this.web.snapshot(),
      hostId: this.hostId,
      localAddress: this.localAddress(),
      serverStatus: this.server.status,
      serverError: this.server.error,
      devices: this.server.authorizedDevices(),
      remotes,
      context: this.context(),
    };
  }

  private async callLocal(method: string, input: unknown) {
    switch (method) {
      case 'host.get':
        return this.snapshot();
      case 'host.context':
        return this.context();
      case 'host.web.configure':
        return this.web.configure(input);
      case 'host.web.password':
        return this.web.rotatePassword();
      case 'host.web.workAccess':
        this.web.setWorkAccess(z.boolean().parse(input));
        return this.snapshot();
      case 'host.web.enabled':
        this.web.setEnabled(z.boolean().parse(input));
        return this.snapshot();
      case 'host.web.forget':
        this.web.forget();
        return this.snapshot();
      case 'host.local.save': {
        const next = settingsSchema.parse(input);
        if (next.externalUrl) {
          next.externalUrl = normalizeRemoteUrl(next.externalUrl);
        }
        const prev = this.settings;
        const serverConfigChanged =
          prev.enabled !== next.enabled ||
          (next.enabled && (prev.port !== next.port || this.server.status !== 'online'));
        this.settings = { ...next, avatar: next.avatar || prev.avatar || DEFAULT_HOST_AVATAR };
        this.persist();
        if (serverConfigChanged) {
          await this.server.stop();
          if (this.settings.enabled) await this.server.start(this.settings.port);
        }
        this.notify(false);
        return this.snapshot();
      }
      case 'host.pair.generate': {
        if (!this.settings.enabled || this.server.status !== 'online')
          throw new Error('请先开启 YiSpace 主机服务');
        const pairing = this.server.generatePairingCode();
        const url = this.settings.externalUrl.trim()
          ? normalizeRemoteUrl(this.settings.externalUrl)
          : normalizeRemoteUrl(`ws://${this.localAddress()}:${this.settings.port}${YSRP_PATH}`);
        const pairString = `yispace://pair?${new URLSearchParams({ url, code: pairing.code })}`;
        return { ...pairing, url, pairString };
      }
      case 'host.device.revoke': {
        const id = z.string().min(1).max(100).parse(input);
        this.server.revoke(id);
        return this.snapshot();
      }
      case 'host.remote.pair':
        return this.pairRemote(input);
      case 'host.remote.update': {
        const p = z
          .object({
            id: z.string().min(1),
            url: z.string().min(1),
            name: z.string().trim().min(1).max(80),
            avatar: avatarSchema.optional(),
            connectionType: connectionTypeSchema.optional(),
          })
          .strict()
          .parse(input);
        const remote = this.remotes.get(p.id);
        if (!remote) throw new Error('远程主机不存在');
        const url = normalizeRemoteUrl(p.url);
        const urlChanged = url !== remote.url;
        if (urlChanged) {
          this.clients.get(p.id)?.stop();
          this.clients.delete(p.id);
        }
        Object.assign(remote, {
          url,
          name: p.name,
          ...(p.avatar !== undefined ? { avatar: p.avatar || DEFAULT_HOST_AVATAR } : {}),
          ...(p.connectionType !== undefined ? { connectionType: p.connectionType } : {}),
          updatedAt: Date.now(),
          ...(urlChanged ? { status: 'offline' as const } : {}),
        });
        const existingClient = this.clients.get(p.id);
        if (existingClient) {
          existingClient.record.name = remote.name;
          existingClient.record.avatar = remote.avatar;
          existingClient.record.connectionType = remote.connectionType;
        }
        this.persist();
        this.notify(false);
        return this.snapshot();
      }
      case 'host.remote.delete': {
        const id = z.string().min(1).parse(input);
        this.clients.get(id)?.stop(true);
        this.clients.delete(id);
        this.remotes.delete(id);
        if (this.activeHostId === id) this.activeHostId = 'local';
        this.persist();
        this.notify();
        return this.snapshot();
      }
      case 'host.remote.reconnect': {
        const id = z.string().min(1).parse(input);
        const remote = this.remotes.get(id);
        if (!remote) throw new Error('远程主机不存在');
        const client = this.client(remote);
        return client.connect().then(() => this.snapshot());
      }
      case 'host.switch': {
        const id = z.string().min(1).parse(input);
        if (id === 'local') {
          this.activeHostId = 'local';
          this.notify();
          return this.context();
        }
        const remote = this.remotes.get(id);
        if (!remote) throw new Error('远程主机不存在');
        this.activeHostId = id;
        this.notify();
        try {
          await this.client(remote).connect();
        } catch {
          // Preserve the selected host so its connection status and retry action remain visible.
        }
        this.notify();
        return this.context();
      }
      case 'host.remote.repair': {
        const p = z
          .object({
            id: z.string().min(1),
            url: z.string().min(1),
            pairingCode: z.string().min(1),
            name: z.string().trim().max(80).optional(),
            avatar: avatarSchema.optional(),
            connectionType: connectionTypeSchema.optional(),
          })
          .strict()
          .parse(input);
        if (!this.remotes.has(p.id)) throw new Error('远程主机不存在');
        return this.pairRemote({ ...p, replaceId: p.id });
      }
      default:
        throw new Error(`不支持的主机操作：${method}`);
    }
  }

  private async pairRemote(input: unknown) {
    if (!safeStorage.isEncryptionAvailable())
      throw new Error('系统安全凭据存储不可用，无法安全保存远程设备凭证');
    const p = z
      .object({
        url: z.string().min(1).max(2048),
        pairingCode: z.string().min(1).max(64),
        name: z.string().trim().max(80).default(''),
        avatar: avatarSchema.optional(),
        connectionType: connectionTypeSchema.default('direct'),
        replaceId: z.string().optional(),
      })
      .strict()
      .parse(input);
    if (p.replaceId && !this.remotes.has(p.replaceId)) throw new Error('要替换的远程主机不存在');
    const previousRemote = p.replaceId ? this.remotes.get(p.replaceId) : undefined;
    if (p.replaceId) {
      this.clients.get(p.replaceId)?.stop(true);
      this.clients.delete(p.replaceId);
      const previous = this.remotes.get(p.replaceId)!;
      previous.status = 'offline';
    }
    const remote: RemoteHostRecord & { deviceToken: string } = {
      id: p.replaceId ?? randomUUID(),
      name: p.name || previousRemote?.name || '新 YiSpace 主机',
      avatar: p.avatar || previousRemote?.avatar,
      connectionType: p.connectionType ?? previousRemote?.connectionType ?? 'direct',
      url: normalizeRemoteUrl(p.url),
      status: 'connecting',
      updatedAt: Date.now(),
      deviceToken: '',
    };
    const client = this.client(remote);
    let welcome: WelcomeInfo;
    try {
      welcome = await client.connect(p.pairingCode);
    } catch (error) {
      client.stop(true);
      this.clients.delete(remote.id);
      throw error;
    }
    if (!welcome.deviceToken) throw new Error('远程主机没有签发设备凭证');
    remote.deviceToken = welcome.deviceToken;
    remote.name = p.name || welcome.host.hostName;
    remote.avatar = p.avatar || previousRemote?.avatar || welcome.host.hostAvatar || 'host:desktop';
    remote.hostId = welcome.host.hostId;
    remote.appVersion = welcome.host.appVersion;
    remote.platform = welcome.host.platform;
    remote.status = 'online';
    client.record.name = remote.name;
    client.record.avatar = remote.avatar;
    this.remotes.set(remote.id, remote);
    this.persist();
    this.notify();
    return this.snapshot();
  }

  private client(remote: RemoteHostRecord & { deviceToken: string }) {
    let client = this.clients.get(remote.id);
    if (client) return client;
    const record: RemoteClientRecord = {
      id: remote.id,
      name: remote.name,
      avatar: remote.avatar,
      connectionType: remote.connectionType ?? 'direct',
      url: remote.url,
      deviceToken: remote.deviceToken,
      hostId: remote.hostId,
      appVersion: remote.appVersion,
      platform: remote.platform,
    };
    client = new RemoteHostClient(record, {
      appVersion: app.getVersion(),
      deviceName: this.settings.name || hostname() || 'YiSpace 桌面端',
      platform,
      onStatus: (status, details) => {
        const statusChanged = remote.status !== status;
        remote.status = status;
        if (details?.host) {
          remote.hostId = details.host.hostId;
          remote.name = remote.name || details.host.hostName;
          if (!remote.avatar && details.host.hostAvatar) {
            remote.avatar = details.host.hostAvatar;
            record.avatar = remote.avatar;
          }
          remote.appVersion = details.host.appVersion;
          remote.platform = details.host.platform;
        }
        if (details?.error) remote.error = details.error;
        if (details?.latencyMs !== undefined) remote.latencyMs = details.latencyMs;
        remote.updatedAt = Date.now();
        if (record.deviceToken && record.deviceToken !== remote.deviceToken)
          remote.deviceToken = record.deviceToken;
        if (details?.host || status === 'revoked' || (statusChanged && status === 'reconnecting'))
          this.persist();
        this.notify(statusChanged || !!details?.host);
      },
      onEvent: (event, data) => {
        if (this.activeHostId !== remote.id) return;
        if (event === 'state.changed') this.onUiEvent('changed');
        else if (event === 'work.updated') this.onUiEvent('work', data);
        else if (event === 'terminal.event') this.onUiEvent('terminal', data);
        else if (event === 'host.closing') this.notify();
      },
    });
    this.clients.set(remote.id, client);
    return client;
  }

  private importSources(client: RemoteHostClient, input: unknown) {
    const sources = z
      .array(
        z.union([
          z.object({ path: z.string().min(1).max(32000) }).strict(),
          z.object({ name: z.string().min(1).max(255), data: z.string().max(36 * 1024 * 1024) }).strict(),
        ]),
      )
      .min(1)
      .max(10)
      .parse(input);
    const imported = sources.map((source) => {
      if ('data' in source) return source;
      const stat = statSync(source.path);
      if (!stat.isFile()) throw new Error(`${basename(source.path)}：远程上传仅支持普通文件`);
      if (stat.size > 25 * 1024 * 1024) throw new Error(`${basename(source.path)} 超过 25 MB 限制`);
      return { name: basename(source.path), data: readFileSync(source.path).toString('base64') };
    });
    return client.call('attachment.import', imported);
  }

  private async importLocalFiles(client: RemoteHostClient, files: string[]) {
    if (files.length > 10) throw new Error('一次最多 10 个附件');
    const imports = files.map((path) => {
      const stat = statSync(path);
      if (!stat.isFile()) throw new Error(`${basename(path)}：远程上传仅支持普通文件`);
      const extension = extname(path).toLowerCase();
      const max = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'].includes(extension) ? 10 : 25;
      if (stat.size > max * 1024 * 1024) throw new Error(`${basename(path)} 超过 ${max} MB 限制`);
      return { name: basename(path), data: readFileSync(path).toString('base64') };
    });
    return client.call<Array<{ path: string }>>('attachment.import', imports);
  }

  private localAddress() {
    for (const addresses of Object.values(networkInterfaces())) {
      for (const address of addresses ?? [])
        if (address.family === 'IPv4' && !address.internal) return address.address;
    }
    return '127.0.0.1';
  }

  private async clipboardImage() {
    const item = (await clipboard.read()).find((entry) => entry.types.includes('image/png'));
    if (!item) return undefined;
    return Buffer.from(await (await item.getType('image/png')).arrayBuffer());
  }

  private readConfiguration(): StoredConfiguration {
    const fallback: StoredConfiguration = {
      hostId: `host_${randomUUID()}`,
      settings: defaultSettings(),
      devices: [],
      remotes: [],
    };
    if (!existsSync(this.configPath)) return fallback;
    try {
      const parsed = JSON.parse(readFileSync(this.configPath, 'utf8')) as Partial<StoredConfiguration>;
      return {
        hostId: typeof parsed.hostId === 'string' ? parsed.hostId : fallback.hostId,
        web: webConfig.safeParse(parsed.web).data,
        settings: settingsSchema.parse({ ...defaultSettings(), ...(parsed.settings ?? {}) }),
        devices: Array.isArray(parsed.devices) ? parsed.devices : [],
        remotes: Array.isArray(parsed.remotes)
          ? parsed.remotes.map((item) => ({ ...item, connectionType: item.connectionType ?? 'direct' }))
          : [],
      };
    } catch {
      return fallback;
    }
  }

  private persist() {
    mkdirSync(join(this.configPath, '..'), { recursive: true });
    if (
      !safeStorage.isEncryptionAvailable() &&
      [...this.remotes.values()].some((remote) => remote.deviceToken)
    )
      throw new Error('系统安全凭据存储不可用，无法保存远程主机凭证');
    const remotes: StoredRemote[] = [...this.remotes.values()].map(({ deviceToken, ...record }) => ({
      ...record,
      tokenCipherText: deviceToken ? safeStorage.encryptString(deviceToken).toString('base64') : '',
    }));
    const value: StoredConfiguration = {
      hostId: this.hostId,
      web: this.webSettings,
      settings: this.settings,
      devices: this.devices,
      remotes,
    };
    writeFileSync(`${this.configPath}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
    renameSync(`${this.configPath}.tmp`, this.configPath);
  }

  private notify(refreshSnapshot = true) {
    this.onUiEvent('host-status', this.context());
    if (refreshSnapshot && (!this.isRemote || this.context().status === 'online')) this.onUiEvent('changed');
  }
}
