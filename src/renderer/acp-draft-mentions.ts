import type { CapabilityKind } from '../shared/capabilities';
import type { WorkEngine } from '../shared/work-engines';

export interface DraftAgentMention {
  key: string;
  label: string;
  start: number;
  pending?: { engine: WorkEngine; remote: boolean; worktree?: { name?: string } };
}

export interface DraftCapabilityMention {
  key: string;
  label: string;
  start: number;
  kind?: CapabilityKind;
}

function shiftMentions<T extends { start: number; label: string }>(
  refs: T[],
  start: number,
  end: number,
  delta: number,
): T[] {
  return refs.flatMap((ref) => {
    if (ref.start >= end) return [{ ...ref, start: ref.start + delta }];
    return ref.start + ref.label.length <= start ? [ref] : [];
  });
}

// A partial edit of a selected @name or $tool turns it back into ordinary text.
export function replaceDraftRange(
  text: string,
  refs: DraftAgentMention[],
  start: number,
  end: number,
  value: string,
  capabilityMentions: DraftCapabilityMention[] = [],
) {
  const delta = value.length - (end - start);
  return {
    text: text.slice(0, start) + value + text.slice(end),
    agentMentions: shiftMentions(refs, start, end, delta),
    capabilityMentions: shiftMentions(capabilityMentions, start, end, delta),
  };
}

export function insertedRange(before: string, after: string, caret: number) {
  // Anchor the unchanged suffix at the actual caret, including when adjacent labels are identical.
  let end = after.length;
  let oldEnd = before.length;
  while (end > caret && oldEnd > 0 && after[end - 1] === before[oldEnd - 1]) {
    end--;
    oldEnd--;
  }
  let start = 0;
  while (start < end && start < oldEnd && after[start] === before[start]) start++;
  return { start, oldEnd, end, inserted: after.slice(start, end) };
}

export function editDraftText(
  before: string,
  after: string,
  refs: DraftAgentMention[],
  caret: number,
  capabilityMentions: DraftCapabilityMention[] = [],
) {
  const { start, oldEnd, inserted } = insertedRange(before, after, caret);
  return replaceDraftRange(before, refs, start, oldEnd, inserted, capabilityMentions);
}

export function resolveDraftAgent(
  text: string,
  refs: DraftAgentMention[],
  key: string,
  target: { id: string; name: string },
  capabilityMentions: DraftCapabilityMention[] = [],
) {
  let delta = 0;
  let nextCapabilities = capabilityMentions.map((ref) => ({ ...ref }));
  const agentMentions = refs.map((ref) => {
    const start = ref.start + delta;
    if (ref.key !== key) return { ...ref, start };
    const label = '@' + target.name;
    const oldEnd = start + ref.label.length;
    const diff = label.length - ref.label.length;
    text = text.slice(0, start) + label + text.slice(oldEnd);
    nextCapabilities = shiftMentions(nextCapabilities, start, oldEnd, diff);
    delta += diff;
    return { key: target.id, label, start };
  });
  return { text, agentMentions, capabilityMentions: nextCapabilities };
}

export type DraftMentionSegment =
  | { kind: 'text'; text: string }
  | { kind: 'mention'; ref: DraftAgentMention }
  | { kind: 'capability'; ref: DraftCapabilityMention };

export function splitDraftMentions(
  text: string,
  refs: DraftAgentMention[],
  capabilityMentions: DraftCapabilityMention[] = [],
): DraftMentionSegment[] {
  if (!refs.length && !capabilityMentions.length) return text ? [{ kind: 'text', text }] : [];
  const combined: (
    | { kind: 'mention'; ref: DraftAgentMention }
    | { kind: 'capability'; ref: DraftCapabilityMention }
  )[] = [
    ...refs.map((ref) => ({ kind: 'mention' as const, ref })),
    ...capabilityMentions.map((ref) => ({ kind: 'capability' as const, ref })),
  ].sort((left, right) => left.ref.start - right.ref.start);
  const parts: DraftMentionSegment[] = [];
  let cursor = 0;
  for (const item of combined) {
    const { ref } = item;
    if (ref.start < cursor || !text.startsWith(ref.label, ref.start)) continue;
    if (ref.start > cursor) parts.push({ kind: 'text', text: text.slice(cursor, ref.start) });
    parts.push(item);
    cursor = ref.start + ref.label.length;
  }
  if (cursor < text.length) parts.push({ kind: 'text', text: text.slice(cursor) });
  return parts;
}

export interface TriggerMatch {
  start: number;
  end: number;
  query: string;
}

export function detectCapabilityTrigger(
  text: string,
  caret: number,
  inserted: string,
  activeStart: number | undefined,
  boundStarts: ReadonlySet<number>,
  hasMatch?: (query: string) => boolean,
): TriggerMatch | undefined {
  const match = /\$([^\s${}\r\n]{0,60})$/u.exec(text.slice(0, caret));
  if (!match) return undefined;
  const start = match.index;
  const query = match[1];
  if (boundStarts.has(start) || text[start - 1] === '$') return undefined;
  if (start !== activeStart && !inserted.includes('$')) return undefined;
  if (/^(?:\d|[A-Z_][A-Z_0-9]+$)/.test(query) && hasMatch && !hasMatch(query)) return undefined;
  return { start, end: caret, query };
}

export function detectMentionTrigger(
  text: string,
  caret: number,
  inserted: string,
  activeStart: number | undefined,
  boundStarts: ReadonlySet<number>,
  hasMatch?: (query: string) => boolean,
  allowSpaceInQuery = false,
): TriggerMatch | undefined {
  const match = /[@＠]([^@＠\r\n]*)$/u.exec(text.slice(0, caret));
  if (!match) return undefined;
  const start = match.index;
  const query = match[1];
  if (boundStarts.has(start)) return undefined;
  if (start !== activeStart && !/[@＠]/.test(inserted)) return undefined;
  if (query) {
    if (/^\s/.test(query)) return undefined;
    const delimiter = allowSpaceInQuery ? /[，。！？、：；,!?;:]/u : /[\s，。！？、：；,!?;:]/u;
    if (delimiter.test(query) && (!hasMatch || !hasMatch(query))) return undefined;
    if (allowSpaceInQuery && /\s/.test(query) && hasMatch && !hasMatch(query)) return undefined;
  }
  return { start, end: caret, query };
}