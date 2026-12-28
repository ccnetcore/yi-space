import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Cable, Check, DollarSign, LayoutGrid, Puzzle, Sparkles, X } from 'lucide-react';
import { PluginLogo } from './plugin-logo';
import { SshAvatarIcon, SshMark } from './ssh-ui';
import {
  capabilityLabels,
  type Capability,
  type CapabilityContext,
  type CapabilityKind,
  type InlineCapability,
} from '../shared/capabilities';
import { workEngines } from '../shared/work-engines';
import {
  detectCapabilityTrigger,
  replaceDraftRange,
  type DraftCapabilityMention,
} from './acp-draft-mentions';
import type { ChatDraftEntry } from './chat-drafts';
import { readSelection, resolveSelection, saveSelection } from './session-capabilities';
import './capabilities.css';

export function CapabilityTabIcon({ kind, size = 14 }: { kind: CapabilityKind | 'all'; size?: number }) {
  if (kind === 'ssh') return <SshMark size={size + 1} />;
  if (kind === 'all') return <LayoutGrid size={size} aria-hidden="true" />;
  if (kind === 'extension') return <Puzzle size={size} aria-hidden="true" />;
  if (kind === 'skill') return <Sparkles size={size} aria-hidden="true" />;
  return <Cable size={size} aria-hidden="true" />;
}

