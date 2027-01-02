import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  GitBranch,
  Plus,
  FolderOpen,
  FolderPlus,
  RefreshCw,
  Download,
  Upload,
  Check,
  Minus,
  Undo2,
  Trash2,
  Archive,
  ArrowDownToLine,
  ChevronDown,
} from 'lucide-react';
import type { Snapshot } from '../shared/types';
import { repositoryLabel, type GitRepository, type GitStatus, type GitFile, type ToolEnvironment } from '../shared/workbench';
import { Empty, IconButton, Modal, type Act } from './ui';
import { EnvironmentGuide } from './tool-environment';
import { PatchView } from './workspace-diff';
import { GitCommitRow } from './git-commit-row';
import { GitDeleteButton } from './git-delete-button';
import type { WorkspaceFiles } from './terminal-page';
import { GitFileLabel, gitFileTitle } from './git-file-label';
import { CopyButton } from './copy-button';
import { Splitter, useWorkbenchPanels } from './chat-widgets';
import { GitProjectDialog, groupRepositories, type ProjectAction } from './git-projects';

type Dialog = {
  title: string;
  action: string;
  description?: string;
  fields?: { key: string; label: string; value?: string; multiline?: boolean }[];
  values?: Record<string, unknown>;
  destructive?: boolean;
};
type Tab = 'changes' | 'history' | 'branches' | 'remotes' | 'stash';
export function GitPage({ state, act, active, target, workspaceFiles }: {
  state: Snapshot; act: Act; active: boolean; target?: { id: string; branch?: string; request?: number };
  workspaceFiles: RefObject<WorkspaceFiles | null>;
}) {
  const [selected, setSelected] = useState('');
  useEffect(() => {
    if (target) {
      setSelected(target.id);
      setTab(target.branch ? 'branches' : 'changes');
    }
  }, [target]);
  const [environment, setEnvironment] = useState<ToolEnvironment>();
  const [status, setStatus] = useState<GitStatus>();
  const [tab, setTab] = useState<Tab>('changes');
  const [error, setError] = useState('');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState('');
  const [diff, setDiff] = useState('');
  const [diffTitle, setDiffTitle] = useState('');
  const [message, setMessage] = useState('');
  const [adding, setAdding] = useState(false);
  const [dialog, setDialog] = useState<Dialog>();
  const [branchMenu, setBranchMenu] = useState<{ name: string; remote: boolean; x: number; y: number }>();
  const openedBranchTarget = useRef('');
  const currentSelection = useRef(selected);
  const generation = useRef(0);
  const diffGeneration = useRef(0);
  const loading = useRef(false);
  const repo = state.repositories.find((r) => r.id === selected);
  const { workbench, list, files: changes } = useWorkbenchPanels(
    state.settings, act, 'git', !!repo && !!status && (tab === 'changes' || tab === 'history'),
  );
  const [projectAction, setProjectAction] = useState<ProjectAction>();
  const groups = groupRepositories(state.repositories, state.settings.gitProjectGroups);
  const projects = [...groups.keys()].sort();
  const project = selected.startsWith('project:') ? selected.slice(8) : undefined;
  const members = project === undefined ? [] : groups.get(project) ?? [];
  const inspect = () =>
    void window.yispace
      .call<ToolEnvironment>('tools.inspect', true)
      .then(setEnvironment)
      .catch((e) => setError(e.message));
  useEffect(() => {
    if (active) inspect();
  }, [active]);
  useEffect(() => {
    if (!target?.branch || !status || !repo || repo.id !== target.id || openedBranchTarget.current === target.id + ':' + target.branch + ':' + target.request) return;
    const branch = status.branches.find(item => item.name === target.branch);
    if (!branch) return;
    openedBranchTarget.current = target.id + ':' + target.branch + ':' + target.request;
    setTab('branches');
    setBranchMenu({ name: branch.name, remote: branch.remote, x: Math.max(12, window.innerWidth / 2 - 120), y: 90 });
  }, [target, status, repo]);
  useEffect(() => {
    if (!branchMenu) return;
    const close = () => setBranchMenu(undefined);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [branchMenu]);
  const refresh = async (force = false): Promise<GitStatus | undefined> => {
    if (!repo || repo.id !== currentSelection.current || (loading.current && !force)) return undefined;
    loading.current = true;
    const n = ++generation.current;
    try {
      const s = await window.yispace.call<GitStatus>('git.status', repo.id);
      if (n === generation.current) {
        setStatus(s);
      }
      return s;
    } catch (e) {
      if (n === generation.current) setError(String(e));
      return undefined;
    } finally {
      if (n === generation.current) loading.current = false;
    }
  };
  useLayoutEffect(() => {
    currentSelection.current = selected;
    generation.current++;
    diffGeneration.current++;
    setStatus(undefined);
    setDialog(undefined);
    setDiff('');
    setDiffTitle('');
    setOutput('');
    setError('');
    setMessage('');
    loading.current = false;
    if (active && repo) void refresh();
  }, [selected]);
  useEffect(() => {
    if (!active || !repo) return;
    void refresh();
    const timer = setInterval(() => {
      if (!busy) void refresh();
    }, 5000);
    return () => clearInterval(timer);
  }, [active, selected, busy]);
  const execute = async (action: string, values: Record<string, unknown> = {}) => {
    if (!repo || busy) return false;
    setBusy(action);
    setError('');
    try {
      const result = await window.yispace.call<string>('git.action', { id: repo.id, action, ...values });
      setOutput(result);
      if (action === 'commit') setMessage('');
      setDiff('');
      setDiffTitle('');
      await refresh(action === 'deleteNew');
      return true;
    } catch (e) {
      const next = await refresh(action === 'deleteNew').catch(() => undefined);
      if ((action === 'merge' || action === 'rebase') && next && (next.merging || next.rebasing || next.files.some((f) => f.conflict))) {
        setDialog(undefined);
        setTab('changes');
      }
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy('');
    }
  };
  const showDiff = async (file: Pick<GitFile, 'path'>, staged = false, commit?: string) => {
    if (!repo) return;
    const n = ++diffGeneration.current;
    setDiff('正在读取差异…');
    setDiffTitle(`${commit ? '提交 ' + commit.slice(0, 8) : staged ? '已暂存' : '工作区'} · ${file.path}`);
    try {
      const value = await window.yispace.call<string>('git.diff', {
        id: repo.id,
        path: file.path,
        staged,
        commit,
      });
      if (n === diffGeneration.current) setDiff(value);
    } catch (e) {
      if (n === diffGeneration.current) setDiff(String(e));
    }
  };
  const staged = status?.files.filter((f) => f.index !== ' ' && f.index !== '?') ?? [];
  const unstaged = status?.files.filter((f) => f.worktree !== ' ' || f.index === '?') ?? [];
  const confirm = (
    title: string,
    action: string,
    description: string,
    values: Record<string, unknown> = {},
  ) => setDialog({ title, action, description, values: { ...values, confirmed: true }, destructive: true });
  const files = (items: GitFile[], cached: boolean) => (
    <div className="git-files">
      <header>
        <strong>
          {cached ? '已暂存' : '工作区改动'} <span>{items.length}</span>
        </strong>
        <button
          disabled={!!busy || !items.length}
          onClick={() => void execute(cached ? 'unstage' : 'stage', { paths: items.map((f) => f.path) })}
        >
          {cached ? '全部撤销暂存' : '全部暂存'}
        </button>
      </header>
      {items.map((f) => (
        <div className="git-file" key={f.path}>
          <button
            className="git-file-name"
            onClick={() => void showDiff(f, cached)}
            title={gitFileTitle(f)}
          >
            <GitFileLabel file={f} status={f.conflict ? '!' : f.index === '?' ? 'U' : cached ? f.index : f.worktree} />
          </button>
          <IconButton
            title={cached ? `撤销暂存 ${f.path}` : `暂存 ${f.path}`}
            disabled={!!busy}
            onClick={() => void execute(cached ? 'unstage' : 'stage', { paths: [f.path] })}
          >
            {cached ? <Minus size={14} /> : <Plus size={14} />}
          </IconButton>
          {!cached && !f.conflict && ['M', 'D'].includes(f.worktree) && (
            <IconButton
              title={`丢弃工作区改动 ${f.path}`}
              disabled={!!busy}
              onClick={() =>
                confirm(
                  '丢弃工作区改动？',
                  'discard',
                  `将恢复 ${f.path} 的未暂存内容。此操作不可撤销，已暂存内容会保留。`,
                  { paths: [f.path] },
                )
              }
            >
              <Undo2 size={14} />
            </IconButton>
          )}
          {repo && <GitDeleteButton key={repo.id + f.index + f.worktree} file={f} busy={!!busy} onDelete={async expectedStatus => {
            const path = `${repo.path}/${f.path}`;
            if (workspaceFiles.current?.fileModified(path)) {
              setError('此文件有未保存的编辑，请先保存或放弃编辑。');
              return;
            }
            if (await execute('deleteNew', { paths: [f.path], expectedStatus, confirmed: true }))
              workspaceFiles.current?.deleted(path);
          }} />}
        </div>
      ))}
      {!items.length && <p className="muted">{cached ? '暂存文件后即可提交' : '没有工作区改动'}</p>}
    </div>
  );
  return (
    <div ref={workbench} className="workbench git-page" hidden={!active}>
      <aside className="workbench-list" style={{ width: list.width }}>
        <header>
          <h2>Git</h2>
          <IconButton title="新建分组" disabled={!!busy} onClick={() => setProjectAction({ kind: 'create' })}>
            <FolderPlus size={18} />
          </IconButton>
          <IconButton title="添加仓库" onClick={() => setAdding(true)}>
            <Plus size={19} />
          </IconButton>
        </header>
        <div className="workbench-items">
          {projects.map(name => <div key={name}>
            {(name || projects.length > 1 || project === '') && <button
              className={`workbench-item git-project-heading ${project === name ? 'selected' : ''}`} disabled={!!busy}
              onClick={() => setSelected('project:' + name)}>
              <FolderOpen size={17} /><span><strong title={name}>{name || '未分组'}</strong></span>
              <small>{groups.get(name)?.length}</small>
            </button>}
            {groups.get(name)?.map((r) => (
            <button
              key={r.id}
              disabled={!!busy}
              className={`workbench-item ${r.id === selected ? 'selected' : ''}`}
              onClick={() => setSelected(r.id)}
            >
              <GitBranch size={20} />
              <span>
                <strong title={repositoryLabel(r)}>{repositoryLabel(r)}</strong>
                <small title={r.path}>{r.path}</small>
              </span>
            </button>
          ))}
          </div>)}
        </div>
        <footer>
          <small>本机 Git 环境</small>
          <button onClick={inspect}>检测环境</button>
        </footer>
      </aside>
      <Splitter {...list.splitter} label="调整仓库列表宽度" />
      <section className="workbench-main">
        <header className="workbench-header">
          <div>
            <strong>{project !== undefined ? project || '未分组' : repo ? repositoryLabel(repo) : 'Git 仓库管理'}</strong>
            <small title={repo?.path}>{project !== undefined ? `${members.length} 个仓库` : repo?.path || '查看改动、提交代码和管理分支'}</small>
          </div>
          {project && (
            <>
              <button onClick={() => setProjectAction({ kind: 'rename', project })}>重命名分组</button>
              <button onClick={() => setProjectAction({ kind: 'delete', project })}>删除分组</button>
            </>
          )}
          {repo && (
            <>
              <button disabled={!!busy} onClick={() => setProjectAction({ kind: 'set', repo })}>别名与分组</button>
              <IconButton title="刷新仓库" disabled={!!busy} onClick={() => void refresh()}>
                <RefreshCw size={17} />
              </IconButton>
              <button disabled={!!busy} onClick={() => void execute('fetch')}>
                <Download size={15} />
                获取
              </button>
              <button disabled={!!busy} onClick={() => void execute('pull')}>
                <ArrowDownToLine size={15} />
                拉取
              </button>
              <button
                disabled={!!busy || !status}
                onClick={() =>
                  setDialog({
                    title: '推送到远程',
                    action: 'push',
                    description: status?.upstream
                      ? `将本地提交推送到 ${status.upstream}。`
                      : '将本地分支推送到所选远程并建立跟踪关系。',
                    fields: status?.upstream
                      ? []
                      : [{ key: 'remote', label: '远程名称', value: status?.remotes[0]?.name ?? 'origin' }],
                  })
                }
              >
                <Upload size={15} />
                推送
              </button>
              <IconButton
                title="从列表移除仓库"
                disabled={!!busy}
                onClick={() =>
                  setDialog({
                    title: '移除仓库记录？',
                    action: 'remove',
                    description: '只从 YiSpace 列表移除，仓库与工作文件保留。',
                    destructive: true,
                  })
                }
              >
                <Trash2 size={17} />
              </IconButton>
            </>
          )}
        </header>
        {error && (
          <div className="workbench-error" role="alert">
            <pre>{error}</pre>
            <button onClick={() => setError('')}>关闭</button>
          </div>
        )}
        {(!environment || !environment.git) && (
          <EnvironmentGuide environment={environment} kind="git" refresh={inspect} act={act} />
        )}
        {busy && (
          <div className="operation-progress">
            <RefreshCw size={15} className="spin" />
            正在执行 Git 操作…
          </div>
        )}
        {project !== undefined ? (
          <div className="git-manage">
            {!members.length && <p className="muted">选择仓库，点击「别名与分组」将其移入此分组。</p>}
            {active && members.map(r =>
              <ProjectChanges key={r.id} repository={r} open={() => { setTab('changes'); setSelected(r.id); }} />
            )}
          </div>
        ) : repo && status ? (
          <>
            <div className="git-summary">
              <button type="button" className="git-current-branch" onClick={() => setTab('branches')}>
                <GitBranch size={14} />
                <span>{status.branch}</span>
                <ChevronDown size={13} />
              </button>
              <span>
                {status.upstream || '未设置上游'} · ↑{status.ahead} ↓{status.behind}
              </span>
              <button
                disabled={!!busy}
                onClick={() =>
                  setDialog({
                    title: '本仓库提交身份',
                    action: 'identity',
                    fields: [
                      { key: 'name', label: '名称', value: status.user.name },
                      { key: 'email', label: '邮箱', value: status.user.email },
                    ],
                  })
                }
              >
                {status.user.name || '配置提交身份'}
              </button>
            </div>
            {(status.merging || status.rebasing || status.files.some((f) => f.conflict)) && (
              <div className="git-conflict-panel">
                <div className="git-conflict-head">
                  <span>
                    {status.files.some((f) => f.conflict)
                      ? '存在合并冲突。请选择保留版本或在编辑器中解决冲突，再完成操作。'
                      : status.merging
                        ? '所有冲突已解决，可完成合并。'
                        : '所有冲突已解决，可继续变基。'}
                  </span>
                  <div className="git-conflict-head-actions">
                    {status.merging && !status.files.some((f) => f.conflict) && (
                      <button className="primary" disabled={!!busy} onClick={() => void execute('merge.continue')}>
                        完成合并
                      </button>
                    )}
                    {status.merging && (
                      <button
                        disabled={!!busy}
                        onClick={() => confirm('中止合并？', 'merge.abort', '恢复到此次合并前的状态。')}
                      >
                        中止合并
                      </button>
                    )}
                    {status.rebasing && !status.files.some((f) => f.conflict) && (
                      <button className="primary" disabled={!!busy} onClick={() => void execute('rebase.continue')}>
                        继续变基
                      </button>
                    )}
                    {status.rebasing && (
                      <button
                        disabled={!!busy}
                        onClick={() => confirm('中止变基？', 'rebase.abort', '恢复变基前的分支状态。')}
                      >
                        中止变基
                      </button>
                    )}
                  </div>
                </div>
                {status.files.some((f) => f.conflict) && (
                  <div className="git-conflict-files">
                    {status.files
                      .filter((f) => f.conflict)
                      .map((file) => (
                        <div className="git-conflict-file" key={file.path}>
                          <span title={file.path}><GitFileLabel file={file} /></span>
                          <button
                            disabled={!!busy}
                            onClick={() =>
                              confirm(
                                status.rebasing ? '保留变基目标版本？' : '保留当前分支版本？',
                                'resolve.ours',
                                '将文件标记为已解决并暂存。',
                                { paths: [file.path] },
                              )
                            }
                          >
                            {status.rebasing ? '保留变基目标' : '保留当前分支'}
                          </button>
                          <button
                            disabled={!!busy}
                            onClick={() =>
                              confirm(
                                status.rebasing ? '保留重放提交版本？' : '保留合并分支版本？',
                                'resolve.theirs',
                                '将文件标记为已解决并暂存。',
                                { paths: [file.path] },
                              )
                            }
                          >
                            {status.rebasing ? '保留重放提交' : '保留合并分支'}
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}
            <div className="workbench-tabs">
              {(
                [
                  ['changes', '改动'],
                  ['history', '提交记录'],
                  ['branches', '分支'],
                  ['remotes', '远程'],
                  ['stash', '暂存工作区'],
                ] as const
              ).map(([value, label]) => (
                <button key={value} className={tab === value ? 'active' : ''} onClick={() => setTab(value)}>
                  {label}
                </button>
              ))}
            </div>
            {tab === 'changes' ? (
              <div className="git-changes-layout">
                <div className="git-change-list" style={{ width: changes.width }}>
                  {files(unstaged, false)}
                  {files(staged, true)}
                  <form
                    className="git-commit-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void execute('commit', { message });
                    }}
                  >
                    <textarea
                      aria-label="提交说明"
                      placeholder="填写提交说明…"
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      rows={3}
                    />
                    <button
                      className="primary"
                      disabled={
                        !!busy || !staged.length || !message.trim() || status.merging || status.rebasing || status.files.some((f) => f.conflict)
                      }
                    >
                      <Check size={15} />
                      提交已暂存改动
                    </button>
                  </form>
                </div>
                <Splitter {...changes.splitter} label="调整 Git 文件列表宽度" />
                <Diff title={diffTitle} text={diff} />
              </div>
            ) : tab === 'history' ? (
              <div className="git-changes-layout">
                <div className="git-history" style={{ width: changes.width }}>
                  {status.commits.map((c) => (
                    <GitCommitRow key={c.hash} repo={repo.id} commit={c} open={file => void showDiff(file, false, c.hash)} />
                  ))}
                  {!status.commits.length && <p>尚无提交记录。</p>}
                  <small>显示最近 80 条提交</small>
                </div>
                <Splitter {...changes.splitter} label="调整 Git 历史列表宽度" />
                <Diff title={diffTitle} text={diff} />
              </div>
            ) : (
              <div className="git-manage">
                {tab === 'branches' && (
                  <>
                    <button
                      disabled={!!busy}
                      onClick={() =>
                        setDialog({
                          title: '创建并切换分支',
                          action: 'branch.create',
                          fields: [{ key: 'name', label: '新分支名称' }],
                        })
                      }
                    >
                      <Plus size={16} />
                      创建分支
                    </button>
                    <h3>{'\u672c\u5730\u5206\u652f'}</h3>
                    {status.branches.filter(b => !b.remote).map((b) => (
                      <div className="git-manage-row" key={b.name} onContextMenu={(event) => { if (!b.current) { event.preventDefault(); setBranchMenu({ name: b.name, remote: false, x: event.clientX, y: event.clientY }); } }}>
                        <GitBranch size={18} />
                        <span>
                          <strong>
                            {b.name}
                            {b.current ? ' · 当前' : ''}
                          </strong>
                          <small>{b.remote ? '远程分支' : b.upstream || '本地分支'}</small>
                        </span>
                        {!b.current && !b.remote && (
                          <>
                            <button
                              disabled={!!busy}
                              onClick={() => void execute('branch.switch', { name: b.name })}
                            >
                              切换
                            </button>
                            <button
                              disabled={!!busy}
                              onClick={() => void execute('merge', { name: b.name, expectedBranch: status.branch })}
                            >
                              合并
                            </button>
                            <button disabled={!!busy} onClick={() => setDialog({ title: '\u53d8\u57fa\u5230\u6240\u9009\u5206\u652f\uff1f', action: 'rebase', description: '\u5c06\u5f53\u524d\u5206\u652f\u53d8\u57fa\u5230 ' + b.name + '\uff0c\u63d0\u4ea4\u5386\u53f2\u4f1a\u88ab\u6539\u5199\u3002', values: { name: b.name, expectedBranch: status.branch }, destructive: true })}>{'\u53d8\u57fa'}</button>
                            <IconButton
                              title={`删除分支 ${b.name}`}
                              disabled={!!busy}
                              onClick={() =>
                                confirm(
                                  '删除本地分支？',
                                  'branch.delete',
                                  `删除 ${b.name}。未合并的分支会由 Git 拒绝删除。`,
                                  { name: b.name },
                                )
                              }
                            >
                              <Trash2 size={16} />
                            </IconButton>
                          </>
                        )}
                        {b.remote && (
                          <button
                            disabled={!!busy}
                            onClick={() =>
                              setDialog({
                                title: '跟踪远程分支',
                                action: 'branch.switch',
                                description:
                                  'Git 将按分支名称创建本地跟踪分支；若多个远程有同名分支，请在终端指定。',
                                values: { name: b.name.slice(b.name.indexOf('/') + 1) },
                              })
                            }
                          >
                            检出
                          </button>
                        )}
                      </div>
                    ))}
                    <h3>{'\u8fdc\u7a0b\u5206\u652f'}</h3>
                    {status.branches.filter(b => b.remote).map(b => <div className="git-manage-row" key={b.name} onContextMenu={(event) => { event.preventDefault(); setBranchMenu({ name: b.name, remote: true, x: event.clientX, y: event.clientY }); }}>
                      <GitBranch size={18} /><span><strong>{b.name}</strong><small>{'\u8fdc\u7a0b\u5206\u652f'}</small></span>
                      <button disabled={!!busy} onClick={() => setDialog({ title: '\u8ddf\u8e2a\u8fdc\u7a0b\u5206\u652f', action: 'branch.switch', description: '\u521b\u5efa\u5e76\u5207\u6362\u5230\u8fdc\u7a0b\u5206\u652f\u7684\u672c\u5730\u8ddf\u8e2a\u5206\u652f\u3002', values: { name: b.name.slice(b.name.indexOf('/') + 1) } })}>{'\u68c0\u51fa'}</button>
                      <button disabled={!!busy} onClick={() => void execute('merge', { name: b.name, remoteBranch: true, expectedBranch: status.branch })}>{'\u5408\u5e76'}</button>
                      <button disabled={!!busy} onClick={() => setDialog({ title: '\u53d8\u57fa\u5230\u8fdc\u7a0b\u5206\u652f\uff1f', action: 'rebase', description: '\u5c06\u5f53\u524d\u5206\u652f\u53d8\u57fa\u5230 ' + b.name + '\uff0c\u63d0\u4ea4\u5386\u53f2\u4f1a\u88ab\u6539\u5199\u3002', values: { name: b.name, remoteBranch: true, expectedBranch: status.branch }, destructive: true })}>{'\u53d8\u57fa'}</button>
                    </div>)}
                  </>
                )}
                {tab === 'remotes' && (
                  <>
                    <button
                      disabled={!!busy}
                      onClick={() =>
                        setDialog({
                          title: '添加远程',
                          action: 'remote.save',
                          fields: [
                            { key: 'name', label: '远程名称', value: 'origin' },
                            { key: 'url', label: '仓库地址' },
                          ],
                        })
                      }
                    >
                      <Plus size={16} />
                      添加远程
                    </button>
                    {status.remotes.map((r) => (
                      <div className="git-manage-row" key={r.name}>
                        <FolderOpen size={18} />
                        <span>
                          <strong>{r.name}</strong>
                          <small>{r.url}</small>
                        </span>
                        <button
                          disabled={!!busy}
                          onClick={() =>
                            setDialog({
                              title: '编辑远程地址',
                              action: 'remote.save',
                              values: { name: r.name },
                              fields: [{ key: 'url', label: '仓库地址', value: r.url }],
                            })
                          }
                        >
                          编辑
                        </button>
                        <IconButton
                          title={`移除远程 ${r.name}`}
                          disabled={!!busy}
                          onClick={() =>
                            confirm(
                              '移除远程配置？',
                              'remote.remove',
                              `移除 ${r.name} 的本地配置及跟踪引用，远程服务器上的仓库保留。`,
                              { name: r.name },
                            )
                          }
                        >
                          <Trash2 size={16} />
                        </IconButton>
                      </div>
                    ))}
                    <p className="muted">
                      使用本机 Git 凭据管理器或 SSH 配置。认证失败时，请先在终端完成登录。拉取使用
                      fast-forward only，不会自动合并分叉历史。
                    </p>
                  </>
                )}
                {tab === 'stash' && (
                  <>
                    <button
                      disabled={!!busy}
                      onClick={() =>
                        setDialog({
                          title: '暂存工作区',
                          action: 'stash.save',
                          description: '保存已跟踪与未跟踪的改动，并清理当前工作区（忽略文件除外）。',
                          fields: [{ key: 'message', label: '记录说明', value: 'YiSpace 暂存工作区' }],
                        })
                      }
                    >
                      <Archive size={16} />
                      保存当前改动
                    </button>
                    {status.stashes.map((s) => (
                      <div className="git-manage-row" key={s.ref}>
                        <Archive size={18} />
                        <span>
                          <strong>{s.ref}</strong>
                          <small>{s.message}</small>
                        </span>
                        <button
                          disabled={!!busy}
                          onClick={() => void execute('stash.apply', { name: s.ref })}
                        >
                          应用
                        </button>
                        <button disabled={!!busy} onClick={() => void execute('stash.pop', { name: s.ref })}>
                          应用并移除
                        </button>
                        <IconButton
                          title={`删除 ${s.ref}`}
                          disabled={!!busy}
                          onClick={() =>
                            confirm(
                              '删除暂存记录？',
                              'stash.drop',
                              '删除后无法从此列表恢复，请确认内容已不再需要。',
                              { name: s.ref },
                            )
                          }
                        >
                          <Trash2 size={16} />
                        </IconButton>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
            {output && (
              <details className="git-output" open>
                <summary>
                  操作结果
                  <CopyButton value={output} label="复制 Git 输出" />
                </summary>
                <pre>{output}</pre>
              </details>
            )}
          </>
        ) : repo ? (
          <Empty title="正在读取仓库…" />
        ) : (
          <Empty title="把代码的每次变化看清楚" detail="打开已有仓库，或初始化、克隆一个仓库。">
            <button className="primary" onClick={() => setAdding(true)}>
              <Plus size={17} />
              添加仓库
            </button>
          </Empty>
        )}
      </section>
      {projectAction && (
        <GitProjectDialog
          action={projectAction}
          groups={projects.filter(Boolean)}
          act={act}
          close={() => setProjectAction(undefined)}
          saved={(name) => {
            if (projectAction.kind === 'rename') setSelected('project:' + name);
            if (projectAction.kind === 'delete') setSelected(members.length ? 'project:' : '');
            setProjectAction(undefined);
          }}
        />
      )}
      {adding && (
        <RepositoryEditor
          act={act}
          onClose={() => setAdding(false)}
          saved={(r) => {
            setSelected(r.id);
            setAdding(false);
          }}
        />
      )}
      {branchMenu && repo && status && <div className="git-branch-context" style={{ left: branchMenu.x, top: branchMenu.y }} role="menu">
        <button role="menuitem" disabled={!!busy} onClick={() => { setBranchMenu(undefined); void execute('merge', { name: branchMenu.name, remoteBranch: branchMenu.remote, expectedBranch: status.branch }); }}>{'\u5408\u5e76\u5230\u5f53\u524d\u5206\u652f'}</button>
        <button role="menuitem" disabled={!!busy} onClick={() => { setDialog({ title: '\u53d8\u57fa\u5230\u6240\u9009\u5206\u652f\uff1f', action: 'rebase', description: '\u5c06 ' + status.branch + ' \u53d8\u57fa\u5230 ' + branchMenu.name + '\uff0c\u63d0\u4ea4\u5386\u53f2\u4f1a\u88ab\u6539\u5199\u3002', values: { name: branchMenu.name, remoteBranch: branchMenu.remote, expectedBranch: status.branch }, destructive: true }); setBranchMenu(undefined); }}>{'\u53d8\u57fa\u5230\u6240\u9009\u5206\u652f'}</button>
      </div>}
      {dialog && repo && (
        <GitDialog
          key={dialog.title + dialog.action}
          dialog={dialog}
          busy={!!busy}
          onClose={() => setDialog(undefined)}
          submit={async (values) => {
            if (dialog.action === 'remove') {
              const ok = await act('git.remove', repo.id);
              if (ok) {
                setSelected('');
                setDialog(undefined);
              }
              return;
            }
            if (await execute(dialog.action, { ...dialog.values, ...values, ...(dialog.action === 'rebase' ? { confirmed: true } : {}) })) setDialog(undefined);
          }}
        />
      )}
    </div>
  );
}
function Diff({ title, text }: { title: string; text: string }) {
  return <section className="git-diff">
    {text ? <PatchView key={title} title={title || '文件差异'} patch={text}
      actions={<CopyButton value={text} label="复制差异" />} /> :
      <><header><strong>{title || '文件差异'}</strong></header><p className="muted">选择文件或提交，查看具体变化。</p></>}
  </section>;
}
function ProjectChanges({ repository, open }: { repository: GitRepository; open: () => void }) {
  const [files, setFiles] = useState<GitFile[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const changes = await window.yispace.call<GitFile[]>('git.changes', repository.id);
        if (!cancelled) { setFiles(changes); setError(''); }
      } catch (err) {
        if (!cancelled) setError(String(err));
      }
      if (!cancelled) timer = setTimeout(refresh, 5000);
    }
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [repository.id]);
  return <section className="git-files">
    <header><strong title={repository.path}>{repositoryLabel(repository)}</strong><button onClick={open}>打开仓库</button></header>
    {error ? <p role="alert">{error}</p> : files?.length ? files.map(f =>
      <div className="git-file" key={f.path} title={gitFileTitle(f)}>
        <code>{f.index}{f.worktree}</code>
        <GitFileLabel file={f} />
      </div>
    ) : <p className="muted">{files ? '工作区干净' : '正在读取改动…'}</p>}
  </section>;
}

function GitDialog({
  dialog,
  busy,
  onClose,
  submit,
}: {
  dialog: Dialog;
  busy: boolean;
  onClose: () => void;
  submit: (values: Record<string, string>) => Promise<void>;
}) {
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries((dialog.fields ?? []).map((f) => [f.key, f.value ?? ''])),
  );
  return (
    <Modal
      title={dialog.title}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="workbench-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(values);
        }}
      >
        {dialog.description && <p>{dialog.description}</p>}
        {dialog.fields?.map((f) => (
          <label key={f.key}>
            {f.label}
            <input
              aria-label={f.label}
              required
              value={values[f.key]}
              onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
            />
          </label>
        ))}
        <button className={dialog.destructive ? 'danger' : 'primary'} disabled={busy}>
          {busy ? '执行中…' : '确认'}
        </button>
      </form>
    </Modal>
  );
}
function RepositoryEditor({
  act,
  onClose,
  saved,
}: {
  act: Act;
  onClose: () => void;
  saved: (r: GitRepository) => void;
}) {
  const [mode, setMode] = useState<'add' | 'init' | 'clone'>('add');
  const [path, setPath] = useState('');
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title="添加 Git 仓库"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="workbench-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const r = await act(`git.${mode}`, mode === 'clone' ? { url, parent: path, name } : path);
          setBusy(false);
          if (r) saved(r);
        }}
      >
        <div className="workbench-tabs">
          {(
            [
              ['add', '打开仓库'],
              ['init', '初始化'],
              ['clone', '克隆'],
            ] as const
          ).map(([value, label]) => (
            <button
              type="button"
              key={value}
              disabled={busy}
              className={mode === value ? 'active' : ''}
              onClick={() => setMode(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {mode === 'clone' && (
          <>
            <label>
              仓库地址
              <input
                aria-label="克隆地址"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://… 或 git@…"
              />
            </label>
            <label>
              新文件夹名称
              <input
                aria-label="克隆文件夹名称"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          </>
        )}
        <label>
          {mode === 'clone' ? '保存到父文件夹' : '仓库文件夹'}
          <div className="path-picker">
            <input aria-label="仓库文件夹" value={path} required onChange={(e) => setPath(e.target.value)} />
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                const p = await act('directory.pick');
                if (p) setPath(p);
              }}
            >
              <FolderOpen size={16} />
              选择文件夹
            </button>
          </div>
        </label>
        <button className="primary" disabled={busy || !path}>
          {busy ? '处理中…' : mode === 'clone' ? '克隆仓库' : mode === 'init' ? '初始化仓库' : '打开仓库'}
        </button>
      </form>
    </Modal>
  );
}
