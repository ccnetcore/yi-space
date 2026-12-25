import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Folder, GitBranch, GitFork } from 'lucide-react';
import type { WorktreePlan } from '../shared/workbench';

export function useWorktreePlan(workspace: string, name?: string, prepared?: string) {
  const [checked, setChecked] = useState<{ input?: string; plan: WorktreePlan }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (prepared) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const plan = await window.yispace.call<WorktreePlan>('git.worktree.plan', { path: workspace, name });
        if (current) setChecked({ input: name, plan });
      } catch (e) {
        if (current) setChecked({ input: name, plan: { available: false, reason: String(e) } });
      }
    }, name === undefined ? 0 : 150);
    return () => { current = false; clearTimeout(timer); };
  }, [workspace, name, prepared, revision]);

  const plan = checked?.plan;
  const candidate = plan?.available && checked?.input === name ? plan : undefined;
  return { plan, candidate, refresh: () => setRevision(value => value + 1) };
}

export function WorktreeDirectory({ workspace, worktree, onMode, name, onName, plan, candidate, prepared, busy, error, children, autoName }: {
  workspace: string; worktree: boolean; onMode: (enabled: boolean) => void;
  name?: string; onName: (value: string) => void;
  plan?: WorktreePlan; candidate?: Extract<WorktreePlan, { available: true }>;
  prepared?: string; busy?: boolean; error?: string; children?: ReactNode; autoName?: boolean;
}) {
  // Keep displaying the latest valid worktree preview while debouncing new input to prevent height jitter.
  const shown = candidate ?? (plan?.available ? plan : undefined);
  const path = worktree ? prepared || shown?.path : workspace;
  const branch = worktree ? shown?.branch : undefined;
  const issue = (worktree && !prepared && candidate?.error) || error;
  const nameInput = useRef<HTMLInputElement>(null);
  const wasWorktree = useRef(worktree);
  useEffect(() => {
    if (worktree && !wasWorktree.current && !prepared) {
      const frame = requestAnimationFrame(() => {
        nameInput.current?.focus();
        nameInput.current?.select();
      });
      wasWorktree.current = worktree;
      return () => cancelAnimationFrame(frame);
    }
    wasWorktree.current = worktree;
  }, [worktree, prepared]);

  return (
    <div className={'session-directory' + (worktree ? ' is-worktree' : '')}>
      <div className="session-directory-head">
        <div className="session-directory-title">
          <span className="session-directory-label">工作目录</span>
          {worktree && branch ? (
            <span className="worktree-branch-pill" title={branch}>
              <GitBranch size={11} aria-hidden="true" />
              <span>{branch}{autoName && name === undefined ? ' · 自动编号' : ''}</span>
            </span>
          ) : !worktree ? (
            <small className="session-directory-hint">共用当前项目目录</small>
          ) : null}
        </div>
        <div className="directory-modes" role="group" aria-label="会话工作目录">
          <button
            type="button"
            disabled={busy || !!prepared}
            aria-pressed={!worktree}
            onClick={() => onMode(false)}
          >
            <Folder size={13} aria-hidden="true" />
            同项目
          </button>
          <button
            type="button"
            className={worktree ? 'is-worktree' : undefined}
            disabled={busy || !!prepared || !plan?.available}
            aria-pressed={worktree}
            title={plan?.available ? '在项目同级目录创建独立 Git Worktree' : plan?.reason || '正在检测 Git 工作区'}
            onClick={() => onMode(true)}
          >
            <GitFork size={13} aria-hidden="true" />
            Worktree
          </button>
        </div>
      </div>
      {worktree ? (
        <div className="worktree-config">
          {!prepared && (
            <label className="worktree-name">
              <span>Worktree 名称</span>
              <input
                ref={nameInput}
                value={name ?? shown?.name ?? ''}
                placeholder={shown?.name ?? '输入名称'}
                maxLength={120}
                spellCheck={false}
                disabled={busy}
                aria-invalid={!!candidate?.error}
                onChange={e => onName(e.target.value)}
              />
            </label>
          )}
          {path && (
            <div className="session-directory-path is-worktree" title={path}>
              <GitFork size={13} aria-hidden="true" />
              <span>{path}</span>
            </div>
          )}
        </div>
      ) : (
        <>
          {path && (
            <div className="session-directory-path" title={path}>
              <Folder size={13} aria-hidden="true" />
              <span>{path}</span>
            </div>
          )}
          {plan && !plan.available && <small className="worktree-unavailable">{plan.reason}</small>}
        </>
      )}
      {issue && <p role="alert">{issue}</p>}
      {children}
      {prepared && !busy && <small className="worktree-prepared">Worktree 已创建，重试将使用上方目录。</small>}
    </div>
  );
}