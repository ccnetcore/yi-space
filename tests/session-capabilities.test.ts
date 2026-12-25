import { afterEach, expect, test, vi } from 'vitest';
import { emptyState } from '../src/main/store';
import { readSelection, resolveSelection, saveSelection, selectionKey } from '../src/renderer/session-capabilities';
import type { Capability } from '../src/shared/capabilities';

afterEach(() => vi.unstubAllGlobals());

test('selection scope separates hosts, account changes, chat, ACP and fresh sessions', () => {
  const { provider } = emptyState('fixture');
  const chat = { conversationId: 'same' };
  const acp = { terminalId: 'same' };
  const hostContext = { mode: 'remote', status: 'online', activeHostId: 'remote-id', hostName: 'private' } as const;
  const keys = [
    selectionKey({ provider }, chat),
    selectionKey({ provider }, { conversationId: 'new' }),
    selectionKey({ provider }, acp),
    selectionKey({ provider }, { terminalId: 'new' }),
    selectionKey({ provider }, acp, 1),
    selectionKey({ provider: { ...provider, revision: provider.revision + 1 } }, chat),
    selectionKey({ provider, hostContext }, chat),
  ];
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys.join()).not.toContain('private');
  expect(keys.join()).not.toContain(provider.baseUrl);
});

test('restore uses the current catalog, excludes unavailable or replaced IDs and saves only IDs', () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage), setItem: storage.set.bind(storage), removeItem: storage.delete.bind(storage),
  });
  const skill: Capability = { id: 'skill', name: 'private', kind: 'skill', path: '/private', description: 'secret' };
  const items: Capability[] = [
    skill,
    { ...skill, id: 'disabled', enabled: false },
    { ...skill, id: 'restricted', unavailable: '权限不足' },
    { ...skill, id: 'extension:mail:2', kind: 'extension' },
    { ...skill, id: 'server', kind: 'mcp' },
  ];
  storage.set('chat', JSON.stringify(['server', 'server', 'restricted', 'disabled', 'extension:mail:1', 'skill', null, {}]));
  const valid = resolveSelection(readSelection('chat'), items);
  expect(valid).toEqual([items[4], skill]);
  saveSelection('chat', valid.map((item) => item.id));
  expect(storage.get('chat')).toBe(JSON.stringify(['server', 'skill']));
  saveSelection('chat', []);
  expect(storage.has('chat')).toBe(false);
});

test('invalid or inaccessible storage is non-fatal and cannot exceed the selection limit', () => {
  const getItem = vi.fn().mockReturnValueOnce('{').mockReturnValueOnce(JSON.stringify(Array.from({ length: 14 }, (_, index) => String(index))));
  vi.stubGlobal('localStorage', { getItem });
  expect(readSelection('chat')).toEqual([]);
  expect(readSelection('chat')).toHaveLength(12);
  vi.stubGlobal('localStorage', undefined);
  expect(readSelection('chat')).toEqual([]);
  expect(() => saveSelection('chat', ['skill'])).not.toThrow();
});
