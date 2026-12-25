import { randomBytes, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { z } from 'zod';
import {
  generateWebPassword,
  validateWebPassword,
  type WebHostStatus,
  type WebLicense,
} from '../../shared/remote-host';
import type { Service } from '../service';
import { webChat } from './web-chat';
import { WebWork } from './web-work';

const enrollment = z
  .object({
    origin: z.string().trim().min(1).max(2048),
    username: z.string().trim().min(1).max(64),
    invite: z.string().trim().min(1).max(256).optional(),
    password: z.string().max(128).optional(),
    keepPassword: z.boolean().optional(),
  })
  .strict();

const licenseSchema = z.object({
  status: z.enum(['active', 'expired', 'disabled']),
  expiresAt: z.number().int().positive().max(253402300799999).nullable(),
  maxDevices: z.number().int().min(1).max(1000).optional(),
});

const licenseMessages = {
  expired: 'YiSpace Web授权码已到期，请联系管理员续期或更换授权码。',
  disabled: 'YiSpace Web授权码已禁用，请联系管理员或更换授权码。',
};

export const webConfig = z
  .object({
    origin: z
      .string()
      .max(2048)
      .refine((value) => {
        try {
          return webOrigin(value) === value;
        } catch {
          return false;
        }
      }),
    username: z.string().min(1).max(64),
    enabled: z.boolean(),
    encrypted: z.string().min(1),
    generated: z.literal(true).optional(),
    workAccess: z.boolean().optional(),
    license: licenseSchema.optional(),
    space: z
      .string()
      .regex(/^[\w-]{24}$/)
      .optional(),
  })
  .strict();
export type WebConfig = z.infer<typeof webConfig>;

interface WebOptions {
  service: Service;
  hostName: () => string;
  encrypt: (value: string) => string;
  decrypt: (value: string) => string;
  save: (config?: WebConfig) => void;
  notify: () => void;
}

export function webOrigin(input: string) {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('请填写服务地址');
  let normalized = trimmed;
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(normalized);
  const isBareHostWithPort = /^(?:localhost|127\.0\.0\.1|\[::1\]|[a-zA-Z0-9.-]+):\d+(?:\/|$)/i.test(normalized);
  if (!hasScheme || isBareHostWithPort) {
    const isLocal = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(normalized);
    normalized = `${isLocal ? 'http' : 'https'}://${normalized}`;
  }
  const url = new URL(normalized);
  if (url.protocol === 'wss:') url.protocol = 'https:';
  if (url.protocol === 'ws:') url.protocol = 'http:';
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw new Error('公网服务请使用 HTTPS 或 WSS 地址');
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('请只填写服务根地址，例如 https://yispace.chat');
  return url.origin;
}

export class WebHost {
  private socket?: WebSocket;
  private work?: WebWork;
  private retry?: NodeJS.Timeout;
  private refresh?: NodeJS.Timeout;
  private attempt = 0;
  private status: WebHostStatus['status'] = 'stopped';
  private error?: string;
  private generation = 0;
  private cancelSetup?: (error: Error) => void;
  private readonly scopes = new Set<string>();

  constructor(
    private readonly options: WebOptions,
    private config?: WebConfig,
  ) {}

  snapshot(): WebHostStatus {
    const config = this.config;
    return {
      enabled: !!config?.enabled,
      workAccess: !!config?.workAccess,
      status: this.status,
      license: config?.license,
      error: this.error,
      origin: config?.origin,
      username: config?.username,
      address: config?.space ? `${config.origin}/web/user/${config.space}/` : undefined,
    };
  }

  async configure(input: unknown) {
    if (this.cancelSetup) throw new Error('正在验证 Web 配置，请稍候');
    const result = enrollment.safeParse(input);
    if (!result.success) throw new Error('请填写服务地址、Web 服务授权码和登录用户名');
    const { username, keepPassword } = result.data;
    const origin = webOrigin(result.data.origin);
    const current = this.config ? JSON.parse(this.options.decrypt(this.config.encrypted)) : undefined;
    const previous = this.config?.origin === origin ? this.config : undefined;
    const existing = previous ? current : undefined;
    const invite = result.data.invite ?? current?.invite;
    if (!invite) throw new Error('请填写 Web 服务授权码');

    let password = '';
    let salt: string;
    let verifier: string;
    const generation = ++this.generation;
    if (keepPassword && !result.data.password) {
      if (!current?.salt || !current?.verifier) throw new Error('请填写登录密码');
      salt = current.salt;
      verifier = current.verifier;
    } else {
      password = result.data.password !== undefined ? result.data.password : generateWebPassword();
      const passwordCheck = validateWebPassword(password);
      if (!passwordCheck.ok) throw new Error(passwordCheck.message);
      salt = randomBytes(16).toString('hex');
      verifier = ((await promisify(scrypt)(password, salt, 64)) as Buffer).toString('hex');
      if (generation !== this.generation) throw new Error('配置已变更，请重试');
    }

    const encrypted = this.options.encrypt(
      JSON.stringify({
        key: existing?.key ?? randomBytes(32).toString('base64url'),
        invite,
        salt,
        verifier,
      }),
    );
    const config: WebConfig = {
      origin,
      username,
      enabled: true,
      encrypted,
      generated: true,
      workAccess: previous?.workAccess ?? false,
      space: previous?.space,
    };
    if (this.options.service.store.state.settings.signedOut) throw new Error('请先在本机登录 YiSpace');
    this.stop();
    const setup = this.generation;
    this.options.service.store.on('changed', this.storeChanged);
    try {
      await new Promise<void>((resolve, reject) => {
        this.cancelSetup = reject;
        this.connect(config, true, resolve);
      });
    } catch (error) {
      if (setup === this.generation) this.start();
      throw error;
    }
    return { password };
  }

  rotatePassword() {
    if (!this.config || this.status !== 'online') throw new Error('请先连接 YiSpace Web');
    const { origin, username, encrypted } = this.config;
    const { invite } = JSON.parse(this.options.decrypt(encrypted));
    return this.configure({ origin, username, invite, password: generateWebPassword() });
  }

  setEnabled(enabled: boolean) {
    if (!this.config) throw new Error('请先设置 YiSpace Web 服务');
    if (!enabled) this.stop();
    const config = { ...this.config, enabled };
    this.options.save(config);
    this.config = config;
    if (enabled) this.start(true);
    else this.options.notify();
  }

  setWorkAccess(workAccess: boolean) {
    if (this.cancelSetup) throw new Error('正在验证 Web 配置，请稍候');
    if (!this.config) throw new Error('请先设置 YiSpace Web 服务');
    const config = { ...this.config, workAccess };
    this.options.save(config);
    this.config = config;
    this.work?.setAccess(workAccess);
    this.changed('terminals', 'tasks');
    this.options.notify();
  }

  forget() {
    this.stop();
    this.options.save(undefined);
    this.config = undefined;
    this.options.notify();
  }

  start(takeover = false) {
    this.stop();
    if (!this.config?.enabled) {
      const state = this.config?.license?.status;
      if (state && state !== 'active') this.setStatus(state, licenseMessages[state]);
      return;
    }
    if (this.options.service.store.state.settings.signedOut) {
      this.options.service.store.on('changed', this.resume);
      return;
    }
    if (!this.config.generated)
      return this.setStatus('error', '请重新填写管理员发放的对接码并保存，以生成新的网页登录密码。');
    this.options.service.store.on('changed', this.storeChanged);
    this.connect(this.config, takeover);
  }

  stop() {
    this.generation++;
    this.cancelSetup?.(new Error('已取消 Web 配置验证'));
    this.cancelSetup = undefined;
    clearTimeout(this.retry);
    clearTimeout(this.refresh);
    this.refresh = undefined;
    this.scopes.clear();
    this.attempt = 0;
    const socket = this.socket;
    this.socket = undefined;
    this.work?.dispose();
    this.work = undefined;
    socket?.terminate();
    this.options.service.store.off('changed', this.storeChanged);
    this.options.service.store.off('changed', this.resume);
    this.options.service.connections.off('changed', this.connectionsChanged);
    this.setStatus('stopped');
  }

  private setStatus(status: WebHostStatus['status'], error?: string) {
    this.status = status;
    this.error = error;
    this.options.notify();
  }

  private inactiveLicense(license: WebLicense) {
    if (license.status === 'active') return;
    const message = licenseMessages[license.status];
    if (this.cancelSetup) {
      this.cancelSetup(new Error(message));
      this.socket?.terminate();
      return;
    }
    this.stop();
    if (!this.config) return;
    this.config = { ...this.config, license, enabled: false };
    try {
      this.options.save(this.config);
    } catch {
      return this.setStatus(license.status, `${message} 无法保存开关状态。`);
    }
    this.setStatus(license.status, message);
  }

  private readonly resume = () => {
    if (!this.options.service.store.state.settings.signedOut) this.start();
  };

  private readonly connectionsChanged = () => this.changed('connections');

  private readonly storeChanged = (tables?: string[], conversationId?: string) => {
    if (this.options.service.store.state.settings.signedOut) return this.start();
    if (!tables) return this.changed('all');
    for (const table of tables) {
      if (['settings', 'agents', 'conversations', 'messages', 'runs'].includes(table)) this.changed('chats');
      if (['messages', 'attachments', 'interactions'].includes(table))
        this.changed(conversationId ? 'history:' + conversationId : 'history');
      if (['provider', 'agents', 'memories'].includes(table)) this.changed('contacts');
      if (['tasks', 'acpTasks'].includes(table)) this.changed('tasks');
      if (['terminals', 'terminalProjects'].includes(table)) this.changed('terminals');
      if (['schedules', 'plugins'].includes(table)) this.changed(table);
    }
  };

  private readonly changed = (...scopes: string[]) => {
    if (this.status !== 'online') return;
    for (const scope of scopes) this.scopes.add(scope);
    if (this.refresh) return;
    this.refresh = setTimeout(() => {
      this.refresh = undefined;
      if (this.status === 'online' && this.socket?.readyState === WebSocket.OPEN)
        this.socket.send(JSON.stringify({ type: 'changed', scopes: [...this.scopes] }));
      this.scopes.clear();
    }, 300);
  };

  private connect(config: WebConfig, takeover = false, configured?: () => void) {
    let socket: WebSocket;
    let credentials: string;
    try {
      credentials = this.options.decrypt(config.encrypted);
      const endpoint = webOrigin(config.origin).replace(/^http/, 'ws') + '/web/server';
      socket = new WebSocket(endpoint, {
        handshakeTimeout: 10000,
        maxPayload: 5 * 1024 * 1024,
        perMessageDeflate: {
          threshold: 1024,
          clientNoContextTakeover: true,
          serverNoContextTakeover: true,
          concurrencyLimit: 4,
          zlibDeflateOptions: { level: 3, memLevel: 7 },
        },
      });
    } catch {
      this.cancelSetup?.(new Error('无法读取连接配置，请检查服务地址和系统凭据存储'));
      this.setStatus('error', '无法读取连接配置，请清除后重新设置');
      return;
    }
    this.socket = socket;
    this.setStatus(this.attempt ? 'reconnecting' : 'connecting');
    let timeout = setTimeout(() => socket.terminate(), 15000);
    let pending = 0;
    const heartbeat = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => socket.terminate(), 65000);
    };
    const fail = (message: string) => {
      this.cancelSetup?.(new Error(message));
      this.setStatus('error', message);
      socket.terminate();
    };
    socket.once('open', () => {
      if (socket !== this.socket) return;
      try {
        socket.send(
          JSON.stringify({
            type: 'publish',
            v: 2,
            takeover,
            username: config.username,
            ...JSON.parse(credentials),
          }),
        );
        credentials = '';
      } catch {
        fail('连接配置无效，请清除后重新设置');
      }
    });
    socket.on('ping', () => {
      if (this.status === 'online') heartbeat();
    });
    socket.on('message', async (raw) => {
      if (socket !== this.socket || socket.readyState !== WebSocket.OPEN) return;
      let frame;
      try {
        frame = JSON.parse(raw.toString());
      } catch {
        return fail('Web 服务返回了未知格式');
      }
      if (frame?.type === 'license') {
        const result = licenseSchema.safeParse(frame.license);
        if (!result.success) return fail('Web 服务返回的授权信息无效');
        const license = result.data;
        if (license.status !== 'active') return this.inactiveLicense(license);
        if (this.status !== 'online' || !this.config) return fail('请先完成 Web 服务连接');
        const next = { ...this.config, license };
        try {
          this.options.save(next);
        } catch {
          return fail('无法保存 Web 授权信息');
        }
        this.config = next;
        this.options.notify();
        return;
      }
      if (frame?.type === 'replaced') {
        if (this.cancelSetup) return fail('当前 Web 发布连接已被替换，请检查主机配置');
        this.stop();
        this.config = { ...this.config!, enabled: false };
        try {
          this.options.save(this.config);
        } catch {
          return this.setStatus('error', '当前 Web 发布连接已被替换，本机已断开，但无法保存开关状态。');
        }
        return this.setStatus(
          'replaced',
          '当前 Web 发布连接已被替换，本机已断开。请检查主机配置后重新开启。',
        );
      }
      if (this.status !== 'online') {
        if (frame?.type === 'denied' && frame.reason === 'device_limit') {
          const { onlineDevices, maxDevices } = frame;
          const usage =
            Number.isSafeInteger(onlineDevices) && Number.isSafeInteger(maxDevices)
              ? `（${onlineDevices}/${maxDevices}）`
              : '';
          return fail(`当前授权码已达到最大在线主机数量${usage}，请先断开其他主机或联系管理员增加名额。`);
        }
        if (frame?.type === 'denied') return fail('服务拒绝连接，请检查管理员发放的对接码和服务版本');
        if (
          frame?.type !== 'ready' ||
          typeof frame.space !== 'string' ||
          !/^[\w-]{24}$/.test(frame.space) ||
          (config.space && config.space !== frame.space)
        )
          return fail('Web 服务返回的地址无效');
        if (this.options.service.store.state.settings.signedOut) return this.start();
        const parsed = licenseSchema.optional().safeParse(frame.license);
        if (!parsed.success || (parsed.data && parsed.data.status !== 'active'))
          return fail('Web 服务返回的授权信息无效');
        const license = parsed.data;
        if (
          configured ||
          !config.space ||
          config.license?.status !== license?.status ||
          config.license?.expiresAt !== license?.expiresAt ||
          config.license?.maxDevices !== license?.maxDevices
        ) {
          const next = { ...(configured ? config : this.config!), space: frame.space, license };
          try {
            this.options.save(next);
          } catch {
            return fail('无法保存 Web 地址');
          }
          this.config = next;
        }
        heartbeat();
        this.attempt = 0;
        this.options.service.connections.on('changed', this.connectionsChanged);
        this.work = new WebWork(
          this.options.service,
          !!this.config?.workAccess,
          () => this.changed('terminals'),
          (peer, event) => {
            if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
            if (socket.bufferedAmount > 8 * 1024 * 1024) return socket.terminate();
            socket.send(JSON.stringify({ type: 'work', peer, event }), {
              compress:
                event.type !== 'data' ||
                (typeof event.data === 'string' && Buffer.byteLength(event.data) >= 1024),
            });
          },
        );
        this.cancelSetup = undefined;
        this.setStatus('online');
        configured?.();
        return;
      }
      if (frame?.type === 'unwatch') return this.work?.detach(frame.peer);
      if (frame?.type !== 'req' || typeof frame.id !== 'string' || frame.id.length > 64) return;
      if (pending >= 16 || socket.bufferedAmount > 8 * 1024 * 1024) return socket.terminate();
      pending++;
      const reply = (value: object) => {
        if (socket !== this.socket || socket.readyState !== WebSocket.OPEN) return;
        const body = JSON.stringify({ type: 'res', id: frame.id, ...value });
        socket.send(
          Buffer.byteLength(body) <= 4 * 1024 * 1024
            ? body
            : JSON.stringify({
                type: 'res',
                id: frame.id,
                ok: false,
                error: '此页面数据过多，请在桌面端查看',
              }),
          {
            compress:
              frame.action?.method !== 'chat.image' &&
              !(frame.action?.method === 'work' && frame.action.input?.op === 'image'),
          },
        );
      };
      try {
        const result =
          frame.action?.method === 'work' && this.work
            ? await this.work.call(frame.peer, frame.action.input)
            : await webChat(
                this.options.service,
                this.options.hostName(),
                frame.action,
                !!this.config?.workAccess,
              );
        reply({ ok: true, result });
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        reply({
          ok: false,
          error:
            /^[\u4e00-\u9fff]/.test(message) && !/[\\/]|https?:|token|secret/i.test(message)
              ? message.slice(0, 180)
              : '操作失败，请检查输入或在桌面端查看详情',
        });
      } finally {
        pending--;
      }
    });
    socket.on('error', () => {});
    socket.once('close', (code) => {
      clearTimeout(timeout);
      if (this.socket !== socket) return;
      if (code === 4003 || code === 4004)
        return this.inactiveLicense({
          status: code === 4003 ? 'expired' : 'disabled',
          expiresAt: this.config?.license?.expiresAt ?? null,
        });
      this.socket = undefined;
      this.work?.dispose();
      this.work = undefined;
      this.options.service.connections.off('changed', this.connectionsChanged);
      if (this.cancelSetup) return this.cancelSetup(new Error('Web 服务连接失败，请检查地址和网络'));
      if (this.status === 'error') return;
      this.setStatus('reconnecting', '连接中断，请检查服务地址和网络。正在自动重连…');
      const delay = Math.min(30000, 1000 * 2 ** this.attempt++);
      this.retry = setTimeout(() => {
        if (this.config?.enabled) this.connect(this.config);
      }, delay);
    });
  }
}
