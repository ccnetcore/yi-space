import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { activeAcpTask } from '../shared/acp-tasks';
import { t } from '../shared/i18n';
import { liveStatuses, type AppState } from '../shared/types';
import type { GitRepository, WorktreeDeletionPreview } from '../shared/workbench';
import type { GitManager } from './git-manager';
import { directory, runFile, type LocalTools } from './local-tools';
import type { Store } from './store';

const confirmation = z
  .object({
    id: z.string().min(1).max(150),
    token: z.string().uuid(),
    typedBranch: z.string().optional(),
  })
  .strict();
const unsafe = () => new Error(t('app.worktree.unsafe'));
const changed = () => new Error(t('app.worktree.changed'));
const same = (left: string, right: string) => relative(left, right) === '';
const ambiguous = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffd]/;

function inside(root: string, path: string) {
  const rest = relative(root, path);
  return !isAbsolute(rest) && rest !== '..' && !rest.startsWith('..' + sep);
}

function occupies(root: string, path?: string) {
  if (!path || !isAbsolute(path)) return false;
  if (inside(root, path)) return true;
  let parent = path;
  while (!existsSync(parent) && parent !== dirname(parent)) parent = dirname(parent);
  return existsSync(parent) && inside(root, resolve(realpathSync(parent), relative(parent, path)));
}

function binding(state: AppState, id: string) {
  const record = state.terminals.find((item) => item.id === id);
  const project = state.terminalProjects.find((item) => item.id === record?.projectId);
  if (!record || !project || record.archivedAt || record.target?.kind === 'ssh' || record.remoteEndpoint)
    throw unsafe();
  return {
    id,
    name: record.name,
    created: record.createdAt,
    project: project.id,
    main: project.workspace,
    path: record.workspace,
  };
}

export function isWorktreeCache(repo: GitRepository, id: string, path: string) {
  return repo.worktreeSessionId === id && repo.path === path && !repo.alias && !repo.project;
}

function assertExclusive(state: AppState, id: string, path: string, data: string) {
  const paths = [
    data,
    homedir(),
    process.cwd(),
    process.execPath,
    state.settings.workspaceRoot,
    state.settings.logsDirectory,
    ...state.terminalProjects.map((project) => project.workspace),
    ...state.terminals.filter((record) => record.id !== id).map((record) => record.workspace),
    ...state.repositories.filter((repo) => !isWorktreeCache(repo, id, path)).map((repo) => repo.path),
    ...state.agents.filter((agent) => !agent.deleted).map((agent) => agent.workspace),
    ...state.schedules.map((job) => job.workspace),
    ...state.conversations.flatMap((chat) => [chat.workspace, ...(chat.additionalWorkspaces ?? [])]),
    ...state.runs
      .filter((run) => liveStatuses.includes(run.status))
      .flatMap((run) => [run.workspace, ...(run.additionalWorkspaces ?? [])]),
  ];
  if (paths.some((other) => occupies(path, other))) throw new Error(t('app.worktree.shared'));
  if (
    state.acpTasks.some(
      (task) =>
        (task.targetId === id || task.creatorId === id) &&
        (activeAcpTask(task) ||
          (task.creatorId === id && task.delivery && task.delivery.state !== 'delivered')),
    )
  )
    throw new Error(t('app.worktree.busy'));
}

function identity(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink()) throw unsafe();
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

async function checkNested(path: string, root = path): Promise<void> {
  const entries = await readdir(path, { withFileTypes: true });
  if (['HEAD', 'objects', 'refs'].every((name) => entries.some((entry) => entry.name === name)))
    throw unsafe();
  for (const entry of entries) {
    if (
      (entry.name.toLowerCase() === '.git' && path !== root) ||
      (entry.isSymbolicLink() && process.platform === 'win32')
    )
      throw unsafe();
    if (entry.isDirectory()) await checkNested(join(path, entry.name), root);
  }
}

function inventory(output: string) {
  return output
    .split('\0\0')
    .filter(Boolean)
    .map((group) => {
      const [first, ...fields] = group.split('\0');
      if (!first.startsWith('worktree ') || !isAbsolute(first.slice(9)) || ambiguous.test(first))
        throw unsafe();
      const value = (key: string) =>
        fields.find((field) => field.startsWith(key + ' '))?.slice(key.length + 1);
      return {
        path: resolve(first.slice(9)),
        head: value('HEAD'),
        ref: value('branch'),
        blocked: fields.some((field) => /^(bare|detached|locked|prunable)( |$)/.test(field)),
      };
    });
}

