import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Store } from '../src/main/store';
import { ConnectionManager } from '../src/main/connections/manager';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

it('creates a QQ bot connection and updates appId/appSecret while keeping secrets encrypted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-qqbot-update-'));
  const store = new Store(root);
  store.mutate((s) => {
    s.conversations.push({
      id: 'chat-1',
      kind: 'direct',
      name: '测试会话',
      avatar: '',
      members: ['A'],
      leaderId: 'A',
      createdAt: 1,
      updatedAt: 1,
      readSeq: 0,
    });
  });

  const key = randomBytes(32);
  const encrypt = (text: string) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  };
  const decrypt = (buffer: Buffer) => {
    const cipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12));
    cipher.setAuthTag(buffer.subarray(12, 28));
    return Buffer.concat([cipher.update(buffer.subarray(28)), cipher.final()]).toString();
  };

  const started: { appId: string; appSecret: string; stopped: boolean }[] = [];
  const qqbot = vi.fn(async (appId: string, appSecret: string) => {
    const entry = { appId, appSecret, stopped: false };
    started.push(entry);
    const emitter = new EventEmitter();
    return Object.assign(emitter, {
      start: async () => {
        queueMicrotask(() => emitter.emit('ready'));
      },
      stop: () => {
        entry.stopped = true;
      },
      sendText: async () => ({}),
    });
  });

  const manager = new ConnectionManager(store, {
    encrypt,
    decrypt,
    qqbot: qqbot as any,
    receive: async () => {
      throw new Error('unused');
    },
  });
  manager.start();
  cleanups.push(() => {
    manager.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });

  const id = (await manager.call('connection.create', {
    kind: 'qqbot',
    name: '我的 QQ 机器人',
    conversationId: 'chat-1',
    appId: '102030405',
    appSecret: 'initial-secret-1',
  })) as string;

  await manager.call('connection.login', id);
  await vi.waitFor(() => expect(manager.snapshot().records[0]?.status).toBe('connected'));
  expect(started).toEqual([{ appId: '102030405', appSecret: 'initial-secret-1', stopped: false }]);

  // Update appId only -> preserves existing appSecret and restarts client
  await manager.call('connection.update', { id, appId: '102088888' });
  await vi.waitFor(() => expect(started).toHaveLength(2));
  expect(started[0].stopped).toBe(true);
  expect(started[1]).toMatchObject({ appId: '102088888', appSecret: 'initial-secret-1' });
  expect(manager.snapshot().records[0]?.account).toBe('102088888');

  // Update appSecret -> restarts with new secret and keeps it encrypted on disk & hidden from snapshot
  await manager.call('connection.update', { id, appSecret: 'rotated-secret-2' });
  await vi.waitFor(() => expect(started).toHaveLength(3));
  expect(started[1].stopped).toBe(true);
  expect(started[2]).toMatchObject({ appId: '102088888', appSecret: 'rotated-secret-2' });
  expect(JSON.stringify(manager.snapshot())).not.toContain('rotated-secret-2');
  expect(readFileSync(join(root, 'config', 'connections.bin')).includes(Buffer.from('rotated-secret-2'))).toBe(false);
});