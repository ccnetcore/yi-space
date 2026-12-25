import { expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/main/store';
import { LocalTools, runFile } from '../src/main/local-tools';
import { GitManager, parseGitStatus } from '../src/main/git-manager';
import type { GitRepository, GitStatus } from '../src/shared/workbench';

async function deletionFixture() {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace git delete '));
  const project = join(root, 'repo');
  const workspace = join(project, 'sub');
  mkdirSync(workspace, { recursive: true });
  const git = (...args: string[]) => runFile('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { cwd: project });
  await git('init');
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  vi.spyOn(tools, 'inspect').mockResolvedValue({ windows: true, powershell: '', codex: '', npm: '', git: 'git' });
  const trash = vi.fn(async (target: string) => renameSync(target, join(root, `trash-${trash.mock.calls.length}`)));
  const manager = new GitManager(store, tools, trash);
  const { id } = await manager.call('git.add', project) as GitRepository;
  store.mutate(state => state.terminals.push({
    id: 'term', name: 'nested', workspace, engine: 'codex', mode: 'acp', createdAt: 1, updatedAt: 1,
  }));
  const remove = (path: string, expectedStatus = '??', options: Record<string, unknown> = {}) =>
    manager.call('git.action', { id, action: 'deleteNew', paths: [path], confirmed: true, expectedStatus, ...options });
  return { root, project, workspace, git, store, trash, remove };
}

it('trashes one literal new file and clears only its index entry, even before the first commit', async () => {
  const { root, project, git, store, trash, remove } = await deletionFixture();
  try {
    const selected = 'sub/[a] 中文.txt';
    const neighbor = 'sub/a 中文.txt';
    writeFileSync(join(project, selected), 'selected');
    writeFileSync(join(project, neighbor), 'neighbor');
    writeFileSync(join(project, '-new.txt'), 'untracked');
    await git('add', 'sub');
    await expect(remove(selected)).rejects.toThrow('状态');
    await expect(remove(selected, 'A ', { confirmed: false })).rejects.toThrow('确认');
    await expect(remove(selected, 'A ', { paths: [selected, neighbor] })).rejects.toThrow('一个');
    await expect(remove('-new.txt', '??', { terminalId: 'term' })).rejects.toThrow('工作区');
    expect(trash).not.toHaveBeenCalled();
    await remove('-new.txt');
    await remove(selected, 'A ', { terminalId: 'term' });
    expect(readFileSync(join(root, 'trash-1'), 'utf8')).toBe('untracked');
    expect(readFileSync(join(root, 'trash-2'), 'utf8')).toBe('selected');
    expect((await git('ls-files', '-z')).stdout).toBe(neighbor + '\0');
    expect(readFileSync(join(project, neighbor), 'utf8')).toBe('neighbor');
    writeFileSync(join(project, neighbor), 'edited after staging');
    await expect(remove(neighbor, 'A ')).rejects.toThrow('状态');
    await remove(neighbor, 'AM');
    expect(readFileSync(join(root, 'trash-3'), 'utf8')).toBe('edited after staging');
    expect((await git('status', '--porcelain')).stdout).toBe('');
  } finally {
    store.close();
  }
}, 30000);

it('refuses tracked, ambiguous, missing, directory, linked and out-of-scope Git deletion targets', async () => {
  const { root, project, workspace, git, store, trash, remove } = await deletionFixture();
  try {
    writeFileSync(join(project, 'tracked'), 'original');
    writeFileSync(join(project, 'gone'), 'base');
    await git('add', '.');
    await git('commit', '-m', 'base');
    writeFileSync(join(project, 'tracked'), 'edited');
    await git('rm', '--cached', '--', 'gone');
    writeFileSync(join(workspace, 'new'), 'safe');
    writeFileSync(join(root, 'outside'), 'outside');
    await expect(remove('tracked')).rejects.toThrow('新增文件');
    await expect(remove('gone')).rejects.toThrow('状态不明确');
    await expect(remove('sub/new', '??', { id: 'missing' })).rejects.toThrow('仓库记录');
    await expect(remove('sub/new', '??', { terminalId: 'missing' })).rejects.toThrow('工作区');
    for (const path of ['sub', 'sub/', 'sub/../tracked', '../outside', join(root, 'outside'), '.git/config', 'sub/*'])
      await expect(remove(path)).rejects.toThrow();
    await git('add', 'sub/new');
    renameSync(workspace, join(root, 'moved'));
    await expect(remove('sub/new', 'A ')).rejects.toThrow();
    symlinkSync(join(root, 'moved'), workspace, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(remove('sub/new', 'A ')).rejects.toThrow();
    await expect(remove('sub')).rejects.toThrow();
    await runFile('git', ['init'], { cwd: root });
    renameSync(join(project, '.git'), join(root, 'old-metadata'));
    await expect(remove('tracked')).rejects.toThrow('仓库路径已变化');
    expect(trash).not.toHaveBeenCalled();
    expect(readFileSync(join(root, 'moved', 'new'), 'utf8')).toBe('safe');
    expect(readFileSync(join(root, 'outside'), 'utf8')).toBe('outside');
  } finally {
    store.close();
  }
}, 30000);

it('keeps the index on trash failure and refuses to unstage a concurrent replacement', async () => {
  const { root, project, git, store, trash, remove } = await deletionFixture();
  try {
    const target = join(project, 'new');
    writeFileSync(target, 'original');
    await git('add', 'new');
    trash.mockRejectedValueOnce(new Error('unavailable'));
    await expect(remove('new', 'A ')).rejects.toThrow('移至回收站失败');
    expect(readFileSync(target, 'utf8')).toBe('original');
    expect((await git('show', ':new')).stdout).toBe('original');
    trash.mockImplementationOnce(async path => {
      renameSync(path, join(root, 'recycled'));
      writeFileSync(path, 'replacement');
      await git('add', 'new');
      renameSync(path, join(root, 'replacement'));
    });
    await expect(remove('new', 'A ')).rejects.toThrow('已移至回收站，但取消暂存失败');
    expect((await git('show', ':new')).stdout).toBe('replacement');
    expect(readFileSync(join(root, 'recycled'), 'utf8')).toBe('original');
  } finally {
    store.close();
  }
}, 30000);

it('restores only tracked worktree changes inside the session, retaining the index and rejecting stale or linked targets', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace restore '));
  const project = join(root, 'repo');
  const workspace = join(project, 'sub');
  mkdirSync(workspace, { recursive: true });
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  vi.spyOn(tools, 'inspect').mockResolvedValue({ windows: true, powershell: '', codex: '', npm: '', git: 'git' });
  const manager = new GitManager(store, tools);
  const git = (...args: string[]) => runFile('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { cwd: project });
  try {
    await git('init');
    const path = 'sub/[one].txt';
    const target = join(project, path);
    writeFileSync(target, 'head');
    writeFileSync(join(project, 'other.txt'), 'base');
    await git('add', '.');
    await git('commit', '-m', 'base');
    const { id } = await manager.call('git.add', project) as GitRepository;
    store.mutate(state => state.terminals.push({
      id: 'term', name: 'nested', workspace, engine: 'codex', mode: 'acp', createdAt: 1, updatedAt: 1,
    }));
    const restore = (file: string, confirmed = true) => manager.call('git.action', {
      action: 'discard', id, paths: [file], terminalId: 'term', confirmed,
    });
    writeFileSync(target, 'index');
    await git('add', '.');
    await expect(restore(path)).rejects.toThrow('未暂存');
    writeFileSync(target, 'working');
    writeFileSync(join(project, 'other.txt'), 'outside');
    writeFileSync(join(workspace, 'o.txt'), 'untracked');
    await expect(restore(path, false)).rejects.toThrow('确认');
    await expect(restore('other.txt')).rejects.toThrow('工作区');
    await expect(restore('sub/o.txt')).rejects.toThrow('未暂存');
    await restore(path);
    expect(readFileSync(target, 'utf8')).toBe('index');
    expect((await git('show', ':' + path)).stdout).toBe('index');
    expect(readFileSync(join(workspace, 'o.txt'), 'utf8')).toBe('untracked');
    expect(readFileSync(join(project, 'other.txt'), 'utf8')).toBe('outside');
    unlinkSync(target);
    await restore(path);
    expect(readFileSync(target, 'utf8')).toBe('index');
    renameSync(workspace, join(root, 'moved'));
    symlinkSync(join(root, 'moved'), workspace, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(restore(path)).rejects.toThrow();
  } finally {
    store.close();
  }
}, 30000);

it('lists and isolates literal per-file changes for root, rename, empty and first-parent merge commits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace history '));
  const project = join(root, 'repo');
  mkdirSync(project);
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  vi.spyOn(tools, 'inspect').mockResolvedValue({ windows: true, powershell: '', codex: '', npm: '', git: 'git' });
  const manager = new GitManager(store, tools);
  const git = (...args: string[]) => runFile('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { cwd: project });
  const head = async () => (await git('rev-parse', 'HEAD')).stdout.trim();
  try {
    await git('init');
    const { id } = await manager.call('git.add', project) as GitRepository;
    const files = (commit: string) => manager.call('git.commitFiles', { id, commit });
    const diff = (commit: string, path: string) => manager.call('git.diff', { id, commit, path });
    const first = '[a] 中文.txt';
    const second = 'a 中文.txt';
    writeFileSync(join(project, first), 'selected only\n');
    writeFileSync(join(project, second), 'unrelated\n');
    await git('add', '.');
    await git('commit', '-m', 'root');
    const initial = await head();
    expect(await files(initial)).toEqual([{ status: 'A', path: first }, { status: 'A', path: second }]);
    expect(await diff(initial, first)).toContain('+selected only');
    expect(await diff(initial, first)).not.toContain('unrelated');
    await expect(diff(initial, '.')).rejects.toThrow('没有该文件');
    await expect(files('--all')).rejects.toThrow();
    await git('switch', '-c', 'topic');
    renameSync(join(project, first), join(project, '-renamed.txt'));
    unlinkSync(join(project, second));
    await git('add', '-A');
    await git('commit', '-m', 'rename and delete');
    const renamed = await head();
    expect(await files(renamed)).toEqual(expect.arrayContaining([
      { status: 'R', path: '-renamed.txt', originalPath: first }, { status: 'D', path: second },
    ]));
    expect(await diff(renamed, '-renamed.txt')).toContain('rename from ' + first);
    expect(await diff(renamed, second)).toContain('-unrelated');
    await git('switch', '-');
    await git('merge', '--no-ff', 'topic', '-m', 'merge');
    const merged = await head();
    expect(await files(merged)).toEqual(await files(renamed));
    expect(await diff(merged, second)).toContain('-unrelated');
    await git('commit', '--allow-empty', '-m', 'empty');
    expect(await files(await head())).toEqual([]);
    renameSync(join(project, '-renamed.txt'), join(project, 'moved.txt'));
    mkdirSync(join(project, '-renamed.txt'));
    writeFileSync(join(project, '-renamed.txt', 'child'), 'separate child');
    await git('add', '-A');
    await git('commit', '-m', 'replace a file with a folder');
    const moved = await diff(await head(), 'moved.txt');
    expect(moved).toContain('rename from -renamed.txt');
    expect(moved).not.toContain('separate child');
  } finally {
    store.close();
  }
}, 30000);

it('plans sibling worktrees against Git refs and disk, and recognizes independently created worktrees', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace worktree '));
  const path = join(root, '测试 repo');
  mkdirSync(path);
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  const manager = new GitManager(store, tools);
  const git = (...args: string[]) => runFile('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { cwd: path });
  const plan = (name?: string, source = path) => manager.call('git.worktree.plan', { path: source, name });
  const create = (name: string) => manager.call('git.worktree.create', { path, name });
  try {
    const env = { windows: true, powershell: '', codex: '', npm: '', git: 'git' };
    vi.spyOn(tools, 'inspect').mockResolvedValue(env).mockResolvedValueOnce({ ...env, git: '' });
    expect(await plan()).toMatchObject({ available: false, reason: '未检测到 Git' });
    expect(await plan()).toMatchObject({ available: false });
    await git('init');
    expect(await plan()).toMatchObject({ available: true, name: '1' });
    await create('empty');
    expect(await manager.call('git.worktree.root', path + '-empty')).toBe(path + '-empty');
    writeFileSync(join(path, 'tracked.txt'), 'base');
    await git('add', '.');
    await git('commit', '-m', 'base');
    writeFileSync(join(path, 'tracked.txt'), 'local edits');
    const nested = join(path, 'nested');
    mkdirSync(nested);
    expect(await plan(undefined, nested)).toMatchObject({ available: false });
    await expect(manager.call('git.worktree.create', { path: nested, name: '1' })).rejects.toThrow('根目录');
    expect(await manager.call('git.worktree.root', path)).toBeNull();

    mkdirSync(path + '-1');
    await git('branch', 'yispace/2');
    await git('branch', 'yispace/3/topic');
    expect(await plan()).toMatchObject({ name: '4', path: path + '-4', branch: 'yispace/4' });
    await expect(create('1')).rejects.toThrow('路径已被占用');
    await expect(create('2')).rejects.toThrow('分支');
    for (const invalid of ['../nested', 'a\\b', path, 'bad..ref'])
      await expect(create(invalid)).rejects.toThrow();

    const attempts = await Promise.allSettled([create('中文'), create('中文')]);
    expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(readFileSync(join(path + '-中文', 'tracked.txt'), 'utf8')).toBe('base');
    expect(readFileSync(join(path, 'tracked.txt'), 'utf8')).toBe('local edits');
    expect((await git('-C', path + '-中文', 'branch', '--show-current')).stdout.trim()).toBe('yispace/中文');
    const external = join(root, 'external');
    await git('worktree', 'add', '--detach', external, 'HEAD');
    mkdirSync(join(external, 'sub'));
    expect(await manager.call('git.worktree.root', join(external, 'sub'))).toBe(external);
    expect(await plan(undefined, external)).toMatchObject({ name: '1', path: external + '-1' });
    const parallel = await Promise.all([manager.addWorktree(path), manager.addWorktree(path)]);
    expect(parallel.sort()).toEqual([path + '-4', path + '-5']);
  } finally {
    store.close();
  }
}, 60000);

it('hides unavailable workspace branches and preserves files when a branch switch would conflict', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-branch-check-'));
  const repoPath = join(root, 'repo');
  mkdirSync(repoPath);
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  const manager = new GitManager(store, tools);
  try {
    const environment = await tools.inspect();
    vi.spyOn(tools, 'inspect').mockResolvedValueOnce({ ...environment, git: '' });
    expect(await manager.call('git.workspaceBranches', repoPath)).toBeNull();
    expect(await manager.call('git.workspaceBranches', repoPath)).toBeNull();
    const repo = (await manager.call('git.init', repoPath)) as GitRepository;
    const git = (...args: string[]) => runFile(environment.git, ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { cwd: repoPath });
    const path = join(repoPath, 'draft.txt');
    writeFileSync(path, 'base');
    await git('add', '--', 'draft.txt');
    await git('commit', '-m', 'base');
    const original = (await git('branch', '--show-current')).stdout.trim();
    await git('switch', '-c', 'feature');
    writeFileSync(path, 'feature');
    await git('commit', '-am', 'feature');
    await git('switch', original);
    writeFileSync(path, 'local');
    const changeBranch = () => manager.call('git.action', { id: repo.id, action: 'branch.switch', name: 'feature' });
    await expect(changeBranch()).rejects.toThrow();
    expect(readFileSync(path, 'utf8')).toBe('local');
    await git('commit', '-am', 'local');
    await expect(git('merge', 'feature')).rejects.toThrow();
    expect(await manager.call('git.workspaceBranches', repoPath)).toMatchObject({ branch: original, conflicted: true });
    await expect(changeBranch()).rejects.toThrow('合并冲突');
  } finally { store.close(); }
});

it('parses NUL-delimited filenames, rename origins and conflicts without splitting paths', () => {
  expect(parseGitStatus('R  新 名.txt\0旧 名.txt\0?? [literal].txt\0UU 冲突.txt\0')).toEqual([
    { path: '新 名.txt', originalPath: '旧 名.txt', index: 'R', worktree: ' ', conflict: false },
    { path: '[literal].txt', originalPath: undefined, index: '?', worktree: '?', conflict: false },
    { path: '冲突.txt', originalPath: undefined, index: 'U', worktree: 'U', conflict: true },
  ]);
});

it('resolves merge and rebase conflicts and reports operation state in linked worktrees', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-git-conflicts-'));
  const repoPath = join(root, 'repo');
  const linkedPath = join(root, 'linked');
  mkdirSync(repoPath);
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  const manager = new GitManager(store, tools);
  try {
    const repo = (await manager.call('git.init', repoPath)) as GitRepository;
    const environment = await tools.inspect();
    const git = (cwd: string, ...args: string[]) => runFile(environment.git, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd });
    const action = (id: string, action: string, values: Record<string, unknown> = {}) => manager.call('git.action', { id, action, ...values });
    const status = (id: string) => manager.call('git.status', id) as Promise<GitStatus>;
    await action(repo.id, 'identity', { name: 'Fixture', email: 'fixture@example.invalid' });
    writeFileSync(join(repoPath, 'conflict.txt'), 'base\n');
    await git(repoPath, 'add', '.');
    await git(repoPath, 'commit', '-m', 'base');
    const base = (await status(repo.id)).branch;

    await git(repoPath, 'branch', 'merge-side');
    await git(repoPath, 'worktree', 'add', '-b', 'linked-main', linkedPath, base);
    writeFileSync(join(linkedPath, 'conflict.txt'), 'linked version\n');
    await git(linkedPath, 'commit', '-am', 'linked edit');
    writeFileSync(join(repoPath, 'conflict.txt'), 'incoming version\n');
    await git(repoPath, 'switch', 'merge-side');
    await git(repoPath, 'commit', '-am', 'incoming edit');
    const linkedRepo = (await manager.call('git.add', linkedPath)) as GitRepository;
    await expect(action(linkedRepo.id, 'merge', { name: 'merge-side', expectedBranch: 'linked-main' })).rejects.toThrow();
    expect(await status(linkedRepo.id)).toMatchObject({ merging: true, files: [{ conflict: true }] });
    const conflicted = (await status(linkedRepo.id)).files.find(file => file.conflict)!;
    await action(linkedRepo.id, 'resolve.theirs', { paths: [conflicted.path], confirmed: true });
    expect((await status(linkedRepo.id)).files.some(file => file.conflict)).toBe(false);
    await action(linkedRepo.id, 'merge.continue');
    expect((await status(linkedRepo.id)).merging).toBe(false);

    const mainRepo = (await manager.call('git.add', repoPath)) as GitRepository;
    await git(repoPath, 'switch', base);
    await git(repoPath, 'branch', 'rebase-side');
    await git(repoPath, 'switch', 'rebase-side');
    writeFileSync(join(repoPath, 'conflict.txt'), 'rebase side\n');
    await git(repoPath, 'commit', '-am', 'rebase-side edit');
    await git(repoPath, 'switch', base);
    writeFileSync(join(repoPath, 'conflict.txt'), 'base side\n');
    await git(repoPath, 'commit', '-am', 'base edit');
    await git(repoPath, 'switch', 'rebase-side');
    await expect(action(mainRepo.id, 'rebase', { name: base, expectedBranch: 'rebase-side', confirmed: true })).rejects.toThrow();
    expect(await status(mainRepo.id)).toMatchObject({ rebasing: true, files: [{ conflict: true }] });
    const rebaseConflict = (await status(mainRepo.id)).files.find(file => file.conflict)!;
    await expect(action(mainRepo.id, 'discard', { paths: [rebaseConflict.path], confirmed: true })).rejects.toThrow('无冲突');
    await action(mainRepo.id, 'resolve.theirs', { paths: [rebaseConflict.path], confirmed: true });
    await action(mainRepo.id, 'rebase.continue');
    expect(await status(mainRepo.id)).toMatchObject({ rebasing: false, branch: 'rebase-side' });
  } finally {
    store.close();
  }
}, 60000);

