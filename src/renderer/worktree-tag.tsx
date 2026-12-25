import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { GitFork } from 'lucide-react';
import type { ToolEnvironment } from '../shared/workbench';

type RootCache = Map<string, Promise<string | null>>;
const WorktreeRoots = createContext<RootCache | null>(null);

export function WorktreeProvider({ active, environment, children }: {
  active: boolean; environment?: ToolEnvironment; children: ReactNode;
}) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!active) return;
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [active]);
  const cache = useMemo(() => active && environment?.git ? new Map() as RootCache : null,
    [active, environment, revision]);
  return <WorktreeRoots.Provider value={cache}>{children}</WorktreeRoots.Provider>;
}

export function WorktreeTag({ workspace }: { workspace: string }) {
  const cache = useContext(WorktreeRoots);
  const [result, setResult] = useState<{ workspace: string; root: string | null }>();
  useEffect(() => {
    if (!cache) return;
    let current = true;
    let request = cache.get(workspace);
    if (!request) {
      request = window.yispace.call<string | null>('git.worktree.root', workspace).catch(() => null);
      cache.set(workspace, request);
    }
    void request.then(root => { if (current) setResult({ workspace, root }); });
    return () => { current = false; };
  }, [cache, workspace]);
  if (!cache || result?.workspace !== workspace || !result.root) return null;
  return <span className="worktree-tag" role="img" aria-label="Git Worktree" title={'Worktree · ' + result.root}>
    <GitFork size={11} strokeWidth={2.1} aria-hidden="true" />
  </span>;
}
