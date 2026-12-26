import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Cable, DollarSign, LayoutGrid, Puzzle, Sparkles, X } from 'lucide-react';
import { PluginLogo } from './plugin-logo';
import { SshAvatarIcon, SshMark } from './ssh-ui';
import {
  capabilityLabels,
  type Capability,
  type CapabilityContext,
  type CapabilityKind,
} from '../shared/capabilities';
import { workEngines } from '../shared/work-engines';
import { replaceDraftRange } from './acp-draft-mentions';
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
  { skillsOnly = false, visible = true, workspace, remotePermission }: {
    skillsOnly?: boolean;
    visible?: boolean;
    workspace?: string;
    remotePermission?: string;
  },
) {
  const tabs: (CapabilityKind | 'all')[] = skillsOnly ? ['skill', 'ssh'] : ['all', 'extension', 'skill', 'mcp', 'ssh'];
  const singleTab = skillsOnly && remotePermission !== 'full';
  const [range, setRange] = useState<{ start: number; end: number; query: string }>();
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
  }
  function refresh() {
    setRevision((value) => value + 1);
  }
  useEffect(() => {
    if (items && selected.length !== ids.length) updateSelection(selected.map((item) => item.id));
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
        !selected.some((ref) => ref.id === item.id) &&
        `${item.name} ${item.description} ${source(item)}`
          .toLowerCase()
          .includes(range?.query.toLowerCase() ?? ''),
    )
    .sort((left, right) => Number(!!left.unavailable) - Number(!!right.unavailable));
  const available = filtered.filter((item) => !item.unavailable);
  useEffect(() => {
    panel.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [index, tab, items]);
  function close() {
    setRange(undefined);
  }
  function detect(text: string, caret: number) {
    const match = /(?:^|\s)\$([^\s${}]{0,60})$/u.exec(text.slice(0, caret));
    if (!match || /^(?:\d|[A-Z_][A-Z_0-9]+$)/.test(match[1]) || draft.replyTo || sending) {
      close();
      return;
    }
    if (!open) refresh();
    setRange({ start: caret - match[1].length - 1, end: caret, query: match[1] });
    setIndex(0);
  }
  function choose(item: Capability) {
    if (!range || sending || item.unavailable || selected.length >= 12) return;
    const next = replaceDraftRange(draft.text, draft.agentMentions, range.start, range.end, '');
    entry.edit(next);
    updateSelection([...selected.map((ref) => ref.id), item.id]);
    close();
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(range.start, range.start);
    });
  }
  function handle(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!range || event.nativeEvent.isComposing) return false;
    if (event.key === 'Escape') close();
    else if (event.key === 'Tab' && !singleTab) {
      setTab(tabs[(tabs.indexOf(tab) + (event.shiftKey ? tabs.length - 1 : 1)) % tabs.length]);
      setIndex(0);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const size = Math.max(1, available.length);
      setIndex((index + (event.key === 'ArrowDown' ? 1 : -1) + size) % size);
    } else if (event.key === 'Enter' && !event.shiftKey && available[index]) choose(available[index]);
    else {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(event.key)) close();
      return false;
    }
    event.preventDefault();
    return true;
  }
  function show() {
    refresh();
    const caret = input.current?.selectionStart ?? draft.text.length;
    input.current?.focus();
    setIndex(0);
    setRange({ start: caret, end: caret, query: '' });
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
            {selected.length >= 12 ? (
              <p>每个会话最多选择 12 项</p>
            ) : filtered.length ? (
              filtered.map((item, position) => {
                return (
                  <button
                    type="button"
                    role="option"
                    key={item.id}
                    disabled={!!item.unavailable}
                    aria-selected={position === index && !item.unavailable}
                    title={item.unavailable || item.path || item.description}
                    onClick={() => choose(item)}
                  >
                    <CapabilityIcon item={item} size={20} />
                    <span>
                      <strong>{item.name}</strong>
                      <small>{item.unavailable || item.description || item.path}</small>
                    </span>
                    <small>{source(item)}</small>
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
    ids: hasSelection && selected.length ? selected.map((item) => item.id) : undefined,
  };
}