it('real Git repository lifecycle, literal paths, branch, stash, clone and local remote synchronization', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace git '));
  const repoPath = join(root, '项目 空格');
  mkdirSync(repoPath);
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  const manager = new GitManager(store, tools);
  try {
    const repo = (await manager.call('git.init', repoPath)) as GitRepository;
    const action = (action: string, values: Record<string, unknown> = {}) =>
      manager.call('git.action', { id: repo.id, action, ...values });
    const status = () => manager.call('git.status', repo.id) as Promise<GitStatus>;
    await action('identity', { name: 'Fixture User', email: 'fixture@example.invalid' });
    writeFileSync(join(repoPath, '[literal] 中文.txt'), 'first\n');
    writeFileSync(join(repoPath, 'l 中文.txt'), 'must remain untracked\n');
    await action('stage', { paths: ['[literal] 中文.txt'] });
    expect((await status()).files.find((f) => f.path === 'l 中文.txt')?.index).toBe('?');
    await action('unstage', { paths: ['[literal] 中文.txt'] });
    expect(existsSync(join(repoPath, '[literal] 中文.txt'))).toBe(true);
    await action('stage', { paths: ['[literal] 中文.txt'] });
    await action('commit', { message: 'Initial fixture' });
    const base = (await status()).branch;
    writeFileSync(join(repoPath, '[literal] 中文.txt'), 'second\n');
    expect(await manager.call('git.diff', { id: repo.id, path: '[literal] 中文.txt' })).toContain('+second');
    await expect(action('discard', { paths: ['[literal] 中文.txt'] })).rejects.toThrow('确认');
    await action('discard', { paths: ['[literal] 中文.txt'], confirmed: true });
    expect(readFileSync(join(repoPath, '[literal] 中文.txt'), 'utf8').replaceAll('\r\n', '\n')).toBe(
      'first\n',
    );
    await expect(action('stage', { paths: ['../outside.txt'] })).rejects.toThrow();
    await action('branch.create', { name: 'feature/test' });
    expect((await status()).branch).toBe('feature/test');
    renameSync(join(repoPath, '[literal] 中文.txt'), join(repoPath, 'renamed.txt'));
    await action('stage', { paths: ['[literal] 中文.txt', 'renamed.txt'] });
    expect((await status()).files.some((f) => f.originalPath === '[literal] 中文.txt')).toBe(true);
    await action('unstage', { paths: ['renamed.txt'] });
    await action('stage', { paths: ['[literal] 中文.txt', 'renamed.txt'] });
    await action('commit', { message: 'Rename fixture' });
    await action('branch.switch', { name: base });
    await action('merge', { name: 'feature/test' });
    await action('branch.delete', { name: 'feature/test', confirmed: true });
    await action('stash.save', { message: 'save untracked' });
    expect((await status()).stashes).toHaveLength(1);
    expect(existsSync(join(repoPath, 'l 中文.txt'))).toBe(false);
    await action('stash.pop', { name: 'stash@{0}' });
    expect(existsSync(join(repoPath, 'l 中文.txt'))).toBe(true);
    const bare = join(root, 'remote.git');
    mkdirSync(bare);
    await runFile((await tools.inspect()).git, ['init', '--bare', bare]);
    await action('remote.save', { name: 'origin', url: bare });
    await action('push');
    await action('fetch');
    await action('pull');
    const clone = (await manager.call('git.clone', {
      url: bare,
      parent: root,
      name: 'clone',
    })) as GitRepository;
    expect(existsSync(join(clone.path, 'renamed.txt'))).toBe(true);
    const cloneStatus = (await manager.call('git.status', clone.id)) as GitStatus;
    expect(cloneStatus.branches.filter((b) => b.remote).map((b) => b.name)).toEqual([`origin/${base}`]);
    await action('remote.remove', { name: 'origin', confirmed: true });
    expect((await status()).remotes).toHaveLength(0);
    await manager.call('git.remove', clone.id);
    expect(existsSync(join(clone.path, '.git'))).toBe(true);
    const readded = (await manager.call('git.add', clone.path)) as GitRepository;
    renameSync(clone.path, join(root, 'moved-clone'));
    await expect(manager.call('git.status', readded.id)).rejects.toThrow('请选择存在的绝对文件夹路径');
    await expect(manager.call('git.remove', readded.id)).resolves.toBe(true);
    expect(existsSync(clone.path)).toBe(false);
    store.close();
    const reopened = new Store(join(root, 'data'));
    expect(reopened.state.repositories).toHaveLength(1);
    reopened.close();
  } catch (e) {
    store.close();
    throw e;
  }
}, 60000);
