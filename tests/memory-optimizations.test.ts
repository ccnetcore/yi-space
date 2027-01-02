import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron-updater', () => ({
  autoUpdater: {
    on: vi.fn(),
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    disableDifferentialDownload: false,
    requestHeaders: {},
  },
}));

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.1.0-test',
    getAppMetrics: () => [],
    isPackaged: false,
  },
  autoUpdater: { on: vi.fn() },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showMessageBox: vi.fn() },
  shell: { openPath: vi.fn(), openExternal: vi.fn(), showItemInFolder: vi.fn() },
  clipboard: { readText: vi.fn(), writeText: vi.fn(), readImage: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
  },
}));

import { Store, id, addMessage } from '../src/main/store';
import { Service } from '../src/main/service';
import { deleteConversations } from '../src/main/conversation-list';
import { rewindConversation } from '../src/main/rewind-conversation';

function makeTempRoot() {
  return mkdtempSync(join(tmpdir(), 'yi-mem-opt-'));
}

describe('memory optimizations: SQLite-backed traces & scoped snapshot queries', () => {
  it('keeps traces out of permanent Store memory and rowJson while supporting TraceTxn, rollback, active streaming, and legacy access', () => {
    const root = makeTempRoot();
    const store = new Store(root);
    try {
      const runId = id();
      const traceId = id();
      store.mutate((s, traces) => {
        s.runs.push({
          id: runId,
          conversationId: 'conv-1',
          agentId: 'agent-1',
          status: 'working',
          activeTools: ['shell'],
          createdAt: 1,
          updatedAt: 1,
        } as any);
        traces.upsert({
          id: traceId,
          runId,
          itemId: 'item-1',
          kind: 'tool',
          title: 'shell',
          detail: 'initial',
          status: 'running',
          at: 1,
          updatedAt: 1,
        } as any);
      });

      const revAfterInsert = store.tracesRevision;
      expect(revAfterInsert).toBeGreaterThan(0);

      // Traces are NEVER retained in Store's in-memory current state or rowJson cache.
      expect(store.stateWithoutTraces().traces).toEqual([]);
      expect((store as any).rowJson.has('traces')).toBe(false);

      // Unrelated mutation should NOT read traces from SQLite or bump tracesRevision
      const allTracesSpy = vi.spyOn(store, 'allTraces');
      store.mutate((s) => {
        s.settings.fontSize = 17;
      });
      expect(allTracesSpy).not.toHaveBeenCalled();
      expect(store.tracesRevision).toBe(revAfterInsert);
      allTracesSpy.mockRestore();

      // Failed mutation via TraceTxn must not write to SQLite or bump revision
      expect(() =>
        store.mutate((_s, traces) => {
          traces.upsert({
            id: traceId,
            runId,
            itemId: 'item-1',
            kind: 'tool',
            title: 'shell',
            detail: 'mutated-before-throw',
            status: 'running',
            at: 1,
            updatedAt: 2,
          } as any);
          throw new Error('boom');
        }),
      ).toThrow('boom');
      expect(store.queryTracesByRun(runId)[0].detail).toBe('initial');
      expect(store.tracesRevision).toBe(revAfterInsert);

      // Failed legacy mutation touching state.traces must also leave SQLite untouched
      expect(() =>
        store.mutate((s) => {
          s.traces[0].detail = 'legacy-boom';
          throw new Error('boom-legacy');
        }),
      ).toThrow('boom-legacy');
      expect(store.queryTracesByRun(runId)[0].detail).toBe('initial');
      expect(store.tracesRevision).toBe(revAfterInsert);

      // appendRunOutput on trace updates SQLite, bumps tracesRevision, and caches active item
      const ok = store.appendRunOutput(runId, 'item-1', 'tool', '\nline2');
      expect(ok).toBe(true);
      expect(store.tracesRevision).toBe(revAfterInsert + 1);
      expect(store.queryTracesByRun(runId)[0].detail).toBe('initial\nline2');
      expect((store as any).activeTraces.size).toBe(1);

      // Completing the run evicts its entry from activeTraces so completed traces occupy 0 RAM
      store.mutate((s) => {
        s.runs[0].status = 'completed';
        s.runs[0].activeTools = [];
      });
      expect((store as any).activeTraces.size).toBe(0);

      // Reopen from SQLite: still 0 traces in RAM/rowJson, but readable on demand
      store.close();
      const reopened = new Store(root);
      try {
        expect(reopened.stateWithoutTraces().traces).toEqual([]);
        expect((reopened as any).rowJson.has('traces')).toBe(false);
        expect(reopened.queryTracesByRun(runId)).toHaveLength(1);
        expect(reopened.queryTracesByRun(runId)[0].detail).toBe('initial\nline2');
        expect(reopened.state.traces).toHaveLength(1);
        expect(reopened.state.settings.fontSize).toBe(17);
      } finally {
        reopened.close();
      }
    } finally {
      try { store.close(); } catch {}
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('deletes and rewinds SQLite-backed traces atomically without scanning unrelated runs', () => {
    const root = makeTempRoot();
    const store = new Store(root);
    try {
      let targetMsgId = '';
      store.mutate((s, traces) => {
        for (const cid of ['c1', 'c2']) {
          s.conversations.push({
            id: cid,
            name: cid,
            kind: 'group',
            avatar: '',
            members: ['a1'],
            leaderId: 'a1',
            createdAt: 1,
            updatedAt: 1,
            readSeq: 2,
          });
        }
        const m1 = addMessage(s, {
          conversationId: 'c1',
          sender: 'user',
          senderId: 'user',
          senderName: 'me',
          avatar: '',
          kind: 'text',
          text: 'first',
          attachments: [],
          mentions: [],
        });
        const m2 = addMessage(s, {
          conversationId: 'c1',
          sender: 'user',
          senderId: 'user',
          senderName: 'me',
          avatar: '',
          kind: 'text',
          text: 'second',
          attachments: [],
          mentions: [],
        });
        targetMsgId = m2.id;
        s.runs.push(
          { id: 'r1-keep', conversationId: 'c1', agentId: 'a1', status: 'completed', activeTools: [], startedAt: 1, updatedAt: 1 } as any,
          { id: 'r1-drop', conversationId: 'c1', agentId: 'a1', status: 'completed', activeTools: [], startedAt: m2.createdAt, updatedAt: m2.createdAt } as any,
          { id: 'r2', conversationId: 'c2', agentId: 'a1', status: 'completed', activeTools: [], startedAt: 1, updatedAt: 1 } as any,
        );
        s.deliveries.push(
          { id: 'd1', conversationId: 'c1', agentId: 'a1', messageId: m1.id, runId: 'r1-keep', state: 'accepted' } as any,
          { id: 'd2', conversationId: 'c1', agentId: 'a1', messageId: m2.id, runId: 'r1-keep', state: 'accepted' } as any,
        );
        traces.insertMany([
          { id: 't-keep-early', runId: 'r1-keep', kind: 'tool', title: 'early', detail: 'ok', status: 'completed', at: 1, afterMessageSeq: m1.seq } as any,
          { id: 't-keep-late', runId: 'r1-keep', kind: 'tool', title: 'late', detail: 'drop', status: 'completed', at: 2, afterMessageSeq: m2.seq } as any,
          { id: 't-drop-run', runId: 'r1-drop', kind: 'tool', title: 'drop', detail: 'drop', status: 'completed', at: 3, afterMessageSeq: m2.seq } as any,
          { id: 't-other', runId: 'r2', kind: 'tool', title: 'other', detail: 'stay', status: 'completed', at: 4, afterMessageSeq: 1 } as any,
        ]);
      });

      const allSpy = vi.spyOn(store, 'allTraces');
      store.mutate((s, traces) => rewindConversation(s, 'c1', targetMsgId, 2, traces));
      expect(allSpy).not.toHaveBeenCalled();
      expect(store.queryTracesByRun('r1-keep').map((t) => t.id)).toEqual(['t-keep-early']);
      expect(store.queryTracesByRun('r1-drop')).toEqual([]);
      expect(store.queryTracesByRun('r2').map((t) => t.id)).toEqual(['t-other']);

      store.mutate((s, traces) => deleteConversations(s, ['c2'], traces));
      expect(allSpy).not.toHaveBeenCalled();
      expect(store.queryTracesByRun('r2')).toEqual([]);
      expect(store.queryTracesByRun('r1-keep').map((t) => t.id)).toEqual(['t-keep-early']);
      allSpy.mockRestore();
    } finally {
      try { store.close(); } catch {}
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('supports omitTraces in snapshot without reading SQLite traces and scoped traces.query by conversationId or runId', async () => {
    const root = makeTempRoot();
    const service = new Service(root, process.execPath);
    try {
      const conv1 = id();
      const conv2 = id();
      const run1 = id();
      const run2 = id();
      service.store.mutate((s, traces) => {
        s.settings.onboarded = true;
        s.runs.push(
          { id: run1, conversationId: conv1, agentId: 'a1', status: 'completed', activeTools: [], createdAt: 1, updatedAt: 1 } as any,
          { id: run2, conversationId: conv2, agentId: 'a1', status: 'completed', activeTools: [], createdAt: 2, updatedAt: 2 } as any,
        );
        traces.insertMany([
          { id: id(), runId: run1, kind: 'tool', title: 't1', detail: 'd1', status: 'completed', at: 1 } as any,
          { id: id(), runId: run1, kind: 'permission', title: 'p1', detail: 'hidden', status: 'completed', at: 2 } as any,
          { id: id(), runId: run2, kind: 'reasoning', title: 'r2', detail: 'd2', status: 'completed', at: 3 } as any,
        ]);
      });

      // Slim snapshot omits traces AND never reads SQLite traces
      const allSpy = vi.spyOn(service.store, 'allTraces');
      const slim = (await service.call('snapshot', { omitTraces: true })) as any;
      expect(allSpy).not.toHaveBeenCalled();
      expect(slim.tracesOmitted).toBe(true);
      expect(slim.traces).toEqual([]);
      expect(slim.tracesRevision).toBe(service.store.tracesRevision);
      allSpy.mockRestore();

      // Default snapshot remains backwards-compatible (includes non-permission traces)
      const full = (await service.call('snapshot', undefined)) as any;
      expect(full.tracesOmitted).toBeUndefined();
      expect(full.traces).toHaveLength(2);
      expect(full.tracesRevision).toBe(service.store.tracesRevision);

      // Scoped query by conversationId filters out permission traces & other conversations
      const conv1Traces = (await service.call('traces.query', { conversationId: conv1 })) as any[];
      expect(conv1Traces).toHaveLength(1);
      expect(conv1Traces[0].title).toBe('t1');

      // Scoped query by runId
      const run2Traces = (await service.call('traces.query', { runId: run2 })) as any[];
      expect(run2Traces).toHaveLength(1);
      expect(run2Traces[0].title).toBe('r2');
    } finally {
      service.updater.stopPolling();
      service.scheduler.dispose();
      await service.terminals.dispose();
      service.codexImport.dispose();
      service.performance.dispose();
      await service.plugins.dispose();
      service.store.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});