import { expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/main/store';
import { TerminalManager } from '../src/main/terminal-manager';
import { LocalTools } from '../src/main/local-tools';
import { RemoteAcpHistory } from '../src/main/remote-acp-history';
import type { TerminalProject, TerminalRecord } from '../src/shared/workbench';

vi.mock('electron', () => ({ shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') } }));

it('archives and restores desktop ACP sessions while preserving history, tabs and project grouping', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-terminal-archive-'));
  const alphaDir = join(root, 'alpha');
  const betaDir = join(root, 'beta');
  mkdirSync(alphaDir);
  mkdirSync(betaDir);
  const dataDir = join(root, 'data');
  const store = new Store(dataDir);
  const tools = new LocalTools();
  tools.inspect = async () => ({ windows: true, powershell: 'powershell', codex: '', git: '', npm: '' });
  const manager = new TerminalManager(store, tools);
  try {
    const alpha = (await manager.call('terminal.project.create', {
      name: 'Alpha',
      workspace: alphaDir,
    })) as TerminalProject;
    const beta = (await manager.call('terminal.project.create', {
      name: 'Beta',
      workspace: betaDir,
    })) as TerminalProject;

    const now = Date.now();
    const s1: TerminalRecord = {
      id: 'acp-alpha-1',
      name: 'Alpha ACP 1',
      engine: 'antigravity',
      mode: 'acp',
      projectId: alpha.id,
      workspace: alphaDir,
      remoteEndpoint: 'https://example.test/acp',
      sessionId: '11111111-1111-4111-8111-111111111111',
      pinned: true,
      listOrder: 0,
      createdAt: now,
      updatedAt: now,
    };
    const s2: TerminalRecord = {
      id: 'acp-alpha-2',
      name: 'Alpha ACP 2',
      engine: 'codex',
      mode: 'acp',
      projectId: alpha.id,
      workspace: alphaDir,
      listOrder: 1,
      createdAt: now,
      updatedAt: now,
    };
    const s3: TerminalRecord = {
      id: 'acp-beta-1',
      name: 'Beta ACP 1',
      engine: 'claudeCode',
      mode: 'terminal',
      projectId: beta.id,
      workspace: betaDir,
      listOrder: 0,
      createdAt: now,
      updatedAt: now,
    };
    store.mutate((s) => {
      s.terminals.push(s1, s2, s3);
      s.settings.terminalTabs = { ids: [s1.id, s2.id, s3.id], selected: s1.id };
    });

    const historyDir = join(dataDir, 'terminal-state', s1.id);
    mkdirSync(historyDir, { recursive: true });
    const historyPath = join(historyDir, 'history.sqlite');
    const history = new RemoteAcpHistory(historyPath);
    history.save({ id: 'u1', kind: 'user', text: '第一条输入', createdAt: now });
    history.close();

    // Archive s1: removes tab, clears pin, preserves history & sessionId, blocks direct open/delegation
    const archived = (await manager.call('terminal.archive', s1.id)) as TerminalRecord;
    expect(archived.archivedAt).toBeTruthy();
    expect(archived.pinned).toBe(false);
    expect(archived.sessionId).toBe(s1.sessionId);
    expect(existsSync(historyPath)).toBe(true);
    expect(store.state.settings.terminalTabs?.ids).toEqual([s2.id, s3.id]);
    expect(store.state.settings.terminalTabs?.selected).toBe(s2.id);
    expect(manager.isOpenAcp(s1.id)).toBe(false);
    await expect(manager.call('terminal.tab', { action: 'open', id: s1.id })).rejects.toThrow('已归档');
    await expect(manager.call('terminal.acp.open', s1.id)).rejects.toThrow('已归档');
    await expect(manager.call('terminal.tasks.agents', { id: s2.id })).resolves.toEqual([]);

    // Archive s2 as well
    await manager.call('terminal.archive', s2.id);
    expect(store.state.terminals.filter((t) => t.projectId === alpha.id && !!t.archivedAt)).toHaveLength(2);

    // Batch restore Alpha sessions without forcing all tabs open
    const batch = (await manager.call('terminal.restore', {
      ids: [s1.id, s2.id],
      open: false,
    })) as TerminalRecord[];
    expect(batch).toHaveLength(2);
    expect(store.state.terminals.find((t) => t.id === s1.id)?.archivedAt).toBeUndefined();
    expect(store.state.terminals.find((t) => t.id === s2.id)?.archivedAt).toBeUndefined();
    expect(store.state.settings.terminalTabs?.ids).toEqual([s3.id]);

    // Archive and single-restore with default open=true selects the restored tab
    await manager.call('terminal.archive', s1.id);
    const restored = (await manager.call('terminal.restore', { id: s1.id, open: true })) as TerminalRecord;
    expect(restored.archivedAt).toBeUndefined();
    expect(restored.projectId).toBe(alpha.id);
    expect(store.state.settings.terminalTabs?.ids).toContain(s1.id);
    expect(store.state.settings.terminalTabs?.selected).toBe(s1.id);

    // Offline history remains intact after archive -> restore cycle
    const view = (await manager.call('terminal.acp.state', s1.id)) as { entries: { text: string }[] };
    expect(view.entries.map((e) => e.text)).toEqual(['第一条输入']);

    // Archived sessions can still be permanently deleted
    await manager.call('terminal.archive', s1.id);
    await expect(manager.call('terminal.deleteArchived', [s1.id, s2.id])).rejects.toThrow('仅支持删除已归档');
    expect(existsSync(historyPath)).toBe(true);
    await expect(manager.call('terminal.archive', [s2.id, s1.id])).rejects.toThrow('已归档');
    expect(store.state.terminals.find((record) => record.id === s2.id)?.archivedAt).toBeUndefined();
    await manager.call('terminal.archive', [s2.id, s3.id]);
    await expect(manager.call('terminal.open', { id: s3.id, cols: 80, rows: 24 })).rejects.toThrow('已归档');
    await manager.call('terminal.restore', { ids: [s2.id, s3.id], open: false });
    expect(store.state.terminals.filter((record) => !record.archivedAt)).toHaveLength(2);
    await manager.call('terminal.archive', [s2.id, s3.id]);
    expect(store.state.settings.terminalTabs?.ids).toEqual([]);
    await expect(manager.call('terminal.deleteArchived', [s1.id, s2.id, s3.id])).resolves.toEqual({
      deleted: 3,
    });
    expect(store.state.terminals).toHaveLength(0);
    expect(store.state.terminals.some((t) => t.id === s1.id)).toBe(false);
    expect(existsSync(historyPath)).toBe(false);
  } finally {
    manager.dispose();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
