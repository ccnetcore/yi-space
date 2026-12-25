import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { GitManager } from '../src/main/git-manager';
import { LocalTools } from '../src/main/local-tools';
import { webWorkspace } from '../src/main/remote/web-workspace';
import type { Service } from '../src/main/service';
import { Store } from '../src/main/store';

it('migrates project labels, persists empty groups and unlinks repositories without touching sessions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-git-groups-'));
  const workspace = join(root, 'offline', 'api');
  const api = { id: 'api', name: 'api', path: workspace, createdAt: 1 };
  const web = { id: 'web', name: 'web', path: join(root, 'web'), createdAt: 2 };
  const legacy = new Store(root);
  legacy.mutate((state) => {
    delete state.settings.gitProjectGroups;
    state.repositories.push({ ...api, project: '旧项目' }, { ...web, project: '旧项目' });
    state.terminalProjects.push({ id: 'project', name: '旧项目', workspace });
    state.terminals.push({
      id: 'session',
      projectId: 'project',
      name: '会话',
      workspace,
      engine: 'codex',
      mode: 'acp',
      createdAt: 1,
      updatedAt: 1,
    });
  });
  legacy.close();

  let store = new Store(root);
  try {
    let manager = new GitManager(store, new LocalTools());
    expect(store.state.settings.gitProjectGroups).toEqual(['旧项目']);
    const { terminals, terminalProjects } = store.state;
    await manager.call('git.project.create', { name: '  空分组  ' });
    await manager.call('git.project.set', { id: 'api', project: '空分组', alias: '  接口服务  ' });
    await manager.call('git.project.set', { id: 'api', project: '旧项目' });
    await manager.call('git.project.rename', { project: '旧项目', name: '新项目' });
    store.close();
    store = new Store(root);
    manager = new GitManager(store, new LocalTools());
    expect(store.state.settings.gitProjectGroups).toEqual(['新项目', '空分组']);
    expect(store.state.repositories).toEqual([
      { ...api, project: '新项目', alias: '接口服务' },
      { ...web, project: '新项目' },
    ]);
    await manager.call('git.project.delete', { project: '新项目' });
    store.close();
    store = new Store(root);
    expect(store.state.settings.gitProjectGroups).toEqual(['空分组']);
    expect(store.state.repositories).toEqual([{ ...api, alias: '接口服务' }, web]);
    const view = await webWorkspace({ store } as Service, {
      method: 'workspace.view',
      input: { page: 'git' },
    });
    expect(view).toEqual({
      repositories: [
        { id: 'api', name: '接口服务' },
        { id: 'web', name: 'web' },
      ],
    });
    expect(store.state.terminals).toEqual(terminals);
    expect(store.state.terminalProjects).toEqual(terminalProjects);
  } finally {
    store.close();
  }
});

it('keeps legacy assignment, clears aliases and rejects invalid or conflicting edits atomically', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-git-labels-'));
  const store = new Store(root);
  const manager = new GitManager(store, new LocalTools());
  const repo = { id: 'repo', name: 'source', path: join(root, 'source'), createdAt: 1 };
  try {
    store.mutate((state) => state.repositories.push(repo));
    await manager.call('git.project.set', { id: repo.id, project: '已有' });
    await manager.call('git.project.create', { name: '另一组' });
    const before = store.state;
    for (const name of ['', '  ', '未分组', ' 已有 ', 'a'.repeat(81), 'a\nb']) {
      await expect(manager.call('git.project.create', { name })).rejects.toThrow();
    }
    await expect(manager.call('git.project.rename', { project: '已有', name: '另一组' })).rejects.toThrow(
      '已存在',
    );
    await expect(manager.call('git.project.delete', { project: '不存在' })).rejects.toThrow('不存在');
    await expect(manager.call('git.project.set', { id: 'missing', project: '新组' })).rejects.toThrow(
      '不存在',
    );
    await expect(
      manager.call('git.project.set', { id: repo.id, project: '', alias: 'a'.repeat(81) }),
    ).rejects.toThrow();
    expect(store.state).toEqual(before);
    await manager.call('git.project.set', { id: repo.id, project: '另一组', alias: '前端' });
    await manager.call('git.project.set', { id: repo.id, project: '', alias: '   ' });
    expect(store.state.repositories).toEqual([repo]);
    expect(store.state.settings.gitProjectGroups).toEqual(['已有', '另一组']);
  } finally {
    store.close();
  }
});
