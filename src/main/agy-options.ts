import type { AcpOption } from '../shared/workbench';

const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const suffix = new RegExp('^(.+)[-:](' + levels.join('|') + ')$', 'i');

export function agyVariant(id: string) {
  const match = suffix.exec(id);
  return match && { family: match[1], separator: id[match[1].length], level: match[2].toLowerCase() };
}

type Choice = AcpOption['choices'][number];
type Select = {
  id: string;
  category?: string | null;
  currentValue: string;
  options: (Choice | { options: Choice[] })[];
};

export function acpControls(selects: Select[]) {
  const controls: AcpOption[] = [];
  for (const kind of ['model', 'effort'] as const) {
    const primary = kind === 'model' ? 'model' : 'reasoning_effort';
    const option = selects.find(item => item.id === primary) ?? selects.find(item => kind === 'model'
      ? item.category === 'model'
      : item.category === 'thought_level' || item.category === 'thinking_level' ||
        item.id === 'thought_level' || item.id === 'thinking_level');
    if (option) controls.push({ id: option.id, kind, value: option.currentValue,
      choices: option.options.flatMap(item => 'options' in item ? item.options : [item])
        .map(({ value, name }) => ({ value, name })) });
  }
  return controls;
}

export function agyOptions(controls: AcpOption[], legacy?: AcpOption) {
  const model = controls.find(option => option.kind === 'model');
  const nativeEffort = controls.find(option => option.kind === 'effort');
  const selected = model?.value || legacy?.value || '';
  const choices = new Map<string, Choice>();
  const families = new Map<string, Map<string, string>>();
  for (const choice of [...(model?.choices ?? []), ...(legacy?.choices ?? [])]) {
    if (!choices.has(choice.value)) choices.set(choice.value, choice);
    const variant = agyVariant(choice.value);
    if (!variant) continue;
    const variants = families.get(variant.family) ?? new Map<string, string>();
    if (!variants.has(variant.level)) variants.set(variant.level, choice.value);
    families.set(variant.family, variants);
  }
  for (const [family, variants] of families) {
    if (variants.size < 2) families.delete(family);
  }
  function familyOf(id: string) {
    const variant = agyVariant(id);
    return variant && families.has(variant.family) ? variant.family : id;
  }
  const folded = new Map<string, Choice>();
  for (const choice of choices.values()) {
    const family = familyOf(choice.value);
    if (folded.has(family)) continue;
    const name = choices.get(family)?.name ?? choice.name.replace(/\s*\([^()]+\)$/, '').replace(suffix, '$1');
    folded.set(family, { value: family, name });
  }
  const raw = !nativeEffort && legacy?.value && familyOf(legacy.value) === selected ? legacy.value : selected;
  const current = familyOf(raw);
  const variants = families.get(current);
  const options: AcpOption[] = [];
  if (model || legacy) options.push({ kind: 'model', id: model?.id ?? 'model', value: current, choices: [...folded.values()] });
  if (nativeEffort) options.push(nativeEffort);
  else if (variants) options.push({
    id: 'thinking_level', kind: 'effort', value: agyVariant(raw)?.level ?? '',
    choices: levels.filter(level => variants.has(level)).map(value => ({ value, name: value })),
  });
  function resolveModel(id: string, effort?: string) {
    const available = families.get(id);
    if (!available || (nativeEffort && model?.choices.some(choice => choice.value === id))) return id;
    if (effort && available.has(effort)) return available.get(effort)!;
    if (id === current) return raw;
    return choices.has(id) ? id : available.values().next().value!;
  }
  return { options, model, nativeEffort, raw, current, familyOf, resolveModel };
}
