import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { Store, id } from './store';
import { LocalTools, directory, runFile } from './local-tools';
import { createWorktree, linkedWorktreeRoot, planWorktree } from './git-worktrees';
import { t } from '../shared/i18n';
import { workspaceMutationPath } from './workspace-file';
import { gitNewFileStatus, type GitCommitFile, type GitFile, type GitRepository, type GitStatus, type WorkspaceBranches } from '../shared/workbench';

const ID = z.string().min(1).max(150);
const gitPath = z.string().min(1).max(4000).refine(path => !path.includes('\0'));
const commitHash = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const commitDiff = [
  'show', '--format=', '--no-color', '--no-ext-diff', '--no-textconv', '--no-show-signature',
  '--root', '--diff-merges=first-parent', '--find-renames',
];
const label = z.string().trim().max(80).refine((value) => !/[\x00-\x1f\x7f]/.test(value));
const groupName = label.refine((value) => !!value && value !== '未分组', '请输入有效的分组名称');
const groupTarget = z.object({ project: z.string().min(1).max(80) }).strict();
const text = z
  .string()
  .trim()
  .min(1)
  .max(4000)
  .refine((s) => !/[\x00-\x1f\x7f]/.test(s));
export function parseGitStatus(output: string): GitFile[] {
  const tokens = output.split('\0');
  const files: GitFile[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const index = token[0],
      worktree = token[1],
      path = token.slice(3);
    const originalPath = /[RC]/.test(index + worktree) ? tokens[++i] : undefined;
    files.push({
      path,
      originalPath,
      index,
      worktree,
      conflict: ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(index + worktree),
    });
  }
  return files;
}
export class GitManager {
  private removingWorktree = false;
  private locks = new Set<string>();
  private worktreeQueues = new Map<string, Promise<void>>();
  constructor(
    private store: Store,
    private tools: LocalTools,
    private trashItem?: (path: string) => Promise<void>,
  ) {}
  get busy() {
    return this.removingWorktree || this.locks.size > 0 || this.worktreeQueues.size > 0;
  }
  async withWorktreeRemoval<Result>(operation: () => Promise<Result>) {
    if (this.busy) throw new Error(t('app.worktree.busy'));
    this.removingWorktree = true;
    try {
      return await operation();
    } finally {
      this.removingWorktree = false;
    }
  }
  private repositoryRecord(value: unknown) {
    const key = ID.parse(value);
    const repo = this.store.state.repositories.find((r) => r.id === key);
    if (!repo) throw new Error('仓库记录不存在');
    return repo;
  }
  private repository(value: unknown) {
    const repo = this.repositoryRecord(value);
    directory(repo.path);
    return repo;
  }
  private async run(cwd: string, args: string[], allowFailure = false, network = false) {
    const tools = await this.tools.inspect();
    if (!tools.git) throw new Error('未找到 Git，请按环境引导安装 Git for Windows 后重新检测');
    // Stash uses internal magic pathspecs; limit literal matching to direct file operations.
    return runFile(
      tools.git,
      [
        '--no-pager',
        ...(['add', 'restore', 'rm', 'diff', 'ls-files'].includes(args[0]) ? ['--literal-pathspecs'] : []),
        '-c',
        'core.quotepath=false',
        ...args,
      ],
      {
        cwd,
        allowFailure,
        timeout: args[0] === 'worktree' && args[1] === 'add' ? 0 : network ? 120000 : 30000,
        env: { ...this.tools.env(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
      },
    );
  }
  private async root(path: string) {
    const cwd = directory(path);
    const result = await this.run(cwd, ['rev-parse', '--show-toplevel']);
    return directory(result.stdout.trim());
  }
  private async pushCredentialOptions(cwd: string, remotes: GitStatus['remotes']) {
    const hosts = new Set<string>();
    for (const remote of remotes) {
      const url = URL.parse(remote.url);
      if (url?.protocol !== 'https:') continue;
      if (url.username || url.password) return [];
      hosts.add(url.host);
    }
    if (!hosts.size) return [];
    const keys = await this.run(
      cwd,
      ['config', '--show-scope', '--name-only', '--get-regexp', '^credential(\\..*)?\\.(helper|username|usehttppath)$'],
      true,
    );
    if (keys.code !== 0) return [];
    const entries = keys.stdout.trimEnd().split(/\r?\n/);
    const sharedHelper = entries.some((entry) => /^(system|global)\tcredential\.helper$/.test(entry));
    const repositoryHelper = entries.some((entry) => /^(local|worktree)\tcredential\.helper$/.test(entry));
    if (!sharedHelper || !repositoryHelper || entries.includes('command\tcredential.helper')) return [];
    for (const entry of entries) {
      if (entry.endsWith('\tcredential.helper')) continue;
      const scope = /\tcredential\.(.+)\.[^.]+$/.exec(entry)?.[1];
      const url = scope && URL.parse(scope);
      if (!url || url.host.includes('*')) return [];
      hosts.delete(url.host);
    }
    if (!hosts.size) return [];
    const reset = await this.run(
      cwd,
      ['config', '--name-only', '--get-regexp', '^credential\\.helper$', '^$'],
      true,
    );
    if (reset.code !== 1) return [];
    return [...hosts].flatMap((host) => ['-c', `credential.https://${host}.useHttpPath=true`]);
  }
  private add(path: string, worktreeSessionId?: string): GitRepository {
    const existing = this.store.state.repositories.find((r) => r.path.toLowerCase() === path.toLowerCase());
    if (existing?.worktreeSessionId && !worktreeSessionId) {
      return this.store.mutate(state => {
        const repo = state.repositories.find(item => item.id === existing.id)!;
        delete repo.worktreeSessionId;
        return repo;
      });
    }
    if (existing) return existing;
    return this.store.mutate((s) => {
      const record = { id: id(), path, name: basename(path), createdAt: Date.now(),
        ...(worktreeSessionId && { worktreeSessionId }) };
      s.repositories.push(record);
      return record;
    });
  }
  private async lock<T>(key: string, fn: () => Promise<T>) {
    if (this.removingWorktree) throw new Error(t('app.worktree.busy'));
    if (this.locks.has(key)) throw new Error('此仓库正在执行操作，请等待完成');
    this.locks.add(key);
    try {
      return await fn();
    } finally {
      this.locks.delete(key);
    }
  }
  async addWorktree(path: string, name?: string): Promise<string> {
    return (await this.addWorktreeWithBranch(path, name)).path;
  }
  async delegatedWorktreeBranch(creator: string, workspace: string) {
    const root = directory(creator);
    const target = directory(workspace);
    const list = await this.run(root, ['worktree', 'list', '--porcelain', '-z']);
    for (const row of list.stdout.split('\0\0')) {
      const [path, ...fields] = row.split('\0');
      if (!path.startsWith('worktree ') || relative(target, path.slice(9))) continue;
      const ref = fields.find(field => field.startsWith('branch refs/heads/yispace/'));
      if (!ref || fields.some(field => field.startsWith('prunable'))) return;
      const branch = ref.slice('branch refs/heads/'.length);
      if (!relative(target, root + '-' + branch.slice('yispace/'.length))) return branch;
    }
  }
  async addWorktreeWithBranch(path: string, name?: string) {
    const root = directory(path);
    const common = await this.run(root, ['rev-parse', '--git-common-dir']);
    const key = directory(resolve(root, common.stdout.trimEnd()));
    // Linked checkouts share branch names. Choose automatic numbers inside the same queue.
    const previous = this.worktreeQueues.get(key) ?? Promise.resolve();
    const operation = previous.then(() => this.lock(root, () => createWorktree(root, name, this.run.bind(this))));
    const tail = operation.then(() => {}, () => {});
    this.worktreeQueues.set(key, tail);
    try {
      return await operation;
    } finally {
      if (this.worktreeQueues.get(key) === tail) this.worktreeQueues.delete(key);
    }
  }
  async status(repo: GitRepository): Promise<GitStatus> {
    // Status fields are fetched as one coherent refresh; a failed command is surfaced instead of hiding data.
    const results = await Promise.all([
      this.run(repo.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
      this.run(repo.path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], true),
      this.run(repo.path, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], true),
      this.run(repo.path, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'], true),
      this.run(repo.path, [
        'for-each-ref',
        '--format=%(refname:short)%00%(HEAD)%00%(upstream:short)%00%(refname)',
        'refs/heads',
        'refs/remotes',
      ]),
      this.run(repo.path, ['log', '-80', '--date=iso-strict', '--format=%H%x00%h%x00%an%x00%aI%x00%s'], true),
      this.run(repo.path, ['remote', '-v']),
      this.run(repo.path, ['stash', 'list', '--format=%gd%x00%gs']),
      this.run(repo.path, ['rev-parse', '--git-path', 'MERGE_HEAD']),
      this.run(repo.path, ['rev-parse', '--git-path', 'rebase-merge']),
      this.run(repo.path, ['rev-parse', '--git-path', 'rebase-apply/rebasing']),
      this.run(repo.path, ['config', '--get', 'user.name'], true),
      this.run(repo.path, ['config', '--get', 'user.email'], true),
    ]);
    const [status, branch, upstream, counts, refs, log, remotes, stashes, mergePath, rebaseMergePath, rebaseApplyPath, user, email] = results;
    const [ahead, behind] = counts.stdout.trim().split(/\s+/).map(Number);
    return {
      branch: branch.stdout.trim() || '分离 HEAD',
      upstream: upstream.stdout.trim(),
      ahead: ahead || 0,
      behind: behind || 0,
      files: parseGitStatus(status.stdout),
      branches: refs.stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .flatMap((line) => {
          const [name, head, upstream, full] = line.trim().split('\0');
          if (!full || full.endsWith('/HEAD') || name.endsWith('/HEAD')) return [];
          return [{ name, current: head === '*', remote: full.startsWith('refs/remotes/'), upstream }];
        }),
      commits: log.stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [hash, short, author, date, subject] = line.split('\0');
          return { hash, short, author, date, subject };
        }),
      remotes: [
        ...new Map(
          remotes.stdout
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => {
              const [name, url] = line.split(/\s+/);
              return [name, { name, url }];
            }),
        ).values(),
      ],
      stashes: stashes.stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [ref, message] = line.split('\0');
          return { ref, message };
        }),
      merging: existsSync(resolve(repo.path, mergePath.stdout.trim())),
      rebasing: existsSync(resolve(repo.path, rebaseMergePath.stdout.trim())) || existsSync(resolve(repo.path, rebaseApplyPath.stdout.trim())),
      user: { name: user.stdout.trim(), email: email.stdout.trim() },
    };
  }
  private async commitFiles(repo: GitRepository, commit: string) {
    const { stdout } = await this.run(repo.path, [...commitDiff, '--name-status', '-z', commit, '--']);
    const tokens = stdout.split('\0');
    const files: GitCommitFile[] = [];
    for (let offset = 0; tokens[offset];) {
      const status = tokens[offset++][0];
      const originalPath = status === 'R' || status === 'C' ? tokens[offset++] : undefined;
      const path = tokens[offset++];
      if (!path) throw new Error('无法读取提交文件列表');
      files.push({ status, path, originalPath });
    }
    return files;
  }
  private async changedPaths(repo: GitRepository, paths: string[]) {
    const status = parseGitStatus(
      (await this.run(repo.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).stdout,
    );
    for (const p of paths)
      if (!status.some((f) => f.path === p || f.originalPath === p))
        throw new Error(`改动列表已变化，请刷新：${p}`);
    return status;
  }
  private async mutationWorkspace(repo: GitRepository, terminalId?: string) {
    const workspace = terminalId === undefined ? repo.path :
      this.store.state.terminals.find(item => item.id === terminalId)?.workspace;
    if (!workspace || directory(workspace) !== workspace || await this.root(repo.path) !== repo.path)
      throw new Error('工作区或仓库路径已变化，请刷新');
    return workspace;
  }
  private async deleteNewFile(repo: GitRepository, path: string, expectedStatus: string, terminalId?: string) {
    if (!this.trashItem) throw new Error('当前环境不支持移至回收站');
    const workspace = await this.mutationWorkspace(repo, terminalId);
    const entry = async () => {
      const files = await this.changedPaths(repo, [path]);
      const matches = files.filter(file => file.path === path || file.originalPath === path);
      if (matches.length !== 1 || matches[0].path !== path) throw new Error('文件状态不明确，请刷新');
      return matches[0];
    };
    const indexEntry = async () => (await this.run(repo.path, ['ls-files', '--stage', '-z', '--', path])).stdout;
    const staged = expectedStatus !== '??';
    const index = staged ? await indexEntry() : '';
    const file = await entry();
    if (gitNewFileStatus(file) !== expectedStatus ||
        (staged && /^100(?:644|755) [0-9a-f]+ 0\t([^\0]+)\0$/.exec(index)?.[1] !== path))
      throw new Error('只能删除状态未变化、无冲突的新增文件，请刷新');
    const target = workspaceMutationPath(repo.path, path);
    if (relative(repo.path, target).split(sep).join('/') !== path || !lstatSync(target).isFile())
      throw new Error('只能删除仓库内的单个普通文件');
    if (workspace !== repo.path) workspaceMutationPath(workspace, target);
    try {
      await this.trashItem(target);
    } catch (error) {
      throw new Error(`移至回收站失败，未取消暂存：${String(error)}`);
    }
    if (staged) {
      try {
        await this.mutationWorkspace(repo, terminalId);
        const remaining = await entry();
        if (remaining.index !== 'A' || remaining.worktree !== 'D' || await indexEntry() !== index)
          throw new Error('文件或暂存区已变化');
        await this.run(repo.path, ['rm', '--cached', '--', path]);
      } catch (error) {
        throw new Error(`文件已移至回收站，但取消暂存失败，请检查暂存区：${String(error)}`);
      }
    }
    return '已将新增文件移至回收站';
  }
  async call(method: string, raw: unknown): Promise<unknown> {
    if (method === 'git.worktree.root') {
      const path = text.parse(raw);
      if (!existsSync(path) || !(await this.tools.inspect()).git) return null;
      return linkedWorktreeRoot(directory(path), this.run.bind(this));
    }
    if (method === 'git.worktree.plan' || method === 'git.worktree.create') {
      const { path, name } = z.object({ path: text, name: z.string().max(120).optional() }).parse(raw);
      if (method === 'git.worktree.create') {
        if (!name) throw new Error('请输入 Worktree 名称');
        return this.addWorktree(path, name);
      }
      if (!(await this.tools.inspect()).git) return { available: false, reason: '未检测到 Git' };
      return planWorktree(path, name, this.run.bind(this));
    }
    if (method === 'git.workspaceBranches') {
      const path = text.parse(raw);
      if (!existsSync(path) || !(await this.tools.inspect()).git) return null;
      const result = await this.run(directory(path), ['rev-parse', '--show-toplevel'], true);
      if (result.code) return null;
      const root = directory(result.stdout.trim());
      const [head, refs, unmerged] = await Promise.all([
        this.run(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], true),
        this.run(root, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads']),
        this.run(root, ['ls-files', '--unmerged', '-z']),
      ]);
      return { root, branch: head.stdout.trim() || '分离 HEAD', branches: refs.stdout.trim().split(/\r?\n/).filter(Boolean), conflicted: !!unmerged.stdout } satisfies WorkspaceBranches;
    }
    if (method === 'git.project.create') {
      const { name } = z.object({ name: groupName }).strict().parse(raw);
      return this.store.mutate((state) => {
        const groups = (state.settings.gitProjectGroups ??= []);
        if (groups.includes(name)) throw new Error('分组名称已存在');
        groups.push(name);
        return true;
      });
    }
    if (method === 'git.project.rename' || method === 'git.project.delete') {
      const { project, name } = method === 'git.project.rename'
        ? groupTarget.extend({ name: groupName }).parse(raw)
        : { ...groupTarget.parse(raw), name: undefined };
      return this.store.mutate((state) => {
        const groups = state.settings.gitProjectGroups ?? [];
        const index = groups.indexOf(project);
        if (index < 0) throw new Error('分组不存在');
        if (name === undefined) groups.splice(index, 1);
        else {
          if (name !== project && groups.includes(name)) throw new Error('分组名称已存在');
          groups[index] = name;
        }
        for (const repo of state.repositories) {
          if (repo.project !== project) continue;
          if (name === undefined) delete repo.project;
          else repo.project = name;
        }
        return true;
      });
    }
    if (method === 'git.project.set') {
      const { id, project, alias } = z.object({ id: ID, project: label, alias: label.optional() }).strict().parse(raw);
      return this.store.mutate(s => {
        const repo = s.repositories.find(r => r.id === id);
        if (!repo) throw new Error('仓库记录不存在');
        delete repo.worktreeSessionId;
        const groups = (s.settings.gitProjectGroups ??= []);
        if (project && !groups.includes(project)) groups.push(groupName.parse(project));
        if (project) repo.project = project;
        else delete repo.project;
        if (alias) repo.alias = alias;
        else if (alias !== undefined) delete repo.alias;
        return true;
      });
    }
    if (method === 'git.changes') {
      const repo = this.repository(raw);
      return parseGitStatus((await this.run(repo.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).stdout);
    }
    if (method === 'git.worktree.repository') {
      const id = ID.parse(raw);
      const record = this.store.state.terminals.find(item => item.id === id);
      if (!record || record.archivedAt || record.target?.kind === 'ssh' || record.remoteEndpoint)
        throw new Error(t('app.worktree.unsafe'));
      const root = await this.root(record.workspace);
      if (this.removingWorktree || !this.store.state.terminals.some(item => item.id === id && item.workspace === root))
        throw new Error(t('app.worktree.busy'));
      return this.add(root, id);
    }
    if (method === 'git.add') return this.add(await this.root(text.parse(raw)));
    if (method === 'git.init') {
      const path = directory(text.parse(raw));
      return this.lock(path, async () => {
        const existing = await this.run(path, ['rev-parse', '--show-toplevel'], true);
        if (!existing.code) throw new Error('此目录已位于 Git 仓库中，请使用“打开仓库”');
        await this.run(path, ['init']);
        return this.add(await this.root(path));
      });
    }
    if (method === 'git.clone') {
      const p = z
        .object({
          url: text,
          parent: text,
          name: z
            .string()
            .trim()
            .min(1)
            .max(120)
            .refine((v) => !/[\\/:*?"<>|\x00-\x1f]/.test(v) && !['.', '..'].includes(v) && !/[. ]$/.test(v)),
        })
        .strict()
        .parse(raw);
      if (p.url.startsWith('-') || /^ext::/i.test(p.url)) throw new Error('不支持此远程地址');
      const parent = directory(p.parent),
        target = join(parent, p.name);
      if (existsSync(target)) throw new Error('克隆目标已经存在，请选择新的文件夹名称');
      return this.lock(target, async () => {
        await this.run(parent, ['clone', '--', p.url, target], false, true);
        return this.add(await this.root(target));
      });
    }
    if (method === 'git.remove') {
      const repo = this.repositoryRecord(raw);
      if (this.locks.has(repo.path)) throw new Error('仓库正在执行操作');
      this.store.mutate((s) => {
        s.repositories = s.repositories.filter((r) => r.id !== repo.id);
      });
      return true;
    }
    if (method === 'git.status') return this.status(this.repository(raw));
    if (method === 'git.commitFiles') {
      const { id, commit } = z.object({ id: ID, commit: commitHash }).strict().parse(raw);
      return this.commitFiles(this.repository(id), commit);
    }
    if (method === 'git.diff') {
      const p = z
        .object({
          id: ID,
          path: gitPath,
          staged: z.boolean().default(false),
          commit: commitHash.optional(),
        })
        .strict()
        .parse(raw);
      const repo = this.repository(p.id);
      if (p.commit) {
        const file = (await this.commitFiles(repo, p.commit)).find(item => item.path === p.path);
        if (!file) throw new Error('此提交中没有该文件的改动');
        const paths = file.originalPath ? [file.originalPath, file.path] : [file.path];
        const pathspecs = paths.flatMap(path => paths.some(other => other.startsWith(path + '/'))
          ? [`:(literal)${path}`]
          : [`:(literal)${path}`, `:(exclude,literal)${path}/`]);
        return (await this.run(repo.path, [...commitDiff, '--patch', p.commit, '--', ...pathspecs])).stdout;
      }
      const files = await this.changedPaths(repo, [p.path]);
      if (files.find((f) => f.path === p.path)?.index === '?') {
        const path = resolve(repo.path, p.path),
          actual = realpathSync(path),
          rel = relative(repo.path, actual);
        if (rel.startsWith('..') || isAbsolute(rel)) return '链接目标位于仓库外，不自动读取。';
        const stat = statSync(actual);
        if (!stat.isFile()) return '此项为目录或子模块。';
        if (stat.size > 1024 * 1024) return '文件超过 1 MB，请在编辑器中查看。';
        const data = readFileSync(actual);
        return data.includes(0) ? '二进制文件，无法预览文本差异。' : '未跟踪文件\n\n' + data.toString('utf8');
      }
      return (
        (
          await this.run(repo.path, [
            'diff',
            '--no-color',
            '--no-ext-diff',
            '--no-textconv',
            ...(p.staged ? ['--cached'] : []),
            '--',
            p.path,
          ])
        ).stdout || '没有可显示的文本差异（可能是二进制、文件属性或子模块变化）。'
      );
    }
    if (method !== 'git.action') throw new Error('未知 Git 操作');
    const p = z
      .object({
        id: ID,
        action: z.enum([
          'stage',
          'unstage',
          'discard',
          'deleteNew',
          'commit',
          'fetch',
          'pull',
          'push',
          'branch.create',
          'branch.switch',
          'branch.delete',
          'merge',
          'merge.continue',
          'rebase',
          'rebase.continue',
          'rebase.abort',
          'resolve.ours',
          'resolve.theirs',
          'merge.abort',
          'stash.save',
          'stash.apply',
          'stash.pop',
          'stash.drop',
          'remote.save',
          'remote.remove',
          'identity',
        ]),
        paths: z.array(gitPath).max(10000).optional(),
        expectedStatus: z.enum(['??', 'A ', 'AM']).optional(),
        terminalId: ID.optional(),
        message: z.string().trim().max(16000).optional(),
        name: text.optional(),
        expectedBranch: text.optional(),
        remoteBranch: z.boolean().optional(),
        remote: text.optional(),
        url: text.optional(),
        email: text.optional(),
        confirmed: z.boolean().default(false),
      })
      .strict()
      .parse(raw);
    const repo = this.repository(p.id);
    return this.lock(repo.path, async () => {
      const run = (args: string[], network = false) => this.run(repo.path, args, false, network);
      const requireValue = (value: string | undefined, label: string) => {
        if (!value) throw new Error(`请填写${label}`);
        return value;
      };
      const ref = async (name: string | undefined) => {
        const n = requireValue(name, '分支名称');
        if (n.startsWith('-')) throw new Error('分支名称无效');
        await run(['check-ref-format', '--branch', n]);
        return n;
      };
      const confirm = () => {
        if (!p.confirmed) throw new Error('请先确认此操作');
      };
      let result: { stdout: string; stderr: string; code: number };
      if (p.action === 'deleteNew') {
        confirm();
        if (p.paths?.length !== 1 || !p.expectedStatus) throw new Error('请选择一个新增文件并确认其状态');
        return this.deleteNewFile(repo, p.paths[0], p.expectedStatus, p.terminalId);
      }
      if (['stage', 'unstage', 'discard'].includes(p.action)) {
        if (!p.paths?.length) throw new Error('请选择文件');
        const files = await this.changedPaths(repo, p.paths);
        if (p.action === 'stage') {
          const paths = [
            ...new Set(
              p.paths.flatMap((path) => {
                const f = files.find((f) => f.path === path);
                return f?.originalPath ? [path, f.originalPath] : [path];
              }),
            ),
          ];
          result = await run(['add', '-A', '--', ...paths]);
        } else if (p.action === 'unstage') {
          const head = await this.run(repo.path, ['rev-parse', '--verify', 'HEAD'], true);
          const paths = [
            ...new Set(
              p.paths.flatMap((path) => {
                const f = files.find((f) => f.path === path);
                return f?.originalPath ? [path, f.originalPath] : [path];
              }),
            ),
          ];
          result = head.code
            ? await run(['rm', '--cached', '--', ...paths])
            : await run(['restore', '--staged', '--', ...paths]);
        } else {
          confirm();
          const workspace = await this.mutationWorkspace(repo, p.terminalId);
          for (const path of p.paths) {
            const file = files.find(item => item.path === path);
            if (!file || file.conflict || !['M', 'D'].includes(file.worktree))
              throw new Error('只能还原已跟踪、无冲突的未暂存修改或删除');
            workspaceMutationPath(workspace, resolve(repo.path, path), true);
          }
          result = await run(['restore', '--worktree', '--', ...p.paths]);
        }
      } else
        switch (p.action) {
          case 'commit': {
            const state = await this.status(repo);
            if (state.merging || state.rebasing)
              throw new Error('Complete the active merge or rebase from the Git page.');
            const staged = await this.run(repo.path, ['diff', '--cached', '--quiet'], true);
            if (staged.code === 0) throw new Error('没有已暂存的改动');
            result = await run(['commit', '-m', requireValue(p.message, '提交说明')]);
            break;
          }
          case 'fetch':
            result = await run(['fetch', '--all', '--prune'], true);
            break;
          case 'pull':
            result = await run(['pull', '--ff-only'], true);
            break;
          case 'push': {
            const state = await this.status(repo);
            const args = ['push'];
            let targets = state.remotes;
            if (!state.upstream) {
              const remote = p.remote || state.remotes[0]?.name;
              targets = state.remotes.filter((entry) => entry.name === remote);
              if (!remote || !targets.length) throw new Error('请先添加远程仓库');
              const branch = await ref(state.branch);
              args.push('--set-upstream', remote, branch);
            }
            const options = await this.pushCredentialOptions(repo.path, targets);
            result = await run([...options, ...args], true);
            break;
          }
          case 'branch.create':
            result = await run(['switch', '-c', await ref(p.name)]);
            break;
          case 'branch.switch':
            if ((await run(['ls-files', '--unmerged', '-z'])).stdout) throw new Error('请先解决当前工作区的合并冲突，再切换分支');
            result = await run(['switch', '--', await ref(p.name)]);
            break;
          case 'branch.delete':
            confirm();
            result = await run(['branch', '-d', '--', await ref(p.name)]);
            break;
          case 'merge':
          case 'rebase': {
            if (p.action === 'rebase') confirm();
            const state = await this.status(repo);
            if (state.merging || state.rebasing || state.files.some(file => file.conflict))
              throw new Error('Finish the current merge or rebase and resolve conflicts first.');
            if (!state.branches.some(branch => branch.current) || (p.expectedBranch && state.branch !== p.expectedBranch))
              throw new Error('Current branch changed or HEAD is detached. Refresh and try again.');
            const source = state.branches.find(branch => branch.name === p.name && branch.remote === !!p.remoteBranch);
            if (!source || source.current) throw new Error('Choose a valid branch other than the current branch.');
            const full = 'refs/' + (source.remote ? 'remotes/' : 'heads/') + source.name;
            result = await run(p.action === 'merge' ? ['merge', '--no-edit', '--', full] : ['rebase', full]);
            break;
          }
          case 'resolve.ours':
          case 'resolve.theirs': {
            confirm();
            if (p.paths?.length !== 1) throw new Error('Choose one conflicted file.');
            const path = p.paths[0];
            const file = (await this.changedPaths(repo, [path])).find(item => item.path === path);
            if (!file?.conflict) throw new Error('The file is no longer conflicted. Refresh and try again.');
            const ours = p.action === 'resolve.ours';
            const missing = (ours ? ['DD', 'DU', 'UA'] : ['DD', 'UD', 'AU']).includes(file.index + file.worktree);
            if (missing) result = await run(['rm', '--', path]);
            else {
              await run(['restore', ours ? '--ours' : '--theirs', '--worktree', '--', path]);
              result = await run(['add', '--', path]);
            }
            break;
          }
          case 'merge.continue':
          case 'rebase.continue':
            result = await this.run(repo.path, ['-c', 'core.editor=true', p.action.split('.')[0], '--continue']);
            break;
          case 'rebase.abort':
            confirm();
            result = await run(['rebase', '--abort']);
            break;
          case 'merge.abort':
            confirm();
            result = await run(['merge', '--abort']);
            break;
          case 'stash.save':
            result = await run(['stash', 'push', '-u', '-m', p.message || 'YiSpace 暂存工作区']);
            break;
          case 'stash.apply':
          case 'stash.pop':
          case 'stash.drop': {
            const name = requireValue(p.name, '暂存记录');
            if (!/^stash@\{\d+\}$/.test(name)) throw new Error('暂存记录无效');
            if (p.action === 'stash.drop') confirm();
            result = await run(['stash', p.action.split('.')[1], name]);
            break;
          }
          case 'remote.save': {
            const name = requireValue(p.name, '远程名称'),
              url = requireValue(p.url, '远程地址');
            if (!/^[\w.-]+$/.test(name) || name.startsWith('-') || url.startsWith('-') || /^ext::/i.test(url))
              throw new Error('远程名称或地址无效');
            const names = (await run(['remote'])).stdout.trim().split('\n');
            result = await run(['remote', names.includes(name) ? 'set-url' : 'add', name, url]);
            break;
          }
          case 'remote.remove':
            confirm();
            result = await run(['remote', 'remove', requireValue(p.name, '远程名称')]);
            break;
          case 'identity':
            await run(['config', '--local', 'user.name', requireValue(p.name, '提交者名称')]);
            result = await run(['config', '--local', 'user.email', requireValue(p.email, '提交者邮箱')]);
            break;
          default:
            throw new Error('未知操作');
        }
      return (result.stdout + result.stderr).trim() || '操作完成';
    });
  }
}