function CapabilityIcon({ item, size }: { item: Capability; size: number }) {
  if (item.kind === 'ssh') return <SshAvatarIcon avatar={item.avatar ?? 'server'} size={size} />;
  if (item.kind === 'extension' || item.id.startsWith('extension:'))
    return <PluginLogo id={item.id.split(':')[1]} size={size} />;
  const Icon = item.kind === 'skill' ? Sparkles : Cable;
  if (size <= 16) return <Icon size={size} aria-hidden="true" />;
  return (
    <span
      className={`cap-kind-icon is-${item.kind}`}
      style={{ width: size + 6, height: size + 6 }}
      aria-hidden="true"
    >
      <Icon size={Math.max(13, size - 6)} aria-hidden="true" />
    </span>
  );
}
function source(item: Capability) {
  if (item.kind === 'ssh') return 'SSH';
  return item.engine
    ? workEngines[item.engine].name + (item.scope === 'project' ? ' · 项目' : '')
    : item.scope === 'legacy'
      ? '旧版技能'
      : 'YiSpace';
}
export function useCapabilityPicker(
  entry: ChatDraftEntry,
  input: RefObject<HTMLTextAreaElement | null>,
  context: CapabilityContext,
  pluginKey: string,
  { skillsOnly = false, visible = true, workspace, remotePermission, onOpen }: {
    skillsOnly?: boolean;
    visible?: boolean;
    workspace?: string;
    remotePermission?: string;
    onOpen?: () => void;
  },
) {
  const tabs: (CapabilityKind | 'all')[] = skillsOnly ? ['skill', 'ssh'] : ['all', 'extension', 'skill', 'mcp', 'ssh'];
  const singleTab = skillsOnly && remotePermission !== 'full';
  const [range, setRange] = useState<{ start: number; end: number; query: string }>();
  const rangeRef = useRef(range);
  const [items, setItems] = useState<Capability[]>();
  const [ids, setIds] = useState(() => readSelection(pluginKey));
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<CapabilityKind | 'all'>('all');
  const [index, setIndex] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const { draft, sending } = entry.read();
  const selected = useMemo(() => resolveSelection(ids, items ?? []), [ids, items]);
  const hasSelection = !draft.replyTo && ids.length > 0;
  const restoring = hasSelection && !items;
  const key = JSON.stringify(context);
  const open = !!range;
  const active = visible && (open || hasSelection);
  function updateSelection(next: string[]) {
    saveSelection(pluginKey, next);
    setIds(next);
    const keep = new Set(next);
    const current = entry.read().draft;
    const kept = current.capabilityMentions.filter((ref) => keep.has(ref.key));
    if (kept.length !== current.capabilityMentions.length) {
      entry.edit({ capabilityMentions: kept });
    }
  }
  function refresh() {
    setRevision((value) => value + 1);
  }
  useEffect(() => {
    if (items && selected.length !== ids.length) updateSelection(selected.map((item) => item.id));
    else {
      const keep = new Set(ids);
      const current = entry.read().draft;
      const kept = current.capabilityMentions.filter((ref) => keep.has(ref.key));
      if (kept.length !== current.capabilityMentions.length) entry.edit({ capabilityMentions: kept });
    }
  }, [items, ids]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    setLoading(true);
    setError('');
    setTab(tabs[0]);
    const request = { ...JSON.parse(key), restoreIds: restoring ? ids : undefined };
    void window.yispace.call<Capability[]>('capability.list', request).then(
      (data) => {
        if (!live) return;
        setItems(data);
        setLoading(false);
      },
      (reason) => {
        if (!live) return;
        setError(String(reason));
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [active, key, workspace, remotePermission, revision]);
  const filtered = (!open || loading || error ? [] : items ?? [])
    .filter(
      (item) =>
        (tab === 'all' || item.kind === tab) &&
        `${item.name} ${item.description} ${source(item)}`
          .toLowerCase()
          .includes(range?.query.toLowerCase() ?? ''),
    )
    .sort((left, right) => Number(!!left.unavailable) - Number(!!right.unavailable));
  const available = filtered.filter(
    (item) => !item.unavailable && (selected.some((ref) => ref.id === item.id) || selected.length < 12),
  );
  const activeIndex = Math.min(index, Math.max(0, available.length - 1));
  useEffect(() => {
    panel.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, tab, items]);
  function close() {
    rangeRef.current = undefined;
    setRange(undefined);
  }
  function detect(text: string, caret: number, inserted: string) {
    const current = entry.read();
    if (current.draft.replyTo || current.sending) {
      close();
      return;
    }
    const boundStarts = new Set(current.draft.capabilityMentions.map((ref) => ref.start));
    const hasMatch = items
      ? (query: string) => {
          const lower = query.toLowerCase();
          return items.some(
            (item) =>
              !item.unavailable &&
              `${item.name} ${item.description} ${source(item)}`.toLowerCase().includes(lower),
          );
        }
      : undefined;
    const match = detectCapabilityTrigger(text, caret, inserted, rangeRef.current?.start, boundStarts, hasMatch);
    if (!match) {
      close();
      return;
    }
    if (!rangeRef.current) {
      onOpen?.();
      refresh();
    }
    rangeRef.current = match;
    setRange(match);
    setIndex(0);
  }
  function choose(item: Capability) {
    const activeRange = rangeRef.current ?? range;
    const alreadySelected = selected.some((ref) => ref.id === item.id);
    if (!activeRange || sending || item.unavailable || (!alreadySelected && selected.length >= 12)) return;
    const current = entry.read().draft;
    const label = '$' + item.name;
    const needsSpace = current.text[activeRange.end] !== ' ';
    const value = needsSpace ? label + ' ' : label;
    const edit = replaceDraftRange(
      current.text,
      current.agentMentions,
      activeRange.start,
      activeRange.end,
      value,
      current.capabilityMentions,
    );
    edit.capabilityMentions.push({ key: item.id, label, start: activeRange.start, kind: item.kind });
    edit.capabilityMentions.sort((left, right) => left.start - right.start);
    entry.edit(edit);
    if (!alreadySelected) updateSelection([...selected.map((ref) => ref.id), item.id]);
    close();
    const caret = activeRange.start + label.length + (needsSpace ? 1 : 0);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(caret, caret);
    });
  }
  function handle(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!rangeRef.current || event.nativeEvent.isComposing) return false;
    if (event.key === 'Escape') close();
    else if (event.key === 'Tab' && !singleTab) {
      setTab(tabs[(tabs.indexOf(tab) + (event.shiftKey ? tabs.length - 1 : 1)) % tabs.length]);
      setIndex(0);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const size = Math.max(1, available.length);
      setIndex((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + size) % size);
    } else if (event.key === 'Enter' && !event.shiftKey && available[activeIndex]) choose(available[activeIndex]);
    else {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(event.key)) close();
      return false;
    }
    event.preventDefault();
    return true;
  }
  function show() {
    onOpen?.();
    refresh();
    const caret = input.current?.selectionStart ?? draft.text.length;
    const next = { start: caret, end: input.current?.selectionEnd ?? caret, query: '' };
    input.current?.focus();
    setIndex(0);
    rangeRef.current = next;
    setRange(next);
  }
  function inlineFor(mentions: DraftCapabilityMention[]): InlineCapability[] | undefined {
    if (!hasSelection || !selected.length || !mentions.length) return undefined;
    const byId = new Map(selected.map((item) => [item.id, item]));
    const valid = mentions.flatMap((ref) => {
      const item = byId.get(ref.key);
      return item && ref.label === '$' + item.name
        ? [{ id: item.id, start: ref.start, label: ref.label, kind: item.kind }]
        : [];
    });
    return valid.length ? valid : undefined;
  }
  const trigger = (
    <button
      type="button"
      className={`icon-button cap-trigger${open ? ' active' : ''}`}
      aria-expanded={open}
      title={singleTab ? '本会话使用 Skills（$）' : '本会话选择工具或 SSH 服务器（$）'}
      aria-label={skillsOnly ? '选择会话技能' : '选择会话插件'}
      disabled={sending || !!draft.replyTo}
      onMouseDown={(event) => event.preventDefault()}
      onClick={open ? close : show}
    >
      <DollarSign size={'conversationId' in context ? 21 : 17} aria-hidden="true" />
    </button>
  );
  const content = (
    <>
      {hasSelection && (
        <div className="cap-chips">
          {restoring && (
            <>
              {error ? (
                <button type="button" title={error} onClick={refresh}>插件读取失败，点击重试</button>
              ) : <small>正在恢复会话插件…</small>}
              <button type="button" onClick={() => updateSelection([])}>清除会话选择</button>
            </>
          )}
          {selected.map((item) => (
            <button
              type="button"
              disabled={sending}
              key={item.id}
              title={source(item) + ' · 从本会话移除'}
              onClick={() => updateSelection(ids.filter((id) => id !== item.id))}
            >
              <CapabilityIcon item={item} size={15} />
              {item.name}
              <X size={13} />
            </button>
          ))}
        </div>
      )}
      {range && (
        <div ref={panel} className="cap-picker" onMouseDown={(event) => event.preventDefault()}>
          {singleTab ? (
            <strong>Skills</strong>
          ) : (
            <div className="cap-tabs">
              {tabs.map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={tab === value}
                  onClick={() => {
                    setTab(value);
                    setIndex(0);
                  }}
                >
                  <CapabilityTabIcon kind={value} size={14} />
                  {value === 'all' ? '全部' : capabilityLabels[value]}
                </button>
              ))}
            </div>
          )}
          <div role="listbox" aria-label={skillsOnly ? '会话技能' : '会话插件'}>
            {filtered.length ? (
              filtered.map((item) => {
                const picked = selected.some((ref) => ref.id === item.id);
                const disabledOption = !!item.unavailable || (!picked && selected.length >= 12);
                return (
                  <button
                    type="button"
                    role="option"
                    key={item.id}
                    className={picked ? 'is-picked' : undefined}
                    disabled={disabledOption}
                    aria-selected={!disabledOption && available[activeIndex]?.id === item.id}
                    title={
                      item.unavailable ||
                      (!picked && selected.length >= 12 ? '每个会话最多选择 12 项' : item.path || item.description)
                    }
                    onClick={() => choose(item)}
                  >
                    <CapabilityIcon item={item} size={20} />
                    <span>
                      <strong>{item.name}</strong>
                      <small>
                        {item.unavailable ||
                          (!picked && selected.length >= 12 ? '每个会话最多选择 12 项' : item.description || item.path)}
                      </small>
                    </span>
                    <small>{source(item)}</small>
                    {picked && <Check size={14} className="cap-picked" aria-hidden="true" />}
                  </button>
                );
              })
            ) : (
              <p>{error || (loading || !items ? '正在读取…' : tab === 'ssh'
                ? '没有可选主机，请前往「设置 → SSH 管理」添加' : '没有匹配项，可在「插件」中安装')}</p>
            )}
          </div>
          <small>{tab === 'ssh' ? '每轮向 AI 提供地址、用户名和私钥路径，不发送私钥内容。点击标签移除。'
            : <>本会话每轮使用，点击标签移除 · ↑↓ 选择 · {!singleTab && 'Tab 分类 · '}Enter 确认 · Esc 关闭</>}</small>
        </div>
      )}
    </>
  );
  return {
    open,
    handle,
    close,
    detect,
    trigger,
    content,
    refresh,
    hasSelection,
    restoring,
    inlineFor,
    ids: hasSelection && selected.length ? selected.map((item) => item.id) : undefined,
  };
}