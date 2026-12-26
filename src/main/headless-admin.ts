import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { CLIENT_VERSION } from '../shared/client-identity';
import { BUILTIN_DEFAULT_MODEL, BUILTIN_PROVIDER_BASE, BUILTIN_PROVIDER_NAME } from '../shared/provider';
import { safeStorage } from './headless-platform';
import type { RemoteHostServer } from './remote/host-server';
import { WebHost, webConfig } from './remote/web-host';
import type { Service } from './service';

export function writePrivateJson(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function createHeadlessWeb(service: Service, hostName: string, configDir: string) {
  const file = join(configDir, 'headless-web.json');
  const saved = existsSync(file) ? webConfig.parse(JSON.parse(readFileSync(file, 'utf8'))) : undefined;
  return new WebHost(
    {
      service,
      hostName: () => hostName,
      encrypt: (value) => safeStorage.encryptString(value).toString('base64'),
      decrypt: (value) => safeStorage.decryptString(Buffer.from(value, 'base64')),
      save: (config) => (config ? writePrivateJson(file, config) : rmSync(file, { force: true })),
      notify: () => {},
    },
    saved,
  );
}

const requestSchema = z.strictObject({
  command: z.string(),
  apiKey: z.string().trim().min(1).max(2000).regex(/^\S+$/).optional(),
  deviceId: z.string().min(1).max(100).optional(),
  setup: z
    .strictObject({
      origin: z.string().min(1),
      username: z.string().min(1),
      invite: z.string().trim().min(1),
      password: z.string().optional(),
    })
    .optional(),
});

interface AdminOptions {
  service: Service;
  server?: RemoteHostServer;
  web: WebHost;
  issuePairing: () => { code: string; expiresAt: number };
  cancelPairing: () => void;
}

async function dispatch({ service, server, web, issuePairing, cancelPairing }: AdminOptions, input: unknown) {
  const request = requestSchema.safeParse(input);
  if (!request.success) throw new Error('无效参数，请检查命令或 Web 地址、用户名和授权码');
  const { command, deviceId, setup, apiKey } = request.data;
  const loginStatus = () => {
    const { provider, settings } = service.store.state;
    return {
      configured: provider.baseUrl === BUILTIN_PROVIDER_BASE && provider.hasKey && settings.onboarded && !settings.signedOut,
      hasKey: provider.hasKey,
      onboarded: settings.onboarded,
      model: provider.defaultModel,
    };
  };
  const ws = () => ({
    enabled: !!server,
    port: server?.listeningPort,
    pairingExpiresAt: server?.pairingExpiresAt,
    online: server?.authorizedDevices().filter((device) => device.online).length ?? 0,
  });
  switch (command) {
    case 'login status':
      return loginStatus();
    case 'login':
    case 'login --reuse': {
      const { provider, settings } = service.store.state;
      const official = provider.baseUrl === BUILTIN_PROVIDER_BASE;
      if (command === 'login' && !apiKey) throw new Error('请输入意心 AI API Key');
      if (command === 'login --reuse') {
        if (apiKey || !official || !provider.hasKey || settings.signedOut)
          throw new Error('没有可复用的意心 AI API Key，请执行 yispace login');
        if (settings.onboarded) return loginStatus();
      }
      await service.call('provider.save', {
        name: BUILTIN_PROVIDER_NAME,
        baseUrl: BUILTIN_PROVIDER_BASE,
        apiKey,
        defaultModel: official && provider.defaultModel ? provider.defaultModel : BUILTIN_DEFAULT_MODEL,
        models: official ? provider.models : [BUILTIN_DEFAULT_MODEL],
      });
      return loginStatus();
    }
    case 'status':
      return {
        version: CLIENT_VERSION,
        pid: process.pid,
        node: process.version,
        ws: ws(),
        web: web.snapshot(),
      };
    case 'ws status':
      return ws();
    case 'pair':
      return issuePairing();
    case 'pair status':
      return { active: !!server?.pairingExpiresAt, expiresAt: server?.pairingExpiresAt };
    case 'pair cancel':
      cancelPairing();
      return { active: false };
    case 'devices':
      return server?.authorizedDevices() ?? [];
    case 'devices revoke':
      if (!server || !deviceId || !server.authorizedDevices().some((device) => device.id === deviceId))
        throw new Error('未找到设备，请先确认 WS 已开启和设备 ID 正确');
      server.revoke(deviceId);
      return { revoked: deviceId };
    case 'web status': {
      const snapshot = web.snapshot();
      const license = snapshot.license;
      const validUntil =
        license &&
        (license.expiresAt === null
          ? license.status === 'expired'
            ? '已到期'
            : '永久有效'
          : new Date(license.expiresAt).toISOString());
      return { ...snapshot, validUntil };
    }
    case 'web url': {
      const address = web.snapshot().address;
      if (!address) throw new Error('请先运行 yispace web setup');
      return address;
    }
    case 'web setup': {
      if (!setup) throw new Error('缺少 Web 配置');
      const result = await web.configure(setup);
      return { ...web.snapshot(), password: setup.password ? undefined : result.password };
    }
    case 'web password':
      return web.rotatePassword();
    case 'web enable':
    case 'web disable':
      web.setEnabled(command === 'web enable');
      return web.snapshot();
    case 'web work enable':
    case 'web work disable':
      web.setWorkAccess(command === 'web work enable');
      return web.snapshot();
    case 'web forget':
      web.forget();
      return web.snapshot();
    default:
      throw new Error('未知管理命令');
  }
}

export async function startHeadlessAdmin(path: string, options: AdminOptions) {
  if (!isAbsolute(path) || (process.platform !== 'win32' && Buffer.byteLength(path) > 107))
    throw new Error('Invalid local admin socket path');
  const admin = createServer({ requestTimeout: 5000 }, async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Cache-Control', 'no-store');
    if (
      request.method !== 'POST' ||
      request.url !== '/' ||
      !(Number(request.headers['content-length']) <= 8192)
    ) {
      response.writeHead(400).end();
      return;
    }
    try {
      let body = '';
      request.setEncoding('utf8');
      for await (const chunk of request) body += chunk;
      const result = await dispatch(options, JSON.parse(body));
      response.end(JSON.stringify(result));
    } catch (error) {
      const message = error instanceof Error && !(error instanceof SyntaxError) ? error.message : '无效请求';
      response.writeHead(400).end(JSON.stringify({ error: message }));
    }
  });
  admin.listen({ path });
  await once(admin, 'listening');
  return () => {
    admin.close();
    admin.closeAllConnections();
  };
}
