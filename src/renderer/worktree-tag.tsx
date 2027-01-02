import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { GitFork } from 'lucide-react';
import type { TerminalRecord, ToolEnvironment } from '../shared/workbench';

type RootCache = Map<string, Promise<string | null>>;
const WorktreeRoots = createContext<RootCache | null>(null);
type RequestDeletion = (record: TerminalRecord) => void;
const WorktreeDelete = createContext<RequestDeletion | undefined>(undefined);

export function WorktreeProvider({ active, environment, requestDeletion, children }: {
  active: boolean; environment?: ToolEnvironment; requestDeletion?: RequestDeletion; children: ReactNode;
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
  return <WorktreeRoots.Provider value={cache}>
    <WorktreeDelete.Provider value={requestDeletion}>{children}</WorktreeDelete.Provider>
  </WorktreeRoots.Provider>;
}

function useWorktreeRoot(workspace?: string) {
  const cache = useContext(WorktreeRoots);
  const [result, setResult] = useState<{ workspace: string; root: string | null }>();
  useEffect(() => {
    if (!cache || !workspace) return;
    let current = true;
    let request = cache.get(workspace);
    if (!request) {
      request = window.yispace.call<string | null>('git.worktree.root', workspace).catch(() => null);
      cache.set(workspace, request);
    }
    void request.then(root => { if (current) setResult({ workspace, root }); });
    return () => { current = false; };
  }, [cache, workspace]);
  return cache && result?.workspace === workspace ? result?.root : null;
}

export function useWorktreeDelete(record?: TerminalRecord) {
  const request = useContext(WorktreeDelete);
  const local = request && record && !record.remoteEndpoint && record.target?.kind !== 'ssh' && !record.archivedAt;
  const root = useWorktreeRoot(local ? record.workspace : undefined);
  return local && root === record.workspace ? () => request(record) : undefined;
}

export function WorktreeTag({ workspace }: { workspace: string }) {
  const root = useWorktreeRoot(workspace);
  if (!root) return null;
  return <span className="worktree-tag" role="img" aria-label="Git Worktree" title={'Worktree · ' + root}>
    <GitFork size={11} strokeWidth={2.1} aria-hidden="true" />
  </span>;
}
