// Preserve the actual model text and only suppress duplicate addressee badges.
export function missingMentions(text: string, mentions: string[], name: (id: string) => string, inline?: InlineMention[]) {
  // A mention inside code is not a visible addressee in the prose.
  const prose = text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/g, '');
  return [...new Set(mentions)].filter((id) => {
    if (inline?.some(ref => ref.id === id)) return false;
    const escaped = name(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return !new RegExp(`[@＠]${escaped}(?=$|[\\s，。！？、：:;；,.!?）)\\]】*_~])`, 'u').test(prose);
  });
}

// Only a user's addressed message can fail validation. Model prose may contain unrelated @references.
export function addressedMembers(
  text: string,
  members: { id: string; name: string }[],
  mode: 'reply' | 'user' = 'reply',
) {
  return [...new Set(resolveMentions(text, members, [], mode).map(ref => ref.id))];
}

export interface InlineMention {
  id: string;
  start: number;
  label: string;
}

export function resolveMentions(
  text: string,
  members: { id: string; name: string }[],
  selected: InlineMention[],
  mode: 'reply' | 'user' = 'user',
) {
  const bindings = new Map<number, InlineMention>();
  let end = 0;
  for (const ref of selected) {
    const name = members.find(member => member.id === ref.id)?.name;
    const label = ref.label.slice(1).toLowerCase();
    const valid = ref.id === 'all' ? ['everyone', '所有人'].includes(label) : name?.toLowerCase() === label;
    if (!valid || !/^[@＠]/u.test(ref.label) || ref.start < end || !text.startsWith(ref.label, ref.start))
      throw new Error('提及位置或群成员已变更，请重新选择 @ 成员。');
    bindings.set(ref.start, ref);
    end = ref.start + ref.label.length;
  }
  const prose = text.replace(
    /^[ \t]*>[^\n]*|```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|[@＠]?"[^"\n]*"|“[^”]*”|「[^」]*」|'[^'\n]*'/gm,
    match => ' '.repeat(match.length),
  );
  const names = new Map<string, string[]>();
  for (const { id, name } of members) {
    const key = name.toLowerCase();
    if (key) names.set(key, [...(names.get(key) ?? []), id]);
  }
  const candidates = [...new Set([...names.keys(), 'everyone', '所有人'])].sort((a, b) => b.length - a.length);
  const targets: InlineMention[] = [];
  let leadingEnd = 0;
  for (const match of text.matchAll(/[@＠]/gu)) {
    const last = targets.at(-1);
    if (last && match.index < last.start + last.label.length) continue;
    const bound = bindings.get(match.index);
    if (!bound && prose[match.index] !== match[0]) continue;
    const leading = /^[\s，、,:：!?！？]*$/u.test(prose.slice(leadingEnd, match.index));
    if (bound) {
      targets.push(bound);
      if (leading) leadingEnd = bound.start + bound.label.length;
      continue;
    }
    const before = prose[match.index - 1];
    if (before && /[\w.@＠/\\]/u.test(before)) continue;
    const rest = prose.slice(match.index + 1);
    const name = candidates.find(n => rest.slice(0, n.length).toLowerCase() === n &&
      /^(?:$|[\s，。！？、：；,:;!?)）\]】}]|\.(?:\s|$))/u.test(rest.slice(n.length)));
    if (!name) {
      const token = /^[^\s@＠，。！？、：；,!?;]+/u.exec(rest)?.[0] ?? '';
      const file = /^(?:[./\\~]|[a-z]:[\\/])|[\\/]|[\w-]\.[\w-]/i.test(token);
      if (mode === 'user' && leading && !file)
        throw new Error('找不到群成员「@' + token + '」，请从 @ 列表选择。');
      continue;
    }
    if (leading) leadingEnd = match.index + 1 + name.length;
    const ids = names.get(name) ?? [];
    const everyone = name === 'everyone' || name === '所有人';
    if (ids.length > 1 || (everyone && ids.length)) {
      if (mode === 'user') throw new Error('「@' + rest.slice(0, name.length) + '」有重名，请从 @ 列表选择具体成员。');
    } else if (!everyone || mode === 'user') {
      targets.push({
        id: everyone ? 'all' : ids[0], start: match.index,
        label: text.slice(match.index, match.index + 1 + name.length),
      });
    }
  }
  return targets;
}

export function memberAssignments(text: string, refs: InlineMention[], members: string[]) {
  if (refs.length < 2) return;
  const assignments = new Map<string, string[]>();
  const pending = new Set<string>();
  let sections = 0;
  for (const [index, ref] of refs.entries()) {
    for (const id of ref.id === 'all' ? members : [ref.id]) pending.add(id);
    const body = text.slice(ref.start + ref.label.length, refs[index + 1]?.start).replace(/^[\s，、,:：;；]+/u, '').trimEnd();
    if (!body) continue;
    sections++;
    for (const id of pending) {
      const parts = assignments.get(id) ?? [];
      parts.push(body);
      assignments.set(id, parts);
    }
    pending.clear();
  }
  return sections > 1 && [...pending].every(id => assignments.has(id)) ? assignments : undefined;
}
