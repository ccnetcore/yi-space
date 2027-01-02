import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Store } from '../src/main/store';
import { TerminalManager } from '../src/main/terminal-manager';
import { GitManager } from '../src/main/git-manager';
import * as local from '../src/main/local-tools';
import { remoteCallDenial } from '../src/main/remote/remote-call-policy';
import type { TerminalProject, TerminalRecord, WorktreeDeletionPreview } from '../src/shared/workbench';
import { worktreeFixture } from './worktree-delete-fixture';

vi.mock('electron', () => ({}));

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dispose of cleanup.splice(0)) await dispose();
});

async function session() {
  const fixture = worktreeFixture();
  const { main, path, data } = fixture;
  const store = new Store(data);
  const tools = new local.LocalTools();
  tools.inspect = async () => ({ windows: true, git: 'git', powershell: '', codex: '', npm: '' });
  const repos = new GitManager(store, tools);
  const manager = new TerminalManager(store, tools, '', undefined, undefined, repos);
  cleanup.push(async () => {
    await manager.dispose();
    store.close();
    fixture.dispose();
  });
  const project = (await manager.call('terminal.project.create', {
    name: 'project',
    workspace: main,
  })) as TerminalProject;
  const create = (workspace: string) =>
    manager.call('terminal.session.create', {
      projectId: project.id,
      engine: 'codex',
      mode: 'terminal',
      workspace,
    }) as Promise<TerminalRecord>;
  const { id, name } = await create(path);
  const preview = (target = id) =>
    manager.call('terminal.worktree.preview', target) as Promise<WorktreeDeletionPreview>;
  const remove = (plan: WorktreeDeletionPreview, typedBranch?: string) =>
    manager.call('terminal.worktree.delete', { id, token: plan.token, typedBranch });
  return { ...fixture, manager, repos, store, id, name, create, preview, remove };
}

