import { engineIds, fullAccessModes, workEngines, type WorkEngine } from '../shared/work-engines';
import { trackLearning } from './learning-tracker';
import { useAcpConfiguration } from './use-acp-configuration';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AtSign, Check, ChevronRight, Eye, Loader2, Paperclip, Play, Plus, ShieldAlert, ShieldCheck, Trash2, Zap } from 'lucide-react';
import { acpInputText, chatDelegationTargets, type AcpAgent } from '../shared/acp-tasks';
import type { Snapshot, Attachment } from '../shared/types';
import {
  DEFAULT_REMOTE_PERMISSION,
  remotePermissionLabels,
  remotePermissions,
  type AcpSnapshot,
  type AcpOption,
  type RemotePermission,
  type TerminalRecord,
} from '../shared/workbench';

const permissionMeta: Record<
  RemotePermission,
  { description: string; badge?: string; Icon: typeof Eye }
> = {
  'read-only': {
    description: '仅可读取与搜索工作区文件，禁止修改与执行命令',
    Icon: Eye,
  },
  workspace: {
    description: '可在工作区沙箱内读写文件并运行受限命令',
    Icon: ShieldCheck,
  },
  full: {
    description: '不经沙箱限制，直接访问本机路径并执行命令',
    badge: '高权限',
    Icon: ShieldAlert,
  },
};

function localPermissionChoice(engine: TerminalRecord['engine'], choice: NonNullable<AcpSnapshot['permission']>['choices'][number]) {
  const { value, name, description } = choice;
  if (fullAccessModes[engine].includes(value)) return {
    value, name: '完全访问', level: 'full' as const, badge: '高权限',
    description: '自动允许常规工具操作，跳过逐项审批',
  };
  const labels: Record<string, [string, string]> = {
    default: ['默认审批', '按引擎的权限规则，在需要时请求批准'],
    'read-only': ['只读', '修改文件或访问网络时请求批准'],
    'workspace-write': ['工作区访问', '允许工作区内编辑，访问其他路径或网络时请求批准'],
    acceptEdits: ['接受编辑', '自动接受工作区内的文件编辑'],
    'accept-edits': ['接受编辑', '自动接受工作区内的文件编辑'],
    plan: ['计划模式', '先制定计划，再确认执行'],
    auto: ['自动审批', '由引擎评估工具操作并决定是否请求批准'],
    agent: ['自动审批', '由 Codex 审查操作，并在需要时请求批准'],
  };
  const label = Object.hasOwn(labels, value) ? labels[value] : undefined;
  return { value, name: label?.[0] ?? name, description: label?.[1] ?? description,
    level: value === 'default' || value === 'plan' || value === 'read-only' ? 'read-only' as const : 'workspace' as const,
    badge: undefined };
}
import { attachmentSources, workspaceDropPaths } from './attachment-sources';
import { ChatDraftEntry } from './chat-drafts';
import { useCapabilityPicker } from './capability-picker';
import { ComposerEditor, ComposerSend, ComposerStop } from './chat-composer';
import { ComposerModelBar, Picker } from './composer-controls';
import { EngineMark } from './codex-mark';
import { DraftFileCard } from './draft-file-card';
import { Avatar, IconButton, Modal } from './ui';
import {
  detectMentionTrigger,
  editDraftText,
  insertedRange,
  replaceDraftRange,
  resolveDraftAgent,
  splitDraftMentions,
  type DraftAgentMention,
} from './acp-draft-mentions';
import { WorktreeDirectory, useWorktreePlan } from './worktree-directory';
import './acp-tasks.css';

type MentionOption =
  | ReturnType<typeof chatDelegationTargets>[number]
  | {
      kind: 'agent';
      key: string;
      name: string;
      agent: AcpAgent;
      statusLabel: string;
      statusTone: 'working' | 'idle' | 'offline';
      searchText: string;
    }
  | {
      kind: 'create';
      key: string;
      name: string;
      engine: WorkEngine;
      remote: boolean;
      detail: string;
      searchText: string;
    };

function agentEngineLabel(engine: WorkEngine, remote?: boolean) {
  return remote ? `远程 ${workEngines[engine].name} ACP api` : workEngines[engine].name;
}

const newAgentOptions = [...engineIds, 'remote' as const].map(type => {
  const remote = type === 'remote';
  const engine = remote ? 'antigravity' : type;
  const name = remote ? `新建${agentEngineLabel(engine, true)} 桌面端` : `新建 ${workEngines[engine].name} 桌面端`;
  const detail = remote ? '发送时创建，使用当前意心 Ai 密钥' : '发送时在当前项目创建';
  return { kind: 'create' as const, key: 'new:' + type, engine, remote, name, detail,
    searchText: `${name} ${workEngines[engine].name} ${workEngines[engine].command} ${remote ? 'acpapi 反重力' : ''} 创建 桌面端 ${detail}`.toLowerCase() };
});

