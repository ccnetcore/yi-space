import type { Capability, CapabilityContext } from '../shared/capabilities';
import type { Snapshot } from '../shared/types';

export function selectionKey(
  state: Pick<Snapshot, 'hostContext' | 'provider'>,
  context: CapabilityContext,
  remoteCredentialRevision = 0,
) {
  return 'yispace.capabilities.v1:' + JSON.stringify([
    state.hostContext?.activeHostId ?? 'local',
    state.provider.revision,
    state.provider.hasKey,
    context,
    remoteCredentialRevision,
  ]);
}

export function readSelection(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(ids))
      return [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 128))].slice(0, 12);
  } catch {}
  return [];
}

export function saveSelection(key: string, ids: string[]) {
  try {
    if (ids.length) localStorage.setItem(key, JSON.stringify(ids));
    else localStorage.removeItem(key);
  } catch {}
}

export function resolveSelection(ids: string[], items: Capability[]) {
  return ids.flatMap((id) => {
    const item = items.find((candidate) => candidate.id === id);
    return item && !item.unavailable && item.enabled !== false ? [item] : [];
  });
}
