import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { WebHost, webConfig, webOrigin, type WebConfig } from '../src/main/remote/web-host';
import { webChat } from '../src/main/remote/web-chat';
import {
  DEFAULT_WEB_ORIGIN,
  generateWebPassword,
  parsePairLink,
  parseWebInviteLink,
  parseYiSpaceDeepLink,
  type WebLicense,
  validateWebPassword,
} from '../src/shared/remote-host';
import type { Service } from '../src/main/service';

function demo() {
  const store = Object.assign(new EventEmitter(), {
    state: {
      settings: { workspaceRoot: 'private' },
      attachments: [
        { id: 'photo', kind: 'image', name: 'example.png', path: 'private', size: 100, mime: 'image/png' },
      ],
      conversations: [
        { id: 'chat', name: 'Demo', kind: 'direct', updatedAt: 1 },
        { id: 'archived', name: 'Old', archivedAt: 1 },
      ],
      agents: [{ id: 'agent', name: 'Alice', workspace: 'private' }],
      messages: Array.from({ length: 65 }, (_, index) => ({
        id: String(index),
        seq: index + 1,
        text: `message ${index}`,
        conversationId: 'chat',
        sender: 'agent',
        senderName: 'Alice',
        attachments: [],
        avatar: 'private',
      })),
      runs: [],
    },
  });
  const terminals = Object.assign(new EventEmitter(), { states: () => [] });
  return {
    store,
    terminals,
    connections: new EventEmitter(),
    call: vi.fn(async () => true),
  } as unknown as Service;
}

