import type { WorkEngine } from '../shared/work-engines';

export interface DraftAgentMention {
  key: string;
  label: string;
  start: number;
  pending?: { engine: WorkEngine; remote: boolean; worktree?: { name?: string } };
}

// A partial edit of a selected @name turns it back into ordinary text.
export function replaceDraftRange(text: string, refs: DraftAgentMention[], start: number, end: number, value: string) {
  const delta = value.length - (end - start);
  return {
    text: text.slice(0, start) + value + text.slice(end),
    agentMentions: refs.flatMap(ref => {
      if (ref.start >= end) return [{ ...ref, start: ref.start + delta }];
      return ref.start + ref.label.length <= start ? [ref] : [];
    }),
  };
}

export function editDraftText(before: string, after: string, refs: DraftAgentMention[], caret: number) {
  // Anchor the unchanged suffix at the actual caret, including when adjacent labels are identical.
  let end = after.length;
  let oldEnd = before.length;
  while (end > caret && oldEnd > 0 && after[end - 1] === before[oldEnd - 1]) { end--; oldEnd--; }
  let start = 0;
  while (start < end && start < oldEnd && after[start] === before[start]) start++;
  return replaceDraftRange(before, refs, start, oldEnd, after.slice(start, end));
}

export function resolveDraftAgent(text: string, refs: DraftAgentMention[], key: string, target: { id: string; name: string }) {
  let delta = 0;
  const agentMentions = refs.map(ref => {
    const start = ref.start + delta;
    if (ref.key !== key) return { ...ref, start };
    const label = '@' + target.name;
    text = text.slice(0, start) + label + text.slice(start + ref.label.length);
    delta += label.length - ref.label.length;
    return { key: target.id, label, start };
  });
  return { text, agentMentions };
}

export type DraftMentionSegment =
  | { kind: 'text'; text: string }
  | { kind: 'mention'; ref: DraftAgentMention };

export function splitDraftMentions(text: string, refs: DraftAgentMention[]): DraftMentionSegment[] {
  if (!refs.length) return text ? [{ kind: 'text', text }] : [];
  const parts: DraftMentionSegment[] = [];
  let cursor = 0;
  for (const ref of refs) {
    if (ref.start < cursor || !text.startsWith(ref.label, ref.start)) continue;
    if (ref.start > cursor) parts.push({ kind: 'text', text: text.slice(cursor, ref.start) });
    parts.push({ kind: 'mention', ref });
    cursor = ref.start + ref.label.length;
  }
  if (cursor < text.length) parts.push({ kind: 'text', text: text.slice(cursor) });
  return parts;
}
