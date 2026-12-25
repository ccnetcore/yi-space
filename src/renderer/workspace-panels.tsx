import { useEffect, useLayoutEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  History,
  GitBranch,
  GitMerge,
  Undo2,
  Plus,
  Minus,
  ArrowDownToLine,
  ArrowUpFromLine,
  RefreshCw,
  MessageSquare,
  Search,
  ChevronDown,
  Check,
  ArrowUpRight,
  AlertTriangle,
} from 'lucide-react';
import type { GitRepository, GitStatus, TerminalRecord, WorkspaceBranches } from '../shared/workbench';
import type { CodexSessionList } from '../shared/codex-import';
import { ConfirmAction, IconButton } from './ui';
import { GitCommitRow } from './git-commit-row';
import { GitDeleteButton } from './git-delete-button';
import { GitFileLabel, gitFileTitle } from './git-file-label';
import { AcpTag, EngineMark } from './codex-mark';
import { WorktreeTag } from './worktree-tag';
import type { WorkDocumentRequest } from './workspace-diff';

const call = window.yispace.call;
export function fileKey(path: string) {
  const normalized = path.replace(/[\\/]+/g, '/').replace(/\/$/, '');
  return /^[a-z]:|^\\\\/i.test(path) ? normalized.toLowerCase() : normalized;
}
export function WorkspaceGit({
  workspace,
  terminalId,
  fileModified,
  fileChanged,
  revision,
  inspect,
  openGit,
}: {
  workspace: string;
  terminalId: string;
  fileModified: (path: string) => boolean;
  fileChanged: (path: string, change: 'restore' | 'deleteNew') => void;
  revision: number;
  inspect: (request: WorkDocumentRequest) => void;
  openGit: (id: string, branch?: string) => void;
}) {
  const [repo, setRepo] = useState<GitRepository>();
  const [status, setStatus] = useState<GitStatus>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [restorePath, setRestorePath] = useState<string>();
  const [branchMenu, setBranchMenu] = useState<{ left: number; top: number; bottom: number; width: number }>();
  const [branchQuery, setBranchQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const version = useRef(0);

  useEffect(() => {
    const current = ++version.current;
    setNotice('正在读取仓库…');
    setError('');
    setBranchMenu(undefined);
    setBranchQuery('');
    void (async () => {
      const root = await call<WorkspaceBranches | null>('git.workspaceBranches', workspace);
      if (current !== version.current) return;
      if (!root) {
        setRepo(undefined);
        setStatus(undefined);
        setNotice('当前目录未检测到 Git 仓库');
        return;
      }
      const repository = await call<GitRepository>('git.add', root.root);
      const state = await call<GitStatus>('git.status', repository.id);
      if (current === version.current) {
        setRepo(repository);
        setStatus(state);
        setNotice('');
      }
    })().catch((e) => {
      if (current === version.current) {
        setError(String(e));
        setNotice('');
      }
    });
    return () => {
      ++version.current;
    };
  }, [workspace, revision]);

  useLayoutEffect(() => {
    if (!branchMenu) return;
    const el = menuRef.current;
    if (!el) return;
    try {
      el.showPopover();
    } catch {}
    const width = Math.max(branchMenu.width, el.offsetWidth || 248);
    el.style.minWidth = `${Math.min(Math.max(branchMenu.width, 248), Math.max(248, innerWidth - 16))}px`;
    const actualWidth = el.offsetWidth || width;
    const actualHeight = el.offsetHeight || 260;
    const left = Math.max(8, Math.min(branchMenu.left, innerWidth - actualWidth - 8));
    const spaceBelow = innerHeight - branchMenu.bottom - 12;
    const top =
      spaceBelow >= actualHeight || spaceBelow >= branchMenu.top - 12
        ? Math.min(branchMenu.bottom + 4, innerHeight - actualHeight - 8)
        : Math.max(8, branchMenu.top - actualHeight - 4);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    const close = () => setBranchMenu(undefined);
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [branchMenu]);

  function closeBranchMenu() {
    try {
      menuRef.current?.hidePopover();
    } catch {}
    setBranchMenu(undefined);
    setBranchQuery('');
  }

  function toggleBranchMenu() {
    if (branchMenu) {
      closeBranchMenu();
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setBranchQuery('');
    setBranchMenu({ left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width });
  }

  async function action(type: string, paths?: string[], expectedStatus?: string) {
    if (!repo || pending.current) return;
    ++version.current;
    pending.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (type === 'sync' && status?.upstream) await call('git.action', { id: repo.id, action: 'pull' });
      await call('git.action', {
        id: repo.id,
        action: type === 'sync' ? 'push' : type,
        paths,
        ...(type === 'discard' || type === 'deleteNew' ? { confirmed: true, terminalId, expectedStatus } : {}),
        message: type === 'commit' ? message : undefined,
      });
      if ((type === 'discard' || type === 'deleteNew') && paths)
        fileChanged(`${repo.path}/${paths[0]}`, type === 'discard' ? 'restore' : 'deleteNew');
      if (type === 'commit') setMessage('');
      setNotice(
        (
          {
            sync: '同步完成', push: '推送完成', pull: '拉取完成', commit: '已提交到本地',
            discard: '已还原未暂存更改', deleteNew: '已将新增文件移至回收站',
          } as Record<string, string>
        )[type] ?? '',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      const current = ++version.current;
      try {
        const next = await call<GitStatus>('git.status', repo.id);
        if (current === version.current) setStatus(next);
      } catch (e) {
        if (current === version.current) setError(e instanceof Error ? e.message : String(e));
      }
      pending.current = false;
      setBusy(false);
    }
  }

  async function switchBranch(branch: GitStatus['branches'][number]) {
    closeBranchMenu();
    if (!repo || pending.current || branch.current) return;
    const targetName = branch.remote ? branch.name.slice(branch.name.indexOf('/') + 1) : branch.name;
    pending.current = true;
    setBusy(true);
    setError('');
    setNotice(`正在切换到 ${targetName}…`);
    try {
      await call('git.action', { id: repo.id, action: 'branch.switch', name: targetName });
      setStatus(await call<GitStatus>('git.status', repo.id));
      setNotice(`已切换到 ${targetName}`);
    } catch (e) {
      setNotice('');
      setError(e instanceof Error ? e.message : String(e));
      try {
        setStatus(await call<GitStatus>('git.status', repo.id));
      } catch {}
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function mergeBranch(branch: GitStatus['branches'][number]) {
    closeBranchMenu();
    if (!repo || !status || pending.current || branch.current) return;
    const targetBranch = status.branch;
    pending.current = true;
    setBusy(true);
    setError('');
    setNotice(`正在将 ${branch.name} 合并到 ${targetBranch}…`);
    try {
      await call('git.action', {
        id: repo.id,
        action: 'merge',
        name: branch.name,
        remoteBranch: branch.remote,
        expectedBranch: targetBranch,
      });
      setStatus(await call<GitStatus>('git.status', repo.id));
      setNotice(`已将 ${branch.name} 合并到 ${targetBranch}`);
    } catch (e) {
      let next: GitStatus | undefined;
      try {
        next = await call<GitStatus>('git.status', repo.id);
        setStatus(next);
      } catch {}
      if (next && (next.merging || next.files.some((file) => file.conflict))) {
        setError('');
        setNotice('合并存在冲突，已跳转至 Git 页面处理');
        openGit(repo.id);
      } else {
        setNotice('');
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const conflictCount = status?.files.filter((file) => file.conflict).length ?? 0;
  const inProgress = !!status && (conflictCount > 0 || status.merging || status.rebasing);
  const needle = branchQuery.trim().toLowerCase();
  const localBranches =
    status?.branches.filter((branch) => !branch.remote && (!needle || branch.name.toLowerCase().includes(needle))) ??
    [];
  const remoteBranches =
    status?.branches.filter((branch) => branch.remote && (!needle || branch.name.toLowerCase().includes(needle))) ?? [];

  return (
    <div className="workspace-panel source-panel" aria-label="项目源代码管理">
      {notice && <small role="status">{notice}</small>}
      {error && <p role="alert">{error}</p>}
      {status && repo && (
        <>
          <div className="source-branch">
            <button
              ref={triggerRef}
              type="button"
              className="source-branch-trigger"
              title={`${status.branch} · ${repo.path}`}
              aria-label={`当前分支 ${status.branch}`}
              aria-haspopup="menu"
              aria-expanded={!!branchMenu}
              disabled={busy}
              onClick={toggleBranchMenu}
            >
              <GitBranch size={13} />
              <span>{status.branch}</span>
              <ChevronDown size={13} className="source-branch-chevron" />
            </button>
            <small className="source-ahead-behind" title="领先 / 落后">
              ↑{status.ahead} ↓{status.behind}
            </small>
            <IconButton title="在 Git 页面中打开" onClick={() => openGit(repo.id)}>
              <ArrowUpRight size={14} />
            </IconButton>
          </div>

          {inProgress && (
            <div className="source-conflict-banner" role="status">
              <AlertTriangle size={13} />
              <span>
                {conflictCount > 0
                  ? `存在 ${conflictCount} 个合并冲突`
                  : status.merging
                    ? '合并进行中'
                    : '变基进行中'}
              </span>
              <button type="button" onClick={() => openGit(repo.id)}>
                去 Git 处理
              </button>
            </div>
          )}

          {branchMenu &&
            createPortal(
              <div
                ref={menuRef}
                popover="auto"
                role="menu"
                aria-label="分支切换与合并"
                className="source-branch-popover"
                style={{ left: branchMenu.left, top: branchMenu.bottom + 4 }}
                onToggle={(event) => {
                  if (event.newState === 'closed') {
                    setBranchMenu(undefined);
                    setBranchQuery('');
                  }
                }}
              >
                {status.branches.length > 6 && (
                  <label className="source-branch-search">
                    <Search size={13} />
                    <input
                      type="search"
                      placeholder="搜索分支…"
                      aria-label="搜索分支"
                      value={branchQuery}
                      onChange={(event) => setBranchQuery(event.target.value)}
                    />
                  </label>
                )}
                {inProgress && (
                  <p className="source-branch-hint">当前存在未完成的合并或冲突，请先在 Git 页面处理。</p>
                )}
                <div className="source-branch-scroll">
                  {localBranches.length > 0 && (
                    <>
                      <div className="source-branch-group">本地分支</div>
                      {localBranches.map((branch) =>
                        branch.current ? (
                          <div key={branch.name} className="source-branch-row is-current">
                            <span className="source-branch-current-label" title={branch.name}>
                              <Check size={13} />
                              <b>{branch.name}</b>
                            </span>
                            <small>当前</small>
                          </div>
                        ) : (
                          <div key={branch.name} className="source-branch-row">
                            <button
                              type="button"
                              role="menuitem"
                              className="source-branch-name"
                              title={`切换到 ${branch.name}`}
                              disabled={busy || inProgress}
                              onClick={() => void switchBranch(branch)}
                            >
                              <GitBranch size={12} />
                              <span>{branch.name}</span>
                            </button>
                            <button
                              type="button"
                              className="source-branch-merge"
                              title={`将 ${branch.name} 合并到 ${status.branch}`}
                              aria-label={`合并 ${branch.name}`}
                              disabled={busy || inProgress}
                              onClick={() => void mergeBranch(branch)}
                            >
                              <GitMerge size={12} />
                              合并
                            </button>
                          </div>
                        ),
                      )}
                    </>
                  )}
                  {remoteBranches.length > 0 && (
                    <>
                      <div className="source-branch-group">远程分支</div>
                      {remoteBranches.map((branch) => (
                        <div key={branch.name} className="source-branch-row">
                          <button
                            type="button"
                            role="menuitem"
                            className="source-branch-name"
                            title={`检出远程分支 ${branch.name}`}
                            disabled={busy || inProgress}
                            onClick={() => void switchBranch(branch)}
                          >
                            <GitBranch size={12} />
                            <span>{branch.name}</span>
                          </button>
                          <button
                            type="button"
                            className="source-branch-merge"
                            title={`将 ${branch.name} 合并到 ${status.branch}`}
                            aria-label={`合并 ${branch.name}`}
                            disabled={busy || inProgress}
                            onClick={() => void mergeBranch(branch)}
                          >
                            <GitMerge size={12} />
                            合并
                          </button>
                        </div>
                      ))}
                    </>
                  )}
                  {!localBranches.length && !remoteBranches.length && (
                    <p className="source-branch-empty">没有匹配的分支</p>
                  )}
                </div>
                <div className="source-branch-footer">
                  <button
                    type="button"
                    onClick={() => {
                      closeBranchMenu();
                      openGit(repo.id);
                    }}
                  >
                    <ArrowUpRight size={13} />
                    在 Git 中管理分支与冲突
                  </button>
                </div>
              </div>,
              document.body,
            )}

          <div className="source-actions">
            <button disabled={busy || !status.remotes.length} onClick={() => void action('pull')}>
              <ArrowDownToLine size={13} />
              拉取
            </button>
            <button disabled={busy || !status.remotes.length} onClick={() => void action('push')}>
              <ArrowUpFromLine size={13} />
              推送
            </button>
            <button disabled={busy || !status.remotes.length} onClick={() => void action('sync')}>
              <RefreshCw size={13} />
              同步
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void action('commit');
            }}
          >
            <input
              aria-label="提交说明"
              placeholder="提交说明"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
            <button
              disabled={busy || inProgress || !message.trim() || !status.files.some((f) => ![' ', '?'].includes(f.index))}
            >
              提交已暂存更改
            </button>
          </form>
          {[true, false].map((staged) => {
            const files = status.files.filter((f) =>
              staged ? ![' ', '?'].includes(f.index) : f.worktree !== ' ' || f.index === '?',
            );
            return (
              <details key={String(staged)} open>
                <summary>
                  {staged ? '已暂存' : '更改'} <small>{files.length}</small>
                </summary>
                {!!files.length && (
                  <button
                    className="source-bulk"
                    disabled={busy}
                    onClick={() =>
                      void action(
                        staged ? 'unstage' : 'stage',
                        files.map((f) => f.path),
                      )
                    }
                  >
                    {staged ? '全部取消暂存' : '全部暂存'}
                  </button>
                )}
                {files.map((f) => (
                  <div key={f.path} className="source-file">
                    <button
                      title={gitFileTitle(f)}
                      onClick={() => inspect({ repo: repo.id, title: f.path, path: f.path, staged })}
                    >
                      <GitFileLabel file={f} status={f.conflict ? '!' : (staged ? f.index : f.worktree).trim() || f.index} />
                    </button>
                    {!staged && !f.conflict && ['M', 'D'].includes(f.worktree) &&
                      fileKey(`${repo.path}/${f.path}`).startsWith(fileKey(workspace) + '/') && (
                      <IconButton disabled={busy} title={`还原未暂存更改 ${f.path}`} onClick={() => setRestorePath(f.path)}>
                        <Undo2 size={13} />
                      </IconButton>
                    )}
                    {fileKey(`${repo.path}/${f.path}`).startsWith(fileKey(workspace) + '/') && (
                      <GitDeleteButton key={repo.id + f.index + f.worktree} file={f} busy={busy} onDelete={async expectedStatus => {
                        if (fileModified(`${repo.path}/${f.path}`)) setError('此文件有未保存的编辑，请先保存或放弃编辑。');
                        else await action('deleteNew', [f.path], expectedStatus);
                      }} />
                    )}
                    <IconButton
                      disabled={busy}
                      title={(staged ? '取消暂存 ' : '暂存 ') + f.path}
                      onClick={() => void action(staged ? 'unstage' : 'stage', [f.path])}
                    >
                      {staged ? <Minus size={13} /> : <Plus size={13} />}
                    </IconButton>
                  </div>
                ))}
              </details>
            );
          })}
          <details open>
            <summary>
              提交历史 <small>{status.commits.length}</small>
            </summary>
            {status.commits.map((c) => (
              <GitCommitRow key={c.hash} repo={repo.id} commit={c} open={file => inspect({
                repo: repo.id, title: `${c.short} · ${file.path}`, path: file.path, commit: c.hash,
              })} />
            ))}
          </details>
          {restorePath && createPortal(
            <ConfirmAction title="还原未暂存更改？" label="还原" onClose={() => setRestorePath(undefined)}
              onConfirm={async () => {
                if (fileModified(`${repo.path}/${restorePath}`)) setError('此文件有未保存的编辑，请先保存或放弃编辑。');
                else await action('discard', [restorePath]);
                return true;
              }}>
              <p>将从暂存区还原 {restorePath}，已暂存内容会保留。未暂存的更改将永久丢失。</p>
            </ConfirmAction>, document.body,
          )}
        </>
      )}
    </div>
  );
}

export function WorkspaceSessions({
  record,
  records,
  revision,
  open,
  resume,
}: {
  record: TerminalRecord;
  records: TerminalRecord[];
  revision: number;
  open: (t: TerminalRecord) => void;
  resume: (id: string) => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<CodexSessionList>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setResult(undefined);
    setError('');
    if (record.engine !== 'codex') return;
    const timer = setTimeout(() => {
      void call<CodexSessionList>('codexImport.list', {
        query,
        offset,
        workspace: record.workspace,
        refresh: offset === 0 && !query,
      })
        .then((r) => {
          if (active) setResult(r);
        })
        .catch((e) => {
          if (active) setError(String(e));
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      active = false;
    };
  }, [record.engine, record.workspace, query, offset, revision]);
  const projectRecords = records.filter((t) => t.projectId === record.projectId);
  const saved = projectRecords.filter((t) => !t.archivedAt);
  const matches = saved.filter((t) =>
    (t.name + ' ' + (t.sessionId ?? '')).toLowerCase().includes(query.toLowerCase()),
  );
  const local = result?.sessions.filter((s) => !projectRecords.some((t) => t.sessionId === s.id));
  return (
    <div className="workspace-panel session-history">
      <label className="workspace-search">
        <Search size={14} />
        <input
          type="search"
          placeholder="搜索会话"
          aria-label="搜索项目会话"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOffset(0);
          }}
        />
      </label>
      <h3>
        <MessageSquare size={14} />
        项目会话
      </h3>
      {matches.map((t) => (
        <button key={t.id} className="history-row" title={t.sessionId || t.name} onClick={() => open(t)}>
          <EngineMark engine={t.engine} size={15} />
          <span>
            <strong>{t.name}</strong>
          </span>
          <WorktreeTag workspace={t.workspace} />
          {t.mode === 'acp' && <AcpTag remote={!!t.remoteEndpoint} />}
        </button>
      ))}
      {record.engine === 'codex' && (
        <>
          <h3>
            <History size={14} />
            Codex 本地历史
          </h3>
          {error && <p role="alert">{error}</p>}
          {local?.map((s) => (
            <button
              className="history-row"
              key={s.key}
              disabled={busy}
              title={s.title + ' · ' + s.id}
              onClick={async () => {
                setBusy(true);
                try {
                  await resume(s.id);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <History size={14} />
              <span>
                <strong>{s.title || s.id}</strong>
                <small>
                  {new Date(s.updatedAt).toLocaleDateString()} · {s.id.slice(0, 8)}
                </small>
              </span>
            </button>
          ))}
          {!error && !local?.length && <small>{result ? '没有其他匹配的会话' : '正在读取会话…'}</small>}
          {(offset > 0 || result?.nextOffset !== undefined) && (
            <div className="source-actions">
              <button disabled={!offset} onClick={() => setOffset((n) => Math.max(0, n - 40))}>
                上一页
              </button>
              <button disabled={result?.nextOffset === undefined} onClick={() => setOffset(result!.nextOffset!)}>
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
