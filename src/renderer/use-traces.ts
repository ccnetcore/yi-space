import { useEffect, useState } from 'react';
import type { Snapshot, Trace } from '../shared/types';

const EMPTY_TRACES: Trace[] = [];

/**
 * Loads traces on demand for the active conversation or task run when the global
 * Snapshot omits the full traces table. Falls back transparently to `state.traces`
 * when connected to an older host or test fixture that embeds traces inline.
 */
export function useScopedTraces(
  state: Snapshot,
  scope: { conversationId?: string; runId?: string },
): Trace[] {
  const omitted = Boolean(state.tracesOmitted);
  const rev = state.tracesRevision ?? 0;
  const hostId = state.hostContext?.activeHostId ?? 'local';
  const conversationId = scope.conversationId;
  const runId = scope.runId;
  const scopeKey = runId
    ? `${hostId}:run:${runId}`
    : conversationId
      ? `${hostId}:conv:${conversationId}`
      : '';

  const [loaded, setLoaded] = useState<{ key: string; traces: Trace[] }>({
    key: '',
    traces: EMPTY_TRACES,
  });

  useEffect(() => {
    if (!omitted || !scopeKey) return;
    let alive = true;
    const input = runId ? { runId } : { conversationId };
    void window.yispace
      .call<Trace[]>('traces.query', input)
      .then((rows) => {
        if (alive) setLoaded({ key: scopeKey, traces: Array.isArray(rows) ? rows : EMPTY_TRACES });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [omitted, scopeKey, conversationId, runId, rev]);

  if (!omitted) return state.traces;
  if (!scopeKey) return EMPTY_TRACES;
  return loaded.key === scopeKey ? loaded.traces : EMPTY_TRACES;
}