function DelegateDirectory({ workspace, option, add, close }: {
  workspace: string;
  option: Extract<MentionOption, { kind: 'create' }>;
  add: (worktree?: { name?: string }) => void;
  close: () => void;
}) {
  const [worktree, setWorktree] = useState(false);
  const [name, setName] = useState<string>();
  const { plan, candidate } = useWorktreePlan(workspace, name);
  const blocked = worktree && (!candidate || !!candidate.error);
  return (
    <Modal title={option.name} className="delegate-directory-modal" onClose={close}>
      <form className="workbench-form" onSubmit={e => {
        e.preventDefault();
        if (!blocked) add(worktree ? { name } : undefined);
      }}>
        <div className="delegate-directory-intro">
          <span className="delegate-directory-icon" aria-hidden="true">
            <EngineMark engine={option.engine} size={17} />
          </span>
          <div className="delegate-directory-copy">
            <strong>配置委派执行目录</strong>
            <small>{option.detail}，选择同项目共享目录或新建独立 Worktree</small>
          </div>
        </div>
        <WorktreeDirectory
          workspace={workspace}
          worktree={worktree}
          name={name}
          plan={plan}
          candidate={candidate}
          autoName
          onMode={setWorktree}
          onName={value => setName(value || undefined)}
        />
        <div className="delegate-directory-actions">
          <button type="button" onClick={close}>取消</button>
          <button className="primary" disabled={blocked}>插入委派目标</button>
        </div>
      </form>
    </Modal>
  );
}