describe('YiSpace Web desktop publisher', () => {
  let host: WebHost | undefined;
  let server: WebSocketServer | undefined;

  afterEach(() => {
    host?.stop();
    server?.close();
  });

  it('only accepts TLS or a loopback development endpoint', () => {
    expect(webOrigin('wss://example.org/')).toBe('https://example.org');
    expect(webOrigin('ws://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    expect(webOrigin('yispace.chat')).toBe(DEFAULT_WEB_ORIGIN);
    expect(webOrigin('127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    for (const url of [
      'ws://example.org',
      'https://example.org/other',
      'https://name@example.org',
      'file:///',
    ])
      expect(() => webOrigin(url)).toThrow();
  });

  it('generates and validates strong web passwords and parses invite links', () => {
    for (let i = 0; i < 10; i++) {
      const generated = generateWebPassword();
      expect(generated.length).toBeGreaterThanOrEqual(12);
      expect(validateWebPassword(generated)).toEqual({ ok: true });
    }
    expect(validateWebPassword('Ab1!short').ok).toBe(false);
    expect(validateWebPassword('alllowercase12!').ok).toBe(false);
    expect(validateWebPassword('ALLUPPERCASE12!').ok).toBe(false);
    expect(validateWebPassword('NoSpecialChar123').ok).toBe(false);
    expect(validateWebPassword('Has Space@1234').ok).toBe(false);
    expect(validateWebPassword('Strong@Pass123').ok).toBe(true);

    expect(parseWebInviteLink('yispace://web?url=https%3A%2F%2Fyispace.chat&code=abc123')).toEqual({
      origin: 'https://yispace.chat',
      invite: 'abc123',
    });
    expect(parseWebInviteLink('https://yispace.chat/?code=token456')).toEqual({
      origin: 'https://yispace.chat',
      invite: 'token456',
    });
    expect(parseWebInviteLink('链接：https://yispace.chat/#invite=hash789')).toEqual({
      origin: 'https://yispace.chat',
      invite: 'hash789',
    });
    expect(parseWebInviteLink('plain-code-only')).toBeNull();
    expect(
      parseWebInviteLink(
        'yispace://pair?url=ws%3A%2F%2F192.168.1.3%3A17788%2Fyispace%2Fws&code=MS3D-KY6A-89BB-TUGF-L4AQ',
      ),
    ).toBeNull();

    expect(
      parseYiSpaceDeepLink('yispace://web?url=https%3A%2F%2Fyispace.chat&code=NBKnsAlXrFdOWQL11jLO0aSfWPypOUIn'),
    ).toEqual({
      kind: 'web',
      raw: 'yispace://web?url=https%3A%2F%2Fyispace.chat&code=NBKnsAlXrFdOWQL11jLO0aSfWPypOUIn',
      origin: 'https://yispace.chat',
      invite: 'NBKnsAlXrFdOWQL11jLO0aSfWPypOUIn',
    });
    expect(
      parseYiSpaceDeepLink('yispace://web/?url=https%3A%2F%2Fyispace.chat&code=d7eAsm9XE8yhrlJkWGOsCTii9Zw1M7gt'),
    ).toEqual({
      kind: 'web',
      raw: 'yispace://web/?url=https%3A%2F%2Fyispace.chat&code=d7eAsm9XE8yhrlJkWGOsCTii9Zw1M7gt',
      origin: 'https://yispace.chat',
      invite: 'd7eAsm9XE8yhrlJkWGOsCTii9Zw1M7gt',
    });
    expect(
      parseYiSpaceDeepLink(
        'yispace://pair?url=ws%3A%2F%2F192.168.1.3%3A17788%2Fyispace%2Fws&code=MS3D-KY6A-89BB-TUGF-L4AQ',
      ),
    ).toEqual({
      kind: 'pair',
      raw: 'yispace://pair?url=ws%3A%2F%2F192.168.1.3%3A17788%2Fyispace%2Fws&code=MS3D-KY6A-89BB-TUGF-L4AQ',
      url: 'ws://192.168.1.3:17788/yispace/ws',
      code: 'MS3D-KY6A-89BB-TUGF-L4AQ',
    });
    expect(
      parsePairLink('yispace://pair/?url=wss%3A%2F%2Fhost.example%2Fyispace%2Fws&code=MS3D-KY6A-89BB-TUGF-L4AQ'),
    ).toEqual({
      url: 'wss://host.example/yispace/ws',
      code: 'MS3D-KY6A-89BB-TUGF-L4AQ',
    });
    expect(parseYiSpaceDeepLink('yispace://auth/callback#v=1')).toBeNull();
  });

  it('exposes only chat fields and pages messages without opening general RPC', async () => {
    const service = demo();
    const invoke = (action: unknown) => webChat(service, 'Desktop', action);
    const list = await invoke({ method: 'chat.list' });
    expect(list).toMatchObject({ hostName: 'Desktop', chats: [{ id: 'chat', preview: 'message 64' }] });
    expect(JSON.stringify(list)).not.toContain('private');
    const latest = await invoke({ method: 'chat.history', conversationId: 'chat' });
    expect(latest).toMatchObject({ hasMore: true });
    expect(JSON.stringify(latest)).not.toContain('private');
    const earlier = await invoke({ method: 'chat.history', conversationId: 'chat', before: 6 });
    expect(earlier).toMatchObject({
      hasMore: false,
      messages: Array.from({ length: 5 }, (_, index) => ({ seq: index + 1 })),
    });
    await expect(invoke({ method: 'snapshot' })).rejects.toThrow();
    await expect(invoke({ method: 'run.stop', conversationId: 'archived' })).rejects.toThrow();
    expect(service.call).not.toHaveBeenCalled();
    const params = { conversationId: 'chat', clientId: randomUUID(), text: 'hello' };
    await invoke({ method: 'message.send', ...params });
    expect(service.call).toHaveBeenCalledWith('message.send', params);
  });

  it('refreshes the tail from a known message and falls back to a full page after rewind', async () => {
    const service = demo();
    service.store.state.conversations[0].readSeq = 0;
    const action = { method: 'chat.history', conversationId: 'chat' };
    await expect(webChat(service, 'Desktop', { ...action, from: '63' })).resolves.toMatchObject({
      cursor: '64',
      messages: [{ seq: 64 }, { seq: 65 }],
      hasMore: true,
    });
    const reset = await webChat(service, 'Desktop', { ...action, from: 'removed' });
    expect(reset).toHaveProperty('messages.0.seq', 6);
    expect(reset).toHaveProperty('unreadBefore', true);
  });

  it('keeps the raw rewind cursor when the final runtime event has no visible text', async () => {
    const service = demo();
    service.store.state.messages.at(-1)!.text = '';
    const result = await webChat(service, 'Desktop', { method: 'chat.history', conversationId: 'chat' });
    expect(result).toMatchObject({ lastSeq: 65 });
    expect(result).toHaveProperty('messages.59.seq', 64);
  });

  it('deduplicates concurrent Web sends before attachment import and retries failed submissions', async () => {
    const service = demo();
    const action = {
      method: 'message.send',
      conversationId: 'chat',
      clientId: randomUUID(),
      text: 'test',
      files: [{ name: 'example.txt', data: 'YQ==' }],
    };
    const send = () => webChat(service, 'Desktop', action);
    vi.mocked(service.call)
      .mockRejectedValueOnce(new Error('上传失败'))
      .mockResolvedValueOnce([{ id: 'upload' }]);
    await expect(send()).rejects.toThrow('上传失败');
    await Promise.all([send(), send()]);
    await send();
    expect(service.call).toHaveBeenCalledTimes(3);
    expect(service.call).toHaveBeenLastCalledWith(
      'message.send',
      expect.objectContaining({ attachments: ['upload'] }),
    );
  });

  it('omits ACP task listings and details unless work access is granted', async () => {
    const service = demo();
    Object.assign(service.store.state, {
      tasks: [],
      acpTasks: [{ id: 'work', title: 'Example', prompt: 'private', result: 'private' }],
    });
    const action = { method: 'workspace.view', input: { page: 'tasks', id: 'work' } };
    expect(await webChat(service, 'Desktop', action)).toEqual({ items: [], detail: undefined });
    expect(await webChat(service, 'Desktop', action, true)).toMatchObject({
      detail: { goal: 'private', result: 'private' },
    });
  });

  it('publishes, reconnects, and stops without depending on the LAN server', async () => {
    const service = demo();
    server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/web/server' });
    const keys: string[] = [];
    const changes = vi.fn();
    let peer: WebSocket | undefined;
    server.on('connection', (socket) => {
      peer = socket;
      socket.on('message', (raw) => {
        const message = JSON.parse(raw.toString());
        if (message.type === 'publish') {
          if (message.invite === 'bad') return socket.send(JSON.stringify({ type: 'denied' }));
          keys.push(message.key);
          socket.send(JSON.stringify({ type: 'ready', space: 'a'.repeat(24) }));
        } else if (message.type === 'changed') changes(message.scopes);
      });
    });
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing address');
    const origin = `http://127.0.0.1:${address.port}`;
    let saved: WebConfig | undefined;
    const options = {
      service,
      hostName: () => 'Demo',
      notify: vi.fn(),
      encrypt: (text: string) => Buffer.from(text).toString('base64'),
      decrypt: (value: string) => Buffer.from(value, 'base64').toString(),
      save: (value?: WebConfig) => {
        saved = value;
      },
    };
    host = new WebHost(options);
    await expect(host.configure({ origin, username: 'demo', invite: ' ' })).rejects.toThrow();
    await expect(
      host.configure({ origin, username: 'demo', invite: 'demo', password: 'chosen' }),
    ).rejects.toThrow();
    const first = await host.configure({
      origin,
      username: 'demo',
      invite: 'demo',
      password: 'Custom@Pass1234',
    });
    expect(first.password).toBe('Custom@Pass1234');
    expect(validateWebPassword(first.password)).toEqual({ ok: true });
    await vi.waitFor(() => expect(host?.snapshot().status).toBe('online'));
    const url = host.snapshot().address;
    expect(url).toBe(`${origin}/web/user/${'a'.repeat(24)}/`);
    expect(host.snapshot()).not.toHaveProperty('encrypted');
    expect(host.snapshot().workAccess).toBe(false);
    host.setWorkAccess(true);
    expect(saved?.workAccess).toBe(true);
    service.store.emit('changed');
    await vi.waitFor(() => expect(changes).toHaveBeenCalledOnce());
    service.connections.emit('changed');
    await vi.waitFor(() => expect(changes).toHaveBeenLastCalledWith(['connections']));
    peer?.terminate();
    await vi.waitFor(() => expect(keys).toHaveLength(2), { timeout: 3000 });
    host.stop();
    host = new WebHost(options, saved);
    host.start();
    await vi.waitFor(() => expect(host?.snapshot().status).toBe('online'));
    expect(keys).toEqual([keys[0], keys[0], keys[0]]);
    expect(host.snapshot().address).toBe(url);
    const next = await host.rotatePassword();
    expect(host.snapshot().workAccess).toBe(true);
    expect(next.password).not.toBe(first.password);
    expect(validateWebPassword(next.password)).toEqual({ ok: true });
    expect(options.decrypt(saved!.encrypted)).not.toContain(next.password);
    await vi.waitFor(() => expect(host?.snapshot().status).toBe('online'));
    expect(host.snapshot().address).toBe(url);
    const prevEncrypted = saved!.encrypted;
    const kept = await host.configure({ origin, username: 'demo', keepPassword: true });
    expect(kept.password).toBe('');
    expect(JSON.parse(options.decrypt(saved!.encrypted)).verifier).toBe(
      JSON.parse(options.decrypt(prevEncrypted)).verifier,
    );
    await vi.waitFor(() => expect(host?.snapshot().status).toBe('online'));
    const valid = saved;
    await expect(host.configure({ origin, username: 'new', invite: 'bad' })).rejects.toThrow('拒绝连接');
    await vi.waitFor(() => expect(host?.snapshot().status).toBe('online'));
    expect(saved).toBe(valid);
    expect(host.snapshot()).toMatchObject({ username: 'demo', address: url, workAccess: true });
    service.store.state.settings.signedOut = true;
    service.store.emit('changed');
    expect(host.snapshot().status).toBe('stopped');
    expect(service.connections.listenerCount('changed')).toBe(0);
    service.store.state.settings.signedOut = false;
    service.store.emit('changed');
    await vi.waitFor(() => expect(host?.snapshot().status).toBe('online'));
    expect(service.connections.listenerCount('changed')).toBe(1);
    peer?.send(JSON.stringify({ type: 'replaced' }));
    await vi.waitFor(() => expect(host?.snapshot().status).toBe('replaced'));
    expect(host.snapshot().enabled).toBe(false);
    expect(saved?.enabled).toBe(false);
    expect(service.store.listenerCount('changed')).toBe(0);
    host.forget();
    expect(saved).toBeUndefined();
  });

  it('persists Web license changes, stops on expiry and reconnects only when explicitly enabled', async () => {
    server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/web/server' });
    const space = 's'.repeat(24);
    const expired = { status: 'expired', expiresAt: Date.now() - 1 };
    let active: WebLicense = { status: 'active', expiresAt: Date.now() + 86400000 };
    let publisher: WebSocket | undefined;
    server.on('connection', (socket) => {
      socket.once('message', (raw) => {
        const request = JSON.parse(raw.toString());
        if (request.invite === 'full') {
          return socket.send(
            JSON.stringify({ type: 'denied', reason: 'device_limit', onlineDevices: 3, maxDevices: 3 }),
          );
        }
        if (request.invite === 'expired')
          return socket.send(JSON.stringify({ type: 'license', license: expired }));
        publisher = socket;
        socket.send(JSON.stringify({ type: 'ready', space, license: active }));
      });
    });
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing address');
    const setup = { origin: `http://127.0.0.1:${address.port}`, username: 'demo', invite: 'expired' };
    let saved: WebConfig | undefined;
    const options = {
      service: demo(),
      hostName: () => 'Demo',
      notify: vi.fn(),
      encrypt: (text: string) => Buffer.from(text).toString('base64'),
      decrypt: (value: string) => Buffer.from(value, 'base64').toString(),
      save: (value?: WebConfig) => {
        saved = webConfig.parse(value);
      },
    };
    host = new WebHost(options);
    await expect(host.configure(setup)).rejects.toThrow('YiSpace Web授权码已到期');
    await expect(host.configure({ ...setup, invite: 'full' })).rejects.toThrow('最大在线主机数量（3/3）');
    expect(saved).toBeUndefined();
    await host.configure({ ...setup, invite: 'valid' });
    const url = host.snapshot().address;
    expect(saved?.license).toEqual(active);
    active = { status: 'active', expiresAt: null, maxDevices: 3 };
    publisher?.send(JSON.stringify({ type: 'license', license: active }));
    await vi.waitFor(() => expect(saved?.license).toEqual(active));
    await expect(host.configure(setup)).rejects.toThrow('已到期');
    await vi.waitFor(() =>
      expect(host?.snapshot()).toMatchObject({ status: 'online', license: active, address: url }),
    );
    publisher?.send(JSON.stringify({ type: 'license', license: expired }));
    await vi.waitFor(() => expect(host?.snapshot()).toMatchObject({ status: 'expired', enabled: false }));
    expect(saved).toMatchObject({ enabled: false, license: expired });
    expect(options.service.store.listenerCount('changed')).toBe(0);
    host = new WebHost(options, saved);
    host.start();
    expect(host.snapshot()).toMatchObject({ status: 'expired', enabled: false, address: url });
    host.setEnabled(true);
    await vi.waitFor(() =>
      expect(host?.snapshot()).toMatchObject({ status: 'online', license: active, address: url }),
    );
    publisher?.close(4004, 'disabled');
    await vi.waitFor(() => expect(host?.snapshot().status).toBe('disabled'));
    expect(saved).toMatchObject({ enabled: false, license: { status: 'disabled' } });
  });

  it('only previews an image already sent in the requested active chat', async () => {
    const service = demo();
    const action = { method: 'chat.image', attachmentId: 'photo', conversationId: 'chat' };
    await expect(webChat(service, 'Desktop', action)).rejects.toThrow();
    service.store.state.messages[0].attachments = ['photo'];
    await expect(webChat(service, 'Desktop', { ...action, conversationId: 'archived' })).rejects.toThrow();
    expect(service.call).not.toHaveBeenCalled();
    await webChat(service, 'Desktop', action);
    expect(service.call).toHaveBeenCalledWith('attachment.image', 'photo');
  });

  it('limits workspace operations to web fields and retains local schedule directories', async () => {
    const service = demo();
    Object.assign(service.store.state, {
      schedules: [{ id: 'job', workspace: 'private', name: 'Daily', history: [] }],
      plugins: [{ id: 'plugin', name: 'Example', mailSettings: { address: 'private' } }],
      interactions: [
        {
          id: 'secret',
          kind: 'questions',
          state: 'pending',
          payload: {
            questions: [{ id: 'key', question: 'Enter password', isSecret: true }],
          },
        },
      ],
    });
    const invoke = (method: string, input: unknown) => webChat(service, 'Desktop', { method, input });
    for (const page of ['plugins', 'schedules']) {
      const result = await invoke('workspace.view', { page });
      expect(JSON.stringify(result)).not.toContain('private');
    }
    for (const method of [
      'host.web.password',
      'terminal.write',
      'provider.logout',
      'attachment.import',
      'git.action',
      'settings.save',
      'constructor',
    ])
      await expect(invoke(method, {})).rejects.toThrow();
    await expect(invoke('interaction.respond', { id: 'secret', text: 'example' })).rejects.toThrow();
    await expect(
      invoke('connection.update', { id: 'test', enabled: true, appSecret: 'forbidden' }),
    ).rejects.toThrow();
    const update = {
      id: 'job',
      name: 'New',
      agentId: 'agent',
      prompt: 'Daily',
      nextAt: 1000,
      mode: 'separate',
      intervalMinutes: 0,
      maxRuns: 1,
      repeatMode: 'once',
    };
    await expect(invoke('schedule.update', { ...update, workspace: 'other' })).rejects.toThrow();
    expect(service.call).not.toHaveBeenCalled();
    await invoke('schedule.update', { ...update, workspace: '' });
    expect(service.call).toHaveBeenCalledWith('schedule.update', { ...update, workspace: 'private' });
  });
});