async function localGit(tools: LocalTools) {
  const { git } = await tools.inspect();
  if (!git) throw unsafe();
  const env = Object.fromEntries(Object.entries(tools.env()).filter(([key]) => !/^GIT_/i.test(key)));
  return (cwd: string, args: string[], allowFailure = false) =>
    runFile(
      git,
      [
        '--no-pager',
        '--no-replace-objects',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        ...args,
      ],
      {
        cwd,
        allowFailure,
        timeout: args[0] === 'worktree' && args[1] === 'remove' ? 0 : 30000,
        env: {
          ...env,
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: '',
          GIT_NO_LAZY_FETCH: '1',
        },
      },
    );
}
type Git = Awaited<ReturnType<typeof localGit>>;
const list = async (git: Git, main: string) =>
  inventory((await git(main, ['worktree', 'list', '--porcelain', '-z'])).stdout);

async function inspect(git: Git, owner: ReturnType<typeof binding>) {
  const path = directory(owner.path),
    main = directory(owner.main);
  if (
    !same(path, owner.path) ||
    !same(main, owner.main) ||
    inside(path, main) ||
    inside(main, path) ||
    ambiguous.test(path + main) ||
    !lstatSync(join(path, '.git'), { throwIfNoEntry: false })?.isFile()
  )
    throw unsafe();
  const common = join(main, '.git');
  if (!lstatSync(common, { throwIfNoEntry: false })?.isDirectory() || !same(directory(common), common))
    throw unsafe();
  const [info, checkouts] = await Promise.all([
    git(path, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']),
    list(git, main),
  ]);
  const parts = info.stdout.trimEnd().split(/\r?\n/);
  if (parts.length !== 3 || parts.some((part) => !isAbsolute(part) || ambiguous.test(part))) throw unsafe();
  const [root, admin, shared] = parts.map((part) => directory(part));
  const primary = checkouts[0];
  const matches = checkouts.filter((item) => same(item.path, path));
  const target = matches[0];
  if (
    !same(path, root) ||
    !same(shared, common) ||
    !same(dirname(admin), join(common, 'worktrees')) ||
    !primary?.head ||
    !primary.ref?.startsWith('refs/heads/') ||
    !same(primary.path, main) ||
    matches.length !== 1 ||
    !target.head ||
    !target.ref?.startsWith('refs/heads/') ||
    target.blocked ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(target.head) ||
    ambiguous.test(target.ref) ||
    checkouts.some((item) => item !== target && (inside(path, item.path) || item.ref === target.ref))
  )
    throw unsafe();
  const branch = target.ref.slice('refs/heads/'.length);
  await checkNested(path);
  const [refs, status, index, merged] = await Promise.all([
    git(main, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', target.ref]),
    git(path, [
      'status',
      '--porcelain=v1',
      '--no-renames',
      '-z',
      '--untracked-files=all',
      '--ignored=traditional',
      '--ignore-submodules=none',
    ]),
    git(path, ['ls-files', '-v', '--stage', '-z']),
    git(main, ['merge-base', '--is-ancestor', target.head, primary.head], true),
  ]);
  if (
    refs.stdout.trimEnd() !== `${target.ref}\0${target.head}\0` ||
    merged.code > 1 ||
    index.stdout.split('\0').some((entry) => entry && !entry.startsWith('H ')) ||
    [
      'index.lock',
      'HEAD.lock',
      'locked',
      'MERGE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'BISECT_START',
      'rebase-merge',
      'rebase-apply',
      'sequencer',
    ].some((file) => existsSync(join(admin, file)))
  )
    throw unsafe();
  const digest = createHash('sha256').update(index.stdout).update(status.stdout);
  for (const field of status.stdout.split('\0')) {
    if (!field) continue;
    const file = resolve(path, field.slice(3));
    if (ambiguous.test(field) || !inside(path, file)) throw unsafe();
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (stat) digest.update(`${stat.ino}:${stat.ctimeNs}:${stat.mtimeNs}:${stat.size};`);
  }
  const plan = {
    ...owner,
    path,
    main,
    admin,
    branch,
    ref: target.ref,
    head: target.head,
    base: primary.head,
    primary: primary.ref,
    dirty: !!status.stdout,
    unmerged: merged.code === 1,
    digest: digest.digest('hex'),
    identities: [path, main, common, admin, join(path, '.git')].map(identity),
  };
  verifyPointers(plan);
  return plan;
}

type Plan = Awaited<ReturnType<typeof inspect>>;

function verifyPointers(plan: Plan) {
  const { path, main, admin, ref, primary } = plan;
  const dotGit = join(path, '.git');
  const pointer = readFileSync(dotGit, 'utf8').trimEnd();
  const backlink = readFileSync(join(admin, 'gitdir'), 'utf8').trimEnd();
  if (
    !pointer.startsWith('gitdir: ') ||
    !isAbsolute(pointer.slice(8)) ||
    !same(pointer.slice(8), admin) ||
    !isAbsolute(backlink) ||
    !same(backlink, dotGit) ||
    readFileSync(join(admin, 'HEAD'), 'utf8').trimEnd() !== 'ref: ' + ref ||
    readFileSync(join(main, '.git', 'HEAD'), 'utf8').trimEnd() !== 'ref: ' + primary
  )
    throw unsafe();
}

async function remove(git: Git, plan: Plan) {
  const { main, path, ref, head } = plan;
  verifyPointers(plan);
  if (
    ![path, main, join(main, '.git'), plan.admin, join(path, '.git')].every(
      (file, index) => identity(file) === plan.identities[index],
    )
  )
    throw changed();
  try {
    await git(main, ['worktree', 'remove', ...(plan.dirty ? ['--force'] : []), '--', path]);
    if (existsSync(path)) throw changed();
  } catch (error) {
    throw new Error(t('app.worktree.removeFailed', { message: (error as Error).message }));
  }
  try {
    const remaining = await list(git, main);
    if (
      identity(main) !== plan.identities[1] ||
      identity(join(main, '.git')) !== plan.identities[2] ||
      remaining[0]?.head !== plan.base ||
      remaining[0].ref !== plan.primary ||
      remaining.some((item) => same(item.path, path) || item.ref === ref)
    )
      throw changed();
    await git(main, ['update-ref', '--no-deref', '-d', ref, head]);
  } catch (error) {
    throw new Error(t('app.worktree.branchFailed', { message: (error as Error).message }));
  }
}

export class WorktreeDeletion {
  private pending?: { token: string; expires: number; plan: Plan };
  constructor(
    private store: Store,
    private tools: LocalTools,
    private manager: GitManager,
    private assertIdle: (id: string) => void,
  ) {}

  private owner(id: string, state = this.store.state) {
    const owner = binding(state, id);
    assertExclusive(state, id, owner.path, this.store.root);
    return owner;
  }

  async preview(id: string): Promise<WorktreeDeletionPreview> {
    this.assertIdle(id);
    const plan = await inspect(await localGit(this.tools), this.owner(id));
    const token = randomUUID();
    this.pending = { token, plan, expires: Date.now() + 5 * 60_000 };
    const { name, path, branch, dirty, unmerged } = plan;
    return { token, name, path, branch, dirty, unmerged };
  }

  async execute(raw: unknown, stop: () => Promise<void>, forget: () => Promise<unknown>) {
    const { id, token, typedBranch } = confirmation.parse(raw);
    const pending = this.pending;
    if (!pending || pending.token !== token || pending.plan.id !== id || pending.expires < Date.now())
      throw changed();
    this.pending = undefined;
    const { plan } = pending;
    if ((plan.dirty || plan.unmerged) && typedBranch !== plan.branch) throw changed();
    return this.manager.withWorktreeRemoval(async () => {
      const git = await localGit(this.tools);
      const owner = this.owner(id);
      const validate = async () => {
        this.assertIdle(id);
        if (!isDeepStrictEqual(await inspect(git, owner), plan)) throw changed();
        this.assertIdle(id);
        guard(this.store.state);
      };
      const guard = (state: AppState) => {
        if (!isDeepStrictEqual(this.owner(id, state), owner)) throw changed();
      };
      await validate();
      await stop();
      await validate();
      this.store.on('before-mutate', guard);
      try {
        await remove(git, plan);
      } finally {
        this.store.off('before-mutate', guard);
      }
      try {
        return await forget();
      } catch (error) {
        throw new Error(t('app.worktree.sessionFailed', { message: (error as Error).message }));
      }
    });
  }
}