export function AcpComposer({
  pluginKey,
  visible,
  record,
  view,
  state,
  draftEntry,
  report,
  configured,
  sent,
}: {
  pluginKey: string;
  visible: boolean;
  record: TerminalRecord;
  view?: AcpSnapshot;
  state: Snapshot;
  draftEntry: ChatDraftEntry;
  report: (s: string) => void;
  configured: (options: AcpSnapshot['options']) => void;
  sent: () => void;
}) {
  const { id } = record;
  const { provider } = state;
  const { draft, sending } = useSyncExternalStore(draftEntry.subscribe, draftEntry.read);
  const [importing, setImporting] = useState(false);
  const [changingPermission, setChangingPermission] = useState(false);
  const config = useAcpConfiguration(view?.options, async (configId, value) => {
    const result = await window.yispace.call<Pick<AcpSnapshot, 'options'>>('terminal.acp.configure', {
      id, configId, value, optionsOnly: true,
    });
    if (mounted.current) configured(result.options);
    return result.options;
  }, message => { if (mounted.current) report(message); });
  const importingRef = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const [backdropWidth, setBackdropWidth] = useState<number>();
  const [agents, setAgents] = useState<AcpAgent[]>([]);
  const [mention, setMention] = useState<{ start: number; end: number; query: string; index: number }>();
  const mentionRef = useRef(mention);
  const compositionStart = useRef(0);
  function updateMention(next?: { start: number; end: number; query: string; index: number }) {
    mentionRef.current = next;
    setMention(next);
  }
  function closeMention() {
    updateMention(undefined);
  }
  const capabilities = useCapabilityPicker(draftEntry, input, { terminalId: id }, pluginKey, {
    visible: visible && !record.target,
    skillsOnly: !!record.remoteEndpoint,
    workspace: record.workspace,
    remotePermission: record.remotePermission ?? DEFAULT_REMOTE_PERMISSION,
    onOpen: closeMention,
  });
  const [pickerTab, setPickerTab] = useState<'create' | 'existing' | 'contacts' | 'chats'>('create');
  const [manualPickerTab, setManualPickerTab] = useState(false);
  const [configureTarget, setConfigureTarget] = useState<{
    option: Extract<MentionOption, { kind: 'create' }>; start: number; end: number;
  }>();
  const [creatingTarget, setCreatingTarget] = useState<DraftAgentMention>();
  const creatingAgent = !!creatingTarget;
  useEffect(() => {
    if (record.remoteEndpoint || record.target) return;
    let alive = true;
    const refresh = () => void window.yispace.call<AcpAgent[]>('terminal.tasks.agents', { id }).then(value => {
      if (alive) setAgents(value);
    }).catch(() => {});
    refresh();
    const off = window.yispace.onChanged(refresh);
    const offWork = window.yispace.onWorkUpdate((_id, config) => { if (!config) refresh(); });
    return () => { alive = false; off(); offWork(); };
  }, [id, record.remoteEndpoint]);
  const mentionQuery = mention?.query.trim().toLowerCase() ?? '';
  const existingOptions: MentionOption[] = agents
    .map((agent) => {
      const statusLabel = agent.working ? '执行中' : agent.connected ? '空闲' : '未连接';
      const statusTone: 'working' | 'idle' | 'offline' = agent.working
        ? 'working'
        : agent.connected
          ? 'idle'
          : 'offline';
      const engineName = agentEngineLabel(agent.engine, agent.remote);
      return {
        kind: 'agent' as const,
        key: agent.id,
        name: agent.name,
        agent,
        statusLabel,
        statusTone,
        searchText: `${agent.name} ${engineName} ${workEngines[agent.engine].command} ${agent.model ?? ''} ${statusLabel}`.toLowerCase(),
      };
    })
    .filter((option) => !mentionQuery || option.searchText.includes(mentionQuery));
  const createOptions = newAgentOptions.filter(option => !mentionQuery || option.searchText.includes(mentionQuery));
  const chatTargets = useMemo(() => mention ? chatDelegationTargets(state) : [], [!!mention, state.agents, state.conversations]);
  const chatOptions = chatTargets.filter(option =>
    `${option.name} ${option.detail} ${option.kind === 'contact' ? '联系人 通讯录' : option.kind === 'group' ? '群聊' : '私聊'}`
      .toLowerCase().includes(mentionQuery));
  const contacts = chatOptions.filter(option => option.kind === 'contact');
  const chats = chatOptions.filter(option => option.kind !== 'contact');
  const tabCounts = {
    create: createOptions.length,
    existing: existingOptions.length,
    contacts: contacts.length,
    chats: chats.length,
  };
  const effectiveTab: 'create' | 'existing' | 'contacts' | 'chats' =
    mentionQuery && !manualPickerTab && tabCounts[pickerTab] === 0
      ? (['create', 'existing', 'contacts', 'chats'] as const).find((key) => tabCounts[key] > 0) ?? pickerTab
      : pickerTab;
  const visibleExisting = effectiveTab === 'existing' ? existingOptions : [];
  const visibleChats = effectiveTab === 'contacts' ? contacts : effectiveTab === 'chats' ? chats : [];
  const visibleCreate = effectiveTab === 'create' ? createOptions : [];
  const existingCount = visibleExisting.length + visibleChats.length;
  const mentionOptions: MentionOption[] = [...visibleExisting, ...visibleChats, ...visibleCreate];
  const activeMentionIndex = mention
    ? Math.min(mention.index, Math.max(0, mentionOptions.length - 1))
    : 0;
  useEffect(() => {
    setPickerTab('create');
    setManualPickerTab(false);
  }, [!!mention]);
  useLayoutEffect(() => {
    const picker = pickerRef.current;
    const composer = picker?.parentElement;
    const workspace = picker?.closest('.acp-workspace');
    if (!picker || !composer || !workspace) return;
    const fit = () => {
      const bounds = workspace.getBoundingClientRect();
      const anchor = composer.getBoundingClientRect();
      const available = anchor.top - bounds.top - 16;
      const height = Math.min(460, bounds.height - 16, Math.max(240, available));
      picker.style.maxHeight = `${height}px`;
      picker.style.bottom = `${anchor.height + 8 - Math.max(0, height - available)}px`;
      picker.classList.toggle('is-short', height < 390);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(composer);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [!!mention]);
  useEffect(() => {
    if (!mention) return;
    const active = pickerRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    active?.scrollIntoView({ block: 'nearest' });
  }, [mention?.query, activeMentionIndex, !!mention, pickerTab]);
  function detectMention(text: string, caret: number, inserted: string) {
    if (record.remoteEndpoint || record.target) return;
    const boundStarts = new Set(draftEntry.read().draft.agentMentions.map((ref) => ref.start));
    const hasMatch = (query: string) => {
      const lower = query.trim().toLowerCase();
      if (!lower) return true;
      return (
        newAgentOptions.some((option) => option.searchText.includes(lower)) ||
        agents.some((agent) =>
          `${agent.name} ${agentEngineLabel(agent.engine, agent.remote)} ${workEngines[agent.engine].command} ${agent.model ?? ''}`
            .toLowerCase()
            .includes(lower),
        ) ||
        chatDelegationTargets(state).some((option) =>
          `${option.name} ${option.detail} ${option.kind === 'contact' ? '联系人 通讯录' : option.kind === 'group' ? '群聊' : '私聊'}`
            .toLowerCase()
            .includes(lower),
        )
      );
    };
    const match = detectMentionTrigger(text, caret, inserted, mentionRef.current?.start, boundStarts, hasMatch, true);
    if (match) {
      if (!mentionRef.current) capabilities.close();
      const prev = mentionRef.current;
      updateMention(
        prev && prev.start === match.start && prev.end === match.end && prev.query === match.query
          ? prev
          : { start: match.start, end: match.end, query: match.query, index: 0 },
      );
    } else {
      closeMention();
    }
  }
  function insertTarget(option: MentionOption, start: number, end: number, worktree?: { name?: string }) {
    const current = draftEntry.read().draft;
    const pending = option.kind === 'create' ? { engine: option.engine, remote: option.remote, worktree } : undefined;
    const key = pending ? crypto.randomUUID() : option.key;
    const suffix = option.kind === 'group' ? '〔群聊〕' : option.kind === 'direct' ? '〔私聊〕' : '';
    const base = '@' + option.name + (worktree ? '〔' + (worktree.name ?? 'Worktree') + '〕' : suffix);
    let label = base;
    let ordinal = 1;
    while (current.agentMentions.some(ref => ref.key !== key && ref.label === label)) label = base + '·' + (++ordinal);
    const value = label + ' ';
    const edit = replaceDraftRange(current.text, current.agentMentions, start, end, value, current.capabilityMentions);
    edit.agentMentions.push({ key, start, label, pending });
    edit.agentMentions.sort((a, b) => a.start - b.start);
    draftEntry.edit(edit);
    closeMention();
    setConfigureTarget(undefined);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(start + value.length, start + value.length);
    });
  }
  function selectAgent(option: MentionOption) {
    if (!mention) return;
    const { start, end } = mention;
    if (option.kind === 'create') {
      setConfigureTarget({ option, start, end });
      closeMention();
    } else insertTarget(option, start, end);
  }
  const syncBackdropScroll = () => {
    const textarea = input.current;
    const backdrop = backdropRef.current;
    if (!textarea || !backdrop) return;
    backdrop.scrollTop = textarea.scrollTop;
    backdrop.scrollLeft = textarea.scrollLeft;
  };
  useLayoutEffect(() => {
    const textarea = input.current;
    if (!textarea) return;
    const resize = () => {
      const maxHeight = Math.min(360, Math.max(80, Math.floor(window.innerHeight * 0.42)));
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(textarea.scrollHeight, maxHeight)}px`;
      textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
      setBackdropWidth(textarea.clientWidth);
      syncBackdropScroll();
    };
    resize();
    let width = textarea.parentElement?.getBoundingClientRect().width ?? 0;
    const observer = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect.width ?? width;
      if (nextWidth === width) return;
      width = nextWidth;
      resize();
    });
    if (textarea.parentElement) observer.observe(textarea.parentElement);
    window.addEventListener('resize', resize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, [draft.text, draft.agentMentions.length, draft.capabilityMentions.length]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const used = view?.usage;
  const percent = used ? (used.size > 0 ? Math.max(0, Math.round((used.used * 100) / used.size)) : 0) : undefined;
  const clampedPercent = Math.min(percent ?? 0, 100);
  const usageTone =
    percent === undefined
      ? 'unknown'
      : percent >= 90
        ? 'critical'
        : percent >= 70
          ? 'warn'
          : percent === 0
            ? 'empty'
            : 'normal';
  const permissionTitle = record.remoteEndpoint ? '会话权限' : '审批行为';
  const permissionChoices = record.remoteEndpoint
    ? remotePermissions.map(value => ({ value, name: remotePermissionLabels[value], level: value, ...permissionMeta[value] }))
    : view?.permission?.choices.map(choice => localPermissionChoice(record.engine, choice)) ?? [];
  const selectedMode = record.remoteEndpoint ? record.remotePermission ?? DEFAULT_REMOTE_PERMISSION : view?.permission?.value;
  const currentPermission = permissionChoices.find(choice => choice.value === selectedMode);
  const CurrentPermissionIcon = permissionMeta[currentPermission?.level ?? 'read-only'].Icon;
  const disabled = !view?.connected || sending || importing || changingPermission || creatingAgent;
  const hasDraft = !!draft.text.trim() || draft.attachments.length > 0;
  const queueing = !!view?.working || !!view?.queued.length;
  function insert(text: string) {
    const { text: current, agentMentions, capabilityMentions } = draftEntry.read().draft;
    const a = input.current?.selectionStart ?? current.length,
      b = input.current?.selectionEnd ?? a;
    draftEntry.edit(replaceDraftRange(current, agentMentions, a, b, text, capabilityMentions));
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(a + text.length, a + text.length);
    });
  }
  async function attach(load: (remaining: number) => Promise<Attachment[]>) {
    if (importingRef.current || sending) return;
    importingRef.current = true;
    setImporting(true);
    try {
      const remaining = 10 - draftEntry.read().draft.attachments.length;
      const added = await load(remaining);
      const files = draftEntry.read().draft.attachments;
      if (files.length + added.length > 10) throw new Error('一条消息最多 10 个附件');
      if (added.length) draftEntry.edit({ attachments: [...files, ...added] });
    } catch (e) {
      if (mounted.current) report(String(e));
    } finally {
      importingRef.current = false;
      if (mounted.current) setImporting(false);
    }
  }
  function fromFiles(files: File[]) {
    return attach(async (remaining) => {
      if (files.length > remaining) throw new Error('一条消息最多 10 个附件');
      return window.yispace.call('attachment.import', await attachmentSources(files));
    });
  }
  async function send() {
    if (disabled || capabilities.restoring || !hasDraft || !draftEntry.beginSend()) return;
    let accepted = false;
    let submitted = draft;
    try {
      if (!await config.flush()) return;
      for (const ref of draft.agentMentions) {
        if (!ref.pending) continue;
        if (mounted.current) setCreatingTarget(ref);
        const target = await window.yispace.call<TerminalRecord>('terminal.tasks.createAgent', {
          id, input: ref.pending,
        });
        // Keep successful creations in the draft if a later creation or submission fails.
        const resolved = resolveDraftAgent(submitted.text, submitted.agentMentions, ref.key, target, submitted.capabilityMentions);
        const current = draftEntry.read().draft;
        if (current === submitted) {
          draftEntry.edit(resolved);
          submitted = draftEntry.read().draft;
        } else {
          if (current.agentMentions.some(item => item.key === ref.key))
            draftEntry.edit(resolveDraftAgent(current.text, current.agentMentions, ref.key, target, current.capabilityMentions));
          submitted = { ...submitted, ...resolved };
        }
      }
      const inlineCapabilities = capabilities.inlineFor(submitted.capabilityMentions);
      await window.yispace.call('terminal.acp.send', {
        id,
        capabilityIds: capabilities.ids,
        ...(inlineCapabilities?.length && { inlineCapabilities }),
        text: submitted.text,
        attachments: draft.attachments.map((f) => f.id),
        inlineMentions: submitted.agentMentions.map(({ key, start, label }) => ({ id: key, start, label })),
      });
      if (record.remoteEndpoint) {
        trackLearning('agy_remote_send', ['agy_remote_create']);
      } else {
        trackLearning(
          'codex_desktop_send',
          record.engine === 'codex' ? ['project_create', 'codex_desktop_create'] : undefined,
        );
      }
      accepted = true;
      closeMention();
      capabilities.close();
      if (mounted.current) {
        if (!queueing) sent();
        input.current?.focus();
      }
    } catch (e) {
      if (mounted.current) report(String(e));
    } finally {
      if (mounted.current) setCreatingTarget(undefined);
      draftEntry.finishSend(submitted, accepted);
      if (!accepted && mounted.current) capabilities.refresh();
    }
  }
  const model = view?.options?.find((option) => option.kind === 'model');
  const effort = view?.options?.find((option) => option.kind === 'effort');
  const codex = record.engine === 'codex';
  const effortChoices = codex && effort?.choices.length && !effort.choices.some(choice => choice.value === 'default')
    ? [...effort.choices, { value: 'default', name: '模型默认' }]
    : effort?.choices.length ? effort.choices : codex ? undefined : [];
  const modelId = config.pending.model ?? model?.value ?? record.acpModel;
  const reasoning = config.pending.effort ?? (codex && record.acpReasoningEffort === 'default' ? 'default'
    : effort?.value || record.acpReasoningEffort || 'default');
  function configure(kind: AcpOption['kind'], value: string | null) {
    if (!value || disabled || queueing || value === (kind === 'model' ? modelId : reasoning)) return;
    config.choose(kind, value);
  }
  return (
    <div
      className="composer desktop-composer"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          const paths = workspaceDropPaths(e.dataTransfer);
          if (paths.length) {
            const text = draftEntry.read().draft.text;
            const before = text.slice(0, input.current?.selectionStart ?? text.length);
            const prefix = /\S$/.test(before) ? ' ' : '';
            insert(prefix + paths.map(path => /\s/.test(path) ? `"${path}"` : path).join(' ') + ' ');
          } else {
            const text = e.dataTransfer.getData('text/plain');
            if (text) insert(text);
          }
        } catch (error) {
          report(String(error));
        }
      }}
      onPaste={(e) => {
        if (e.clipboardData.files.length) {
          e.preventDefault();
          void fromFiles(Array.from(e.clipboardData.files));
        } else if (!e.clipboardData.getData('text/plain')) {
          e.preventDefault();
          void attach(async (remaining) => {
            const clip = await window.yispace.call<{ text?: string; attachments: Attachment[] }>(
              'attachment.clipboard',
              { remaining },
            );
            if (clip.text) insert(clip.text);
            return clip.attachments;
          });
        }
      }}
    >
      {!!view?.queued.length && (() => {
        const showResume = !!view.queuePaused && !view.working;
        return (
          <div
            className={`acp-queue${view.queuePaused ? ' is-paused' : ''}${showResume ? ' has-resume' : ''}`}
            aria-label="指令队列"
            role="group"
          >
            <details className="acp-queue-disclosure">
              <summary className="acp-queue-summary">
                <ChevronRight size={13} className="acp-queue-chevron" aria-hidden="true" />
                <i className="acp-queue-dot" aria-hidden="true" />
                {view.queuePaused ? '已暂停' : '待执行'} · {view.queued.length} 条指令
              </summary>
              <ol className="acp-queue-list">
                {view.queued.map((item, index) => {
                  const preview = acpInputText(item.text);
                  const sendingNow = view.sendingNowId === item.id;
                  return (
                    <li key={item.id} className={sendingNow ? 'is-sending' : undefined}>
                      <div className="acp-queue-item">
                        <em className="acp-queue-index" aria-hidden="true">{index + 1}</em>
                        <span className="acp-queue-text" title={preview}>{preview}</span>
                        <button
                          type="button"
                          className="acp-queue-send-now"
                          disabled={!view.connected || !!view.sendingNowId}
                          title={view.working ? '打断当前回合并立即发送这条指令' : '立即发送这条指令'}
                          onClick={() => void window.yispace
                            .call('terminal.acp.sendQueuedNow', { id, promptId: item.id })
                            .catch((e) => report(String(e)))}
                        >
                          {sendingNow ? (
                            <Loader2 size={11} className="spin" aria-hidden="true" />
                          ) : (
                            <Zap size={11} aria-hidden="true" />
                          )}
                          {sendingNow ? '正在打断…' : '立即发送'}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </details>
            <div className="acp-queue-actions">
              {showResume && (
                <button
                  type="button"
                  className="acp-queue-btn is-resume"
                  disabled={!view.connected}
                  onClick={() => void window.yispace.call('terminal.acp.resumeQueue', id).catch((e) => report(String(e)))}
                >
                  <Play size={11} aria-hidden="true" />
                  继续队列
                </button>
              )}
              <button
                type="button"
                className="acp-queue-btn is-clear"
                onClick={() => void window.yispace.call('terminal.acp.clearQueue', id).catch((e) => report(String(e)))}
              >
                <Trash2 size={11} aria-hidden="true" />
                清空队列
              </button>
            </div>
          </div>
        );
      })()}
      {!!draft.attachments.length && (
        <div className="draft-files">
          {draft.attachments.map((file) => (
            <DraftFileCard
              key={file.id}
              attachment={file}
              act={window.yispace.call}
              remove={() =>
                draftEntry.edit({ attachments: draft.attachments.filter((f) => f.id !== file.id) })
              }
            />
          ))}
        </div>
      )}
      {creatingTarget && <div className="acp-mention-creating" role="status">
        <Loader2 size={12} className="spin" aria-hidden="true" />
        {creatingTarget.pending?.worktree ? '正在准备 Worktree 和执行者' : '正在创建执行者'} · {creatingTarget.label}
      </div>}
      {configureTarget && <DelegateDirectory workspace={record.workspace} option={configureTarget.option}
        close={() => { setConfigureTarget(undefined); input.current?.focus(); }}
        add={worktree => insertTarget(configureTarget.option, configureTarget.start, configureTarget.end, worktree)} />}
      {mention && (
        <div
          ref={pickerRef}
          className="acp-agent-picker"
          role="listbox"
          aria-label="选择委派 Agent"
          id={`acp-agents-${id}`}
        >
          <div className="acp-agent-picker-header">
            <div className="acp-agent-picker-title">
              <AtSign size={13} aria-hidden="true" />
              <strong>选择委派目标</strong>
              {mention.query.trim() && <span className="acp-agent-query-pill">{mention.query.trim()}</span>}
            </div>
            <div className="acp-agent-picker-hints" aria-hidden="true">
              <kbd>↑↓</kbd>
              <kbd>↵</kbd>
              <kbd>Esc</kbd>
            </div>
          </div>
            <div className="acp-agent-picker-tabs" role="group" aria-label="筛选委派列表">
              {([
                ['create', '新建桌面端', createOptions.length],
                ['existing', '当前项目', existingOptions.length],
                ['contacts', '通讯录', contacts.length],
                ['chats', '聊天会话', chats.length],
              ] as const).map(([tabKey, label, count]) => (
                <button
                  key={tabKey}
                  type="button"
                  aria-pressed={effectiveTab === tabKey}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setPickerTab(tabKey);
                    setManualPickerTab(true);
                    setMention({ ...mention, index: 0 });
                  }}
                >
                  <span>{label}</span>
                  <small>{count}</small>
                </button>
              ))}
            </div>
          <div className="acp-agent-picker-sections">
            {existingCount > 0 && (
              <div className="acp-agent-picker-existing is-expanded">
                {!!visibleExisting.length && <div className="acp-agent-group">
                  <div className="acp-agent-group-label">
                    <span>当前项目会话</span>
                    <small>{visibleExisting.length}</small>
                  </div>
                  {visibleExisting.map((option, index) => {
                    if (option.kind !== 'agent') return null;
                    const { agent } = option;
                    const selected = activeMentionIndex === index;
                    const picked = draft.agentMentions.some(ref => ref.key === agent.id);
                    return (
                      <button
                        type="button"
                        role="option"
                        id={`acp-agent-${option.key}`}
                        aria-selected={selected}
                        className={`acp-agent-option${selected ? ' selected' : ''}${picked ? ' is-picked' : ''}`}
                        key={option.key}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setMention({ ...mention, index })}
                        onClick={() => void selectAgent(option)}
                      >
                        <span className="acp-agent-option-icon" aria-hidden="true">
                          <EngineMark engine={agent.engine} size={15} />
                          <span className={`acp-agent-dot is-${option.statusTone}`} />
                        </span>
                        <span className="acp-agent-option-body">
                          <span className="acp-agent-option-title">
                            <strong>{option.name}</strong>
                            <span className={`acp-agent-state tone-${option.statusTone}`}>
                              {option.statusLabel}
                            </span>
                            {agent.queued > 0 && (
                              <span className="acp-agent-queue-pill">排队 {agent.queued}</span>
                            )}
                          </span>
                          <small>
                            {agentEngineLabel(agent.engine, agent.remote)}
                            {agent.model ? ` · ${agent.model}` : ''}
                          </small>
                        </span>
                        {picked && (
                          <span className="acp-agent-picked-mark" aria-hidden="true">
                            <Check size={13} />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>}
                {!!visibleChats.length && <div className="acp-agent-group">
                  <div className="acp-agent-group-label">
                    <span>{effectiveTab === 'contacts' ? '联系人私聊' : effectiveTab === 'chats' ? '已有会话' : '聊天与通讯录'}</span>
                    <small>在聊天中发布任务，结果自动回报</small>
                  </div>
                  {visibleChats.map((option, offset) => {
                    const index = visibleExisting.length + offset;
                    const selected = activeMentionIndex === index;
                    const picked = draft.agentMentions.some(ref => ref.key === option.key);
                    return (
                      <button type="button" role="option" key={option.key} id={`acp-agent-${option.key}`}
                        aria-selected={selected} title={option.detail}
                        className={`acp-agent-option${selected ? ' selected' : ''}${picked ? ' is-picked' : ''}`}
                        onMouseDown={event => event.preventDefault()}
                        onMouseEnter={() => setMention({ ...mention, index })}
                        onClick={() => selectAgent(option)}>
                        <Avatar value={option.avatar} size={30} />
                        <span className="acp-agent-option-body">
                          <span className="acp-agent-option-title">
                            <strong>{option.name}</strong>
                            <span className="acp-agent-state tone-idle">
                              {option.kind === 'contact' ? '联系人' : option.kind === 'group' ? '群聊' : '私聊'}
                            </span>
                          </span>
                          <small>{option.detail}</small>
                        </span>
                        {picked && <Check size={13} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>}
              </div>
            )}
            {!!visibleCreate.length && (() => {
              const compact = existingCount > 0;
              return (
                <div className={`acp-agent-picker-create${compact ? ' is-pinned' : ''}`}>
                  <div className="acp-agent-group">
                    <div className="acp-agent-group-label">
                      <span>新建协作桌面端</span>
                      <small>不切换当前会话</small>
                    </div>
                    {visibleCreate.map((option, offset) => {
                      if (option.kind !== 'create') return null;
                      const index = existingCount + offset;
                      const selected = activeMentionIndex === index;
                      return (
                        <button
                          type="button"
                          role="option"
                          id={`acp-agent-${option.key}`}
                          aria-selected={selected}
                          title={compact ? option.detail : undefined}
                          className={`acp-agent-option is-create${compact ? ' is-compact' : ''}${selected ? ' selected' : ''}`}
                          key={option.key}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() => setMention({ ...mention, index })}
                          onClick={() => void selectAgent(option)}
                        >
                          <span className="acp-agent-option-icon is-create" aria-hidden="true">
                            <EngineMark engine={option.engine} size={compact ? 13 : 15} />
                          </span>
                          <span className="acp-agent-option-body">
                            <span className="acp-agent-option-title">
                              <strong>{option.name}</strong>
                            </span>
                            {!compact && <small>{option.detail}</small>}
                          </span>
                          <Plus size={14} className="acp-agent-create-plus" aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}
            {!mentionOptions.length && (
              <div className="acp-agent-empty">
                <AtSign size={18} aria-hidden="true" />
                <p>没有匹配的委派目标</p>
                <small>更换关键词或切换分类</small>
              </div>
            )}
          </div>
        </div>
      )}
      {(() => {
        const mentionSegments =
          draft.agentMentions.length || draft.capabilityMentions.length
            ? splitDraftMentions(draft.text, draft.agentMentions, draft.capabilityMentions)
            : [];
        const hasInlineMentions = mentionSegments.some((segment) => segment.kind !== 'text');
        return (
          <>{capabilities.content}<ComposerEditor
            ref={input}
            preview={false}
            highlighted={hasInlineMentions}
            backdrop={hasInlineMentions ? (
              <div ref={backdropRef} className="acp-composer-backdrop" aria-hidden="true">
                <div
                  className="acp-composer-backdrop-content"
                  style={backdropWidth ? { width: backdropWidth } : undefined}
                >
                  {mentionSegments.map((segment, index) => {
                    if (segment.kind === 'text') return <span key={index}>{segment.text}</span>;
                    if (segment.kind === 'capability') {
                      const { ref } = segment;
                      return (
                        <mark
                          key={`cap-${ref.key}-${ref.start}`}
                          className={`acp-draft-mention is-capability${ref.kind ? ` is-${ref.kind}` : ''}`}
                        >
                          {ref.label}
                        </mark>
                      );
                    }
                    const { ref } = segment;
                    const agent = !ref.pending ? agents.find(item => item.id === ref.key) : undefined;
                    const tone = ref.key.startsWith('contact:') || ref.key.startsWith('conversation:')
                      ? 'is-chat'
                      : ref.pending?.worktree
                        ? 'is-worktree'
                        : ref.pending?.remote || agent?.remote
                          ? 'is-remote'
                          : ref.pending ? 'is-new' : 'is-agent';
                    return (
                      <mark key={`${ref.key}-${ref.start}`} className={`acp-draft-mention ${tone}`}>
                        {ref.label}
                      </mark>
                    );
                  })}
                  {draft.text.endsWith('\n') && '\u200b'}
                </div>
              </div>
            ) : undefined}
            send={() => void send()}
            aria-label="ACP 编程指令"
            placeholder={record.target ? '描述要在 SSH 服务器上执行的工作…' : record.remoteEndpoint ? '描述修改，或添加图片和文件…' : '输入 @ 委派给桌面端、联系人或聊天会话…'}
            value={draft.text}
            aria-expanded={!!mention || capabilities.open}
            aria-controls={mention ? `acp-agents-${id}` : undefined}
            aria-activedescendant={mention && mentionOptions[activeMentionIndex] ? `acp-agent-${mentionOptions[activeMentionIndex].key}` : undefined}
            onScroll={syncBackdropScroll}
            onChange={(e) => {
              const caret = e.target.selectionStart;
              const inserted = (e.nativeEvent as InputEvent).data ?? insertedRange(draft.text, e.target.value, caret).inserted;
              draftEntry.edit(editDraftText(draft.text, e.target.value, draft.agentMentions, caret, draft.capabilityMentions));
              const event = e.nativeEvent as InputEvent;
              if (event.inputType?.startsWith('insertFromPaste')) {
                capabilities.close();
                closeMention();
              } else if (!event.isComposing) {
                if (!record.target) capabilities.detect(e.target.value, caret, inserted);
                detectMention(e.target.value, caret, inserted);
              }
            }}
            onCompositionStart={(e) => {
              compositionStart.current = e.currentTarget.selectionStart;
            }}
            onCompositionEnd={(e) => {
              const { value, selectionStart } = e.currentTarget;
              const inserted = e.data || value.slice(compositionStart.current, selectionStart);
              if (!record.target) capabilities.detect(value, selectionStart, inserted);
              detectMention(value, selectionStart, inserted);
            }}
            onClick={() => { capabilities.close(); closeMention(); }}
            onBlur={() => { capabilities.close(); closeMention(); }}
            onKeyDown={(event) => {
              if (capabilities.handle(event)) return;
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) closeMention();
              if (!mention && (event.key === 'Backspace' || event.key === 'Delete') && (draft.agentMentions.length || draft.capabilityMentions.length)) {
                const start = event.currentTarget.selectionStart;
                const end = event.currentTarget.selectionEnd;
                if (start === end) {
                  const targetRef = [...draft.agentMentions, ...draft.capabilityMentions].find((ref) =>
                    start === (event.key === 'Backspace' ? ref.start + ref.label.length : ref.start),
                  );
                  if (targetRef) {
                    event.preventDefault();
                    const next = replaceDraftRange(
                      draft.text,
                      draft.agentMentions,
                      targetRef.start,
                      targetRef.start + targetRef.label.length,
                      '',
                      draft.capabilityMentions,
                    );
                    draftEntry.edit(next);
                    requestAnimationFrame(() => {
                      input.current?.focus();
                      input.current?.setSelectionRange(targetRef.start, targetRef.start);
                    });
                    return;
                  }
                }
              }
              if (!mention) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                closeMention();
              }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (!mentionOptions.length) return;
                updateMention({
                  ...mention,
                  index:
                    (activeMentionIndex + (event.key === 'ArrowDown' ? 1 : -1) + mentionOptions.length) %
                    mentionOptions.length,
                });
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault();
                const option = mentionOptions[activeMentionIndex];
                if (option) void selectAgent(option);
              }
            }}
          /></>
        );
      })()}
      <div className="composer-bottom">
        <div className="composer-bottom-left">
          <IconButton
            title="添加图片或文件"
            disabled={importing || sending || draft.attachments.length >= 10}
            onClick={() => void attach((remaining) => window.yispace.call('attachment.pick', { remaining }))}
          >
            <Paperclip size={17} />
          </IconButton>
          {!record.remoteEndpoint && !record.target && (
            <button
              type="button"
              aria-label="选择协作 Agent"
              title={mention ? '关闭协作 Agent 列表' : '选择协作 Agent（或输入 @）'}
              aria-pressed={!!mention}
              className={`icon-button acp-mention-trigger${mention ? ' active' : ''}${draft.agentMentions.length ? ' has-mentions' : ''}`}
              disabled={disabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (mention) {
                  closeMention();
                  input.current?.focus();
                  return;
                }
                capabilities.close();
                const caret = input.current?.selectionStart ?? draft.text.length;
                input.current?.focus();
                updateMention({ start: caret, end: input.current?.selectionEnd ?? caret, query: '', index: 0 });
              }}
            >
              <AtSign size={17} />
              {draft.agentMentions.length > 0 && (
                <span className="acp-mention-trigger-badge" aria-hidden="true">
                  {draft.agentMentions.length}
                </span>
              )}
            </button>
          )}
          {!record.target && capabilities.trigger}
          {currentPermission && (
            <Picker
              label={`${permissionTitle}：${currentPermission.name}`}
              caption={<span>{currentPermission.name}</span>}
              icon={<CurrentPermissionIcon size={13} />}
              appearance={`permission-trigger level-${currentPermission.level}`}
              panelClass="permission-picker"
              disabled={sending || changingPermission || queueing || (!record.remoteEndpoint && !view?.connected)}
            >
              {(close) => (
                <>
                  <div className="permission-picker-header">
                    <strong>{permissionTitle}</strong>
                    <small>{record.remoteEndpoint ? '本地工具访问范围' : workEngines[record.engine].name}</small>
                  </div>
                  <div className="permission-option-list">
                    {permissionChoices.map(({ value: permission, level, name, description, badge }) => {
                      const active = permission === selectedMode;
                      const Icon = permissionMeta[level].Icon;
                      return (
                        <button
                          key={permission}
                          type="button"
                          className={`permission-option level-${level}`}
                          aria-label={name}
                          aria-pressed={active}
                          onClick={async () => {
                            close();
                            if (active) return;
                            setChangingPermission(true);
                            try {
                              await window.yispace.call('terminal.acp.permission', { id, permission });
                            } catch (error) {
                              if (mounted.current) report(String(error));
                            } finally {
                              if (mounted.current) setChangingPermission(false);
                            }
                          }}
                        >
                          <span className="permission-option-icon" aria-hidden="true">
                            <Icon size={13} />
                          </span>
                          <span className="permission-option-body" aria-hidden="true">
                            <span className="permission-option-title">
                              <strong>{name}</strong>
                              {badge && <span className="permission-badge">{badge}</span>}
                            </span>
                            {description && <small>{description}</small>}
                          </span>
                          {active && <Check size={14} className="permission-option-check" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </Picker>
          )}
        </div>
        <Picker
          label="查看上下文用量"
          openOnHover
          appearance={`context-trigger tone-${usageTone}`}
          showChevron={false}
          panelClass="context-details"
          caption={
            <span className="acp-usage">
              <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
                <circle
                  className="usage-ring-track"
                  cx="10"
                  cy="10"
                  r="7.5"
                  fill="none"
                  strokeWidth="2.4"
                />
                {clampedPercent > 0 && (
                  <circle
                    className="usage-ring-progress"
                    cx="10"
                    cy="10"
                    r="7.5"
                    fill="none"
                    strokeWidth="2.4"
                    pathLength="100"
                    strokeDasharray={`${clampedPercent} 100`}
                    transform="rotate(-90 10 10)"
                  />
                )}
              </svg>
            </span>
          }
        >
          {() => (
            <div className={`context-details-body tone-${usageTone}`}>
              <div className="context-details-header">
                <strong>上下文用量</strong>
                <span className="context-status-pill">
                  {percent === undefined ? '待上报' : `${percent}%`}
                </span>
              </div>
              <div className="context-meter" aria-hidden="true">
                {percent !== undefined ? (
                  <div className="context-meter-fill" style={{ width: `${clampedPercent}%` }} />
                ) : (
                  <div className="context-meter-pending" />
                )}
              </div>
              {used ? (
                <dl>
                  <dt>已使用</dt>
                  <dd>{used.used.toLocaleString()} tokens（{percent}%）</dd>
                  <dt>上下文上限</dt>
                  <dd>{used.size.toLocaleString()} tokens</dd>
                  <dt>剩余可用</dt>
                  <dd>{Math.max(0, used.size - used.used).toLocaleString()} tokens</dd>
                </dl>
              ) : (
                <div className="context-empty-note">
                  <p>等待适配器报告用量</p>
                  <small>发送消息并收到响应后，会自动显示当前上下文占用。</small>
                </div>
              )}
            </div>
          )}
        </Picker>
        <ComposerModelBar
          provider={provider}
          acpProtocol={record.remoteEndpoint ? 'AntigravityAcp' : workEngines[record.engine].protocol}
          toolModels={model?.choices}
          effortChoices={effortChoices}
          collapsible={false}
          model={modelId}
          effort={reasoning}
          disabled={disabled || queueing}
          onModel={(value) => void configure('model', value)}
          onEffort={(value) => void configure('effort', value)}
        />
        {(view?.working || view?.lastTurnStatus === 'waiting') && !hasDraft ? (
          <ComposerStop
            label={view.working ? '停止' : '停止等待'}
            title={view.working ? '停止生成' : '停止等待回报，不取消执行者任务'}
            onClick={() =>
              void window.yispace.call('terminal.acp.cancel', id).catch((e) => report(String(e)))
            }
          />
        ) : (
          <ComposerSend
            label={queueing ? '排队' : '发送'}
            title={queueing ? '加入指令队列' : '发送指令'}
            disabled={disabled || capabilities.restoring || !hasDraft}
            onClick={() => void send()}
          />
        )}
      </div>
    </div>
  );
}