it('removes exactly the confirmed checkout, local branch, tab and session index, and rejects replay', async () => {
  const { manager, main, path, store, data, branch, git, branches, id, name, preview, remove } =
    await session();
  git(main, 'update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
  const index = join(data, 'terminal-state', id);
  mkdirSync(index, { recursive: true });
  writeFileSync(join(index, 'history.sqlite'), 'isolated');
  const plan = await preview();
  expect(plan).toMatchObject({ name, path, branch, dirty: false, unmerged: false });
  await expect(
    manager.call('terminal.worktree.delete', { id, token: plan.token, path: main, branch: 'main' }),
  ).rejects.toThrow();
  const operation = remove(plan);
  await expect(remove(plan)).rejects.toThrow();
  await expect(manager.call('terminal.delete', id)).rejects.toThrow();
  expect(await operation).toBe(true);
  expect(store.state.terminals).toHaveLength(0);
  expect(store.state.settings.terminalTabs?.ids).toEqual([]);
  expect(store.state.terminalProjects).toHaveLength(1);
  expect(existsSync(index)).toBe(false);
  expect(existsSync(path)).toBe(false);
  expect(branches()).toEqual(['main']);
  expect(git(main, 'rev-parse', `refs/remotes/origin/${branch}`)).toBe(git(main, 'rev-parse', 'HEAD'));
  expect(readFileSync(join(main, 'source.txt'), 'utf8')).toBe('base');
  await expect(remove(plan)).rejects.toThrow();
});

it('preview has no destructive effects and ordinary session deletion keeps both Git resources', async () => {
  const { manager, path, branch, branches, id, store, preview } = await session();
  const stop = vi.spyOn(manager, 'stop');
  await preview();
  expect(stop).not.toHaveBeenCalled();
  expect(store.state.terminals).toHaveLength(1);
  await manager.call('terminal.delete', id);
  expect(readFileSync(join(path, 'source.txt'), 'utf8')).toBe('base');
  expect(branches()).toContain(branch);
});

it('does not accept main, ordinary or subdirectory sessions, SSH, remote ACP or remote calls', async () => {
  const { root, main, path, preview, create, store } = await session();
  for (const folder of [main, join(root, 'plain'), join(path, 'sub')]) {
    if (folder !== main) mkdirSync(folder);
    await expect(preview((await create(folder)).id)).rejects.toThrow();
  }
  store.mutate((state) => {
    state.terminals[0].target = { kind: 'ssh', serverId: 'test' };
  });
  await expect(preview()).rejects.toThrow();
  store.mutate((state) => {
    delete state.terminals[0].target;
    state.terminals[0].remoteEndpoint = 'https://example.invalid';
  });
  await expect(preview()).rejects.toThrow();
  for (const method of ['terminal.worktree.preview', 'terminal.worktree.delete', 'git.worktree.repository'])
    expect(remoteCallDenial(method, {})).toMatchObject({ code: 'PERMISSION_DENIED' });
  expect(existsSync(join(main, 'source.txt'))).toBe(true);
});

it('protects a session Git cache once independently added as a repository', async () => {
  const { id, repos, store, path, preview, remove } = await session();
  await repos.call('git.worktree.repository', id);
  expect(store.state.repositories[0].worktreeSessionId).toBe(id);
  const plan = await preview();
  await repos.call('git.add', path);
  expect(store.state.repositories[0].worktreeSessionId).toBeUndefined();
  await expect(remove(plan)).rejects.toThrow(/占用/);
  expect(existsSync(path)).toBe(true);
});

it('refuses sharing even after preview, including archived children, project aliases and repository entries', async () => {
  const { manager, store, root, path, branch, branches, preview, remove, create } = await session();
  const plan = await preview();
  const child = join(path, 'child');
  mkdirSync(child);
  const peer = await create(child);
  await manager.call('terminal.archive', peer.id);
  await expect(remove(plan)).rejects.toThrow(/占用/);
  await manager.call('terminal.deleteArchived', [peer.id]);
  const alias = join(root, 'alias');
  symlinkSync(child, alias, process.platform === 'win32' ? 'junction' : 'dir');
  store.mutate((state) => {
    state.terminalProjects.push({ id: 'other', name: 'other', workspace: alias });
  });
  await expect(preview()).rejects.toThrow(/占用/);
  store.mutate((state) => {
    state.terminalProjects.pop();
    state.repositories.push({ id: 'repo', name: 'repo', path, createdAt: 1 });
  });
  await expect(preview()).rejects.toThrow(/占用/);
  expect(branches()).toContain(branch);
  expect(existsSync(child)).toBe(true);
});

it('rejects detached and locked worktrees, unrelated repositories and embedded Git repositories', async () => {
  const { path, main, root, git, preview, branch, store } = await session();
  git(main, 'worktree', 'lock', path);
  await expect(preview()).rejects.toThrow();
  git(main, 'worktree', 'unlock', path);
  git(path, 'switch', '-q', '--detach');
  await expect(preview()).rejects.toThrow();
  git(path, 'switch', '-q', branch);
  const other = join(root, 'other');
  mkdirSync(other);
  git(other, 'init', '-q');
  store.mutate((state) => {
    state.terminalProjects[0].workspace = other;
  });
  await expect(preview()).rejects.toThrow();
  store.mutate((state) => {
    state.terminalProjects[0].workspace = main;
  });
  git(path, 'init', '-q', 'nested');
  await expect(preview()).rejects.toThrow();
  expect(existsSync(join(path, 'nested', '.git'))).toBe(true);
});

it('requires the exact branch for uncommitted, untracked and ignored files, and rechecks their state', async () => {
  const { path, branch, preview, remove, branches } = await session();
  const clean = await preview();
  mkdirSync(join(path, 'ignored'));
  writeFileSync(join(path, 'ignored', 'cache'), 'private');
  await expect(remove(clean)).rejects.toThrow(/变化/);
  expect((await preview()).dirty).toBe(true);
  writeFileSync(join(path, 'new.txt'), 'new');
  writeFileSync(join(path, 'source.txt'), 'dirty');
  const plan = await preview();
  expect(plan).toMatchObject({ dirty: true, unmerged: false });
  await expect(remove(plan, 'wrong')).rejects.toThrow();
  const changed = await preview();
  writeFileSync(join(path, 'source.txt'), 'newer dirty changes');
  await expect(remove(changed, branch)).rejects.toThrow(/变化/);
  expect(branches()).toContain(branch);
  expect(readFileSync(join(path, 'new.txt'), 'utf8')).toBe('new');
  expect(await remove(await preview(), branch)).toBe(true);
  expect(existsSync(path)).toBe(false);
  expect(branches()).not.toContain(branch);
});

it('rejects branch switches and new commits, then permits explicit confirmation of unmerged work', async () => {
  const { path, branch, git, preview, remove, branches } = await session();
  const first = await preview();
  git(path, 'switch', '-q', '-c', 'other');
  await expect(remove(first)).rejects.toThrow(/变化/);
  git(path, 'switch', '-q', branch);
  const second = await preview();
  git(path, 'commit', '-qm', 'unique', '--allow-empty');
  await expect(remove(second)).rejects.toThrow(/变化/);
  const unmerged = await preview();
  expect(unmerged).toMatchObject({ dirty: false, unmerged: true });
  await expect(remove(unmerged)).rejects.toThrow();
  expect(existsSync(path)).toBe(true);
  await remove(await preview(), branch);
  expect(branches()).toEqual(['main', 'other']);
});

it('blocks a live task and rechecks changes produced while stopping the session', async () => {
  const { manager, id, path, store, preview, remove } = await session();
  const plan = await preview();
  store.mutate((state) => {
    state.acpTasks.push({
      id: 'task',
      projectId: state.terminalProjects[0].id,
      creatorId: 'owner',
      targetId: id,
      inputId: 'input',
      prompt: 'test',
      title: 'test',
      status: 'running',
      attempt: 1,
      order: 1,
      createdAt: 1,
      updatedAt: 1,
    });
  });
  await expect(remove(plan)).rejects.toThrow(/运行/);
  store.mutate((state) => {
    state.acpTasks = [];
  });
  vi.spyOn(manager, 'stop').mockImplementationOnce(() => writeFileSync(join(path, 'late.txt'), 'late'));
  await expect(remove(await preview())).rejects.toThrow(/变化/);
  expect(existsSync(join(path, 'late.txt'))).toBe(true);
  expect(store.state.terminals).toHaveLength(1);
});

it('keeps the record and a branch advanced between checkout removal and conditional ref deletion', async () => {
  const { path, main, git, branch, store, preview, remove } = await session();
  const plan = await preview();
  const newer = git(main, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'later');
  const run = local.runFile;
  vi.spyOn(local, 'runFile').mockImplementation(async (file, args, options) => {
    if (args.includes('update-ref')) git(main, 'update-ref', `refs/heads/${branch}`, newer);
    return run(file, args, options);
  });
  await expect(remove(plan)).rejects.toThrow(/目录已移除/);
  expect(existsSync(path)).toBe(false);
  expect(git(main, 'rev-parse', `refs/heads/${branch}`)).toBe(newer);
  expect(store.state.terminals).toHaveLength(1);
});

it('blocks late workspace claims during removal and retains the session when Git refuses to remove', async () => {
  const { path, main, branch, store, git, branches, preview, remove } = await session();
  const run = local.runFile;
  let rejected = false;
  vi.spyOn(local, 'runFile').mockImplementation(async (file, args, options) => {
    if (args.includes('remove')) {
      expect(() =>
        store.mutate((state) => {
          state.terminalProjects.push({ id: 'late', name: 'late', workspace: path });
        }),
      ).toThrow(/占用/);
      rejected = true;
      git(main, 'worktree', 'lock', path);
    }
    return run(file, args, options);
  });
  await expect(remove(await preview())).rejects.toThrow(/未执行分支删除/);
  expect(rejected).toBe(true);
  expect(store.state.terminals).toHaveLength(1);
  expect(existsSync(path)).toBe(true);
  expect(branches()).toContain(branch);
  store.mutate((state) => {
    state.terminalProjects.push({ id: 'after', name: 'after', workspace: path });
  });
});

it('never attempts removal when the session cannot stop, and reports session cleanup failure separately', async () => {
  const { manager, store, branches, path, branch, preview, remove } = await session();
  vi.spyOn(manager, 'stop').mockImplementationOnce(() => {
    throw new Error('cannot stop');
  });
  await expect(remove(await preview())).rejects.toThrow('cannot stop');
  expect(existsSync(path)).toBe(true);
  expect(branches()).toContain(branch);
  const refuse = (state: typeof store.state) => {
    if (!state.terminals.length) throw new Error('isolated failure');
  };
  store.on('before-mutate', refuse);
  try {
    await expect(remove(await preview())).rejects.toThrow(/会话清理未完成/);
    expect(existsSync(path)).toBe(false);
    expect(branches()).not.toContain(branch);
    expect(store.state.terminals).toHaveLength(1);
  } finally {
    store.off('before-mutate', refuse);
  }
});
