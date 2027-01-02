import { lstat, mkdir, rmdir } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { directory } from './local-tools';
import type { WorktreePlan } from '../shared/workbench';

type Git = (cwd: string, args: string[], allowFailure?: boolean) => Promise<{ stdout: string; code: number }>;

export async function linkedWorktreeRoot(cwd: string, git: Git) {
  const result = await git(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'], true);
  if (result.code) return null;
  const [root, gitDir, common] = result.stdout.trimEnd().split(/\r?\n/);
  return common && relative(directory(gitDir), directory(common)) !== '' ? directory(root) : null;
}

export async function planWorktree(cwd: string, requested: string | undefined, git: Git): Promise<WorktreePlan> {
  const root = directory(cwd);
  const top = await git(root, ['rev-parse', '--show-toplevel'], true);
  if (top.code || relative(root, directory(top.stdout.trimEnd())) !== '')
    return { available: false, reason: '只有 Git 工作区的根目录可以创建 Worktree' };
  const parent = dirname(root);
  if (parent === root) return { available: false, reason: '磁盘根目录没有可用于创建 Worktree 的同级目录' };
  const [refs, list] = await Promise.all([
    git(root, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads']),
    git(root, ['worktree', 'list', '--porcelain', '-z']),
  ]);
  const fields = list.stdout.split('\0');
  const registered = fields
    .filter(line => line.startsWith('worktree ')).map(line => resolve(line.slice(9)));
  // A ref also occupies its namespace (e.g. yispace/1/topic blocks yispace/1).
  const key = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  const branches = [
    ...refs.stdout.trimEnd().split(/\r?\n/),
    ...fields.filter(line => line.startsWith('branch refs/heads/')).map(line => line.slice('branch refs/heads/'.length)),
  ].map(key);
  if (branches.includes('yispace'))
    return { available: false, reason: '已有分支 yispace 占用了 yispace/ 分支命名空间' };
  const taken = new Set(branches.filter(branch => branch.startsWith('yispace/')).map(branch => branch.split('/')[1]));
  const occupiedPaths = new Set(registered.map(key));
  async function candidate(name: string): Promise<Extract<WorktreePlan, { available: true }>> {
    const branch = 'yispace/' + name;
    const plan = { available: true as const, name, branch, path: '' };
    if (!name || /[\\/:*?"<>|\x00-\x20\x7f]/.test(name) || name === '.' || name === '..' || name.endsWith('.'))
      return { ...plan, error: '请输入单个名称，不能包含路径、空格或文件名保留字符' };
    if (requested !== undefined && (await git(root, ['check-ref-format', 'refs/heads/' + branch], true)).code)
      return { ...plan, error: '此名称无法用作 Git 分支名，请修改名称' };
    plan.path = join(parent, basename(root) + '-' + name);
    if (taken.has(key(name))) return { ...plan, error: '分支 ' + branch + ' 已存在或名称冲突，请修改名称' };
    if (occupiedPaths.has(key(plan.path)) || await lstat(plan.path).then(() => true, error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    })) return { ...plan, error: '目标路径已被占用，请修改名称' };
    return plan;
  }
  if (requested !== undefined) return candidate(requested);
  for (let number = 1; ; number++) {
    const plan = await candidate(String(number));
    if (!plan.error) return plan;
  }
}

export async function createWorktree(cwd: string, name: string | undefined, git: Git) {
  const plan = await planWorktree(cwd, name, git);
  if (!plan.available) throw new Error(plan.reason);
  if (plan.error) throw new Error(plan.error);
  // Git accepts an existing empty directory. Reserve the path exclusively before handing it to Git.
  await mkdir(plan.path).catch(error => {
    if (error.code === 'EEXIST') throw new Error('目标路径已被占用，请修改名称');
    throw error;
  });
  try {
    await git(cwd, ['worktree', 'add', '-b', plan.branch, '--', plan.path]);
  } catch (error) {
    await rmdir(plan.path).catch(() => {});
    throw error;
  }
  return { path: plan.path, branch: plan.branch };
}
