import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AcpComposer } from './acp-composer';
import { AcpQuestionCard } from './acp-question-card';
import { chatTimestamp } from '../shared/chat-turns';
import { useI18n } from './i18n';
import { waitingForAcpAnswer } from '../shared/workbench';
import { inlineAgentParts, parseAcpInput, type AcpAgentReference } from '../shared/acp-tasks';
import { missingCapabilityNames, type InlineCapability } from '../shared/capabilities';
import { CapabilityTabIcon } from './capability-picker';
import { AcpFloatingActions, useAcpContentWidth } from './acp-floating-actions';
import { ModeTransition } from './work-mode-transition';
import { ChatDraftEntry } from './chat-drafts';
import { selectionKey } from './session-capabilities';
import { acpTranscriptMarkdown } from './acp-transcript-markdown';
import type { AcpEnvironment, AcpSnapshot, TerminalRecord } from '../shared/workbench';
import { InstallProgress, ManualInstall, type Installation } from './cli-install';
import { MessageMarkdown } from './message-markdown';
import remarkGfm from 'remark-gfm';
import {
  SquareTerminal,
  Brain,
  ListChecks,
  MessageSquareText,
  ChevronRight,
  ChevronDown,
  GitCompareArrows,
  ListTodo,
  CornerDownLeft,
  Pencil,
} from 'lucide-react';
import { CopyableCode, CopyButton, HighlightedCode } from './copy-button';
import { ToolOutput } from './tool-output';
import type { Snapshot } from '../shared/types';
import type { WorkDocumentRequest } from './workspace-diff';
import type { AcpEntry, AcpImage, AcpTurnResult } from '../shared/workbench';
import { ConversationImage, Modal } from './ui';
import './work-acp.css';
import { antigravityInstallUrl, workEngines, workInstallArgs, type WorkEngine } from '../shared/work-engines';
import { AcpTag, EngineMark } from './codex-mark';
import { SessionMark } from './ssh-ui';

const ACP_BLOCK_WINDOW_INITIAL = 40;
const ACP_BLOCK_WINDOW_STEP = 40;

const AcpMarkdown = memo(function AcpMarkdown({ text, answer }: { text: string; answer?: boolean }) {
  return <MessageMarkdown remarkPlugins={[remarkGfm]} components={{ pre: answer ? CopyableCode : HighlightedCode }}>
    {text}
  </MessageMarkdown>;
});

const operationStates: Record<string, string> = {
  pending: '等待中',
  in_progress: '执行中',
  completed: '已完成',
  failed: '失败',
};
type Inspect = (request: WorkDocumentRequest) => void;

function InlineImage({ owner, image }: { owner: string; image: AcpImage }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let alive = true;
    void window.yispace.call<string>('terminal.acp.image', { id: owner, imageId: image.id })
      .then((value) => { if (alive) setSrc(value); })
      .catch(() => { if (alive) setSrc(undefined); });
    return () => { alive = false; };
  }, [owner, image.id]);
  return src ? (
    <ConversationImage src={src} name={image.name} onError={() => setSrc(undefined)} />
  ) : <span>{image.name}</span>;
}

function entryImages(owner: string, entry: AcpEntry) {
  return entry.images?.map((image) => <InlineImage key={image.id} owner={owner} image={image} />);
}

function renderAcpInlineBody(
  body: string,
  agents: AcpAgentReference[] = [],
  capabilities: InlineCapability[] = [],
) {
  const tokens: (
    | { kind: 'agent'; start: number; label: string; agent: AcpAgentReference }
    | { kind: 'capability'; start: number; label: string; capability: InlineCapability }
  )[] = [];
  for (const agent of agents) {
    if (agent.start !== undefined && agent.label) {
      tokens.push({ kind: 'agent', start: agent.start, label: agent.label, agent });
    }
  }
  for (const capability of capabilities) {
    tokens.push({ kind: 'capability', start: capability.start, label: capability.label, capability });
  }
  tokens.sort((left, right) => left.start - right.start);
  const parts: (string | (typeof tokens)[number])[] = [];
  let cursor = 0;
  for (const token of tokens) {
    if (token.start < cursor || !body.startsWith(token.label, token.start)) continue;
    if (token.start > cursor) parts.push(body.slice(cursor, token.start));
    parts.push(token);
    cursor = token.start + token.label.length;
  }
  if (!parts.length) return undefined;
  if (cursor < body.length) parts.push(body.slice(cursor));
  return (
    <div className="acp-user-body">
      {parts.map((part, index) =>
        typeof part === 'string' ? (
          part
        ) : part.kind === 'agent' ? (
          <span className="acp-user-mention-pill" key={index} title={part.agent.name}>
            {part.agent.engine && part.agent.engine in workEngines && <EngineMark engine={part.agent.engine} size={12} />}
            {part.agent.kind && <MessageSquareText size={12} />}
            {part.label}
          </span>
        ) : (
          <span
            className={`acp-user-mention-pill is-capability${part.capability.kind ? ` is-${part.capability.kind}` : ''}`}
            key={index}
            title={part.label}
          >
            {part.capability.kind && <CapabilityTabIcon kind={part.capability.kind} size={12} />}
            {part.label}
          </span>
        ),
      )}
    </div>
  );
}

function AcpUserContent({ entry }: { entry: AcpEntry }) {
  const parsed = parseAcpInput(entry.text);
  const extraCapabilities = missingCapabilityNames(entry.capabilityNames, entry.inlineCapabilities);
  const capBadges = !!extraCapabilities.length && (
    <div className="acp-user-mentions">
      {extraCapabilities.map((name, index) => (
        <span className="acp-user-mention-pill is-capability" key={`cap-${name}-${index}`}>
          <span>${name}</span>
        </span>
      ))}
    </div>
  );
  if (parsed.kind === 'references') {
    const hasInlineAgents = !!inlineAgentParts(parsed.body, parsed.agents);
    const bodyNode = hasInlineAgents
      ? renderAcpInlineBody(parsed.body, parsed.agents, entry.inlineCapabilities)
      : entry.inlineCapabilities?.length
        ? renderAcpInlineBody(parsed.body, [], entry.inlineCapabilities)
        : undefined;
    if (hasInlineAgents && bodyNode && !capBadges) return bodyNode;
    return (
      <div className="acp-user-structured">
        {capBadges}
        {!hasInlineAgents && (
          <div className="acp-user-mentions">
            {parsed.agents.map((agent, index) => (
              <span className="acp-user-mention-pill" key={agent.id ?? `${agent.name}-${index}`}>
                {agent.engine && agent.engine in workEngines && (
                  <span className="acp-user-mention-icon" aria-hidden="true">
                    <EngineMark engine={agent.engine} size={12} />
                  </span>
                )}
                <span>@{agent.name}</span>
              </span>
            ))}
          </div>
        )}
        {bodyNode ?? (parsed.body && <div className="acp-user-body">{parsed.body}</div>)}
      </div>
    );
  }
  if (parsed.kind === 'task') {
    return (
      <div className="acp-user-structured acp-user-card is-task">
        <div className="acp-user-card-head">
          <span className="acp-user-card-tag">
            <ListTodo size={12} aria-hidden="true" />
            委派任务
          </span>
          <strong>{parsed.title}</strong>
        </div>
        {parsed.body && <div className="acp-user-body">{parsed.body}</div>}
      </div>
    );
  }
  if (parsed.kind === 'result') {
    const body = parsed.body.replace(/^\n+/, '');
    return (
      <div className="acp-user-structured acp-user-card is-result">
        <div className="acp-user-card-head">
          <span className="acp-user-card-tag">
            <CornerDownLeft size={12} aria-hidden="true" />
            任务回报
          </span>
          <strong>{parsed.title}</strong>
          <span className="acp-user-card-status">{parsed.status}</span>
        </div>
        {body && <div className="acp-user-body">{body}</div>}
      </div>
    );
  }
  const inlineBody = entry.inlineCapabilities?.length
    ? renderAcpInlineBody(parsed.text, [], entry.inlineCapabilities)
    : undefined;
  if (capBadges) {
    return (
      <div className="acp-user-structured">
        {capBadges}
        {inlineBody ?? (parsed.text && <div className="acp-user-body">{parsed.text}</div>)}
      </div>
    );
  }
  return inlineBody ?? <>{parsed.text}</>;
}

function previewText(entry: AcpEntry, text = entry.text) {
  return text.trim() || entry.images?.map((image) => image.name).join('、') || '';
}

function Operation({ entry, inspect, owner }: { entry: AcpEntry; inspect: Inspect; owner: string }) {
  const tool = entry.kind === 'tool';
  const assistant = entry.kind === 'assistant';
  const Icon = tool ? SquareTerminal : assistant ? MessageSquareText : ListChecks;
  const title = entry.title || (tool ? '工具调用' : assistant ? '过程消息' : '工作计划');
  const output = [entry.text, entry.output !== entry.text && entry.output].filter(Boolean).join('\n');
  const caption = (
    <>
      <Icon size={15} />
      <span className={assistant ? 'operation-preview-label' : undefined} title={title}>{title}</span>
      {assistant && <span className="operation-preview">{previewText(entry, output)}</span>}
      {entry.status && (
        <small data-state={entry.status}>{operationStates[entry.status] ?? entry.status}</small>
      )}
    </>
  );
  const paths = [...new Set(entry.edits?.map((edit) => edit.path))];
  const files = paths.map((path) => (
    <button
      className="acp-edit-link"
      key={path}
      title={'对比 ' + path}
      onClick={() =>
        inspect({
          source: 'edit',
          title: path,
          path,
          operationId: entry.id,
          edits: entry.edits?.filter((e) => e.path === path),
        })
      }
    >
      <GitCompareArrows size={14} />
      <span>{path}</span>
      <small>查看对比</small>
    </button>
  ));
  return (
    <>
      {output.trim() || entry.images?.length ? (
        <details className="acp-operation">
          <summary className="acp-operation-row">
            {caption}
            <ChevronRight className="operation-chevron" size={13} />
          </summary>
          <div className={assistant ? 'acp-process-message' : undefined}>
            {entryImages(owner, entry)}
            {tool ? (
              output && <ToolOutput text={output} />
            ) : (
              <AcpMarkdown text={output} />
            )}
          </div>
        </details>
      ) : (
        <div className="acp-operation acp-operation-row">{caption}</div>
      )}
      {files}
    </>
  );
}

function ThoughtGroup({ entries, owner }: { entries: AcpEntry[]; owner: string }) {
  return (
    <details className="acp-operation acp-thought-group">
      <summary className="acp-operation-row">
        <Brain size={15} />
        <span className="operation-preview-label">思考过程</span>
        <span className="operation-preview">{entries.map((entry) => previewText(entry)).filter(Boolean).join(' · ')}</span>
        <small>{entries.length} 条</small>
        <ChevronRight className="operation-chevron" size={13} />
      </summary>
      <div className="acp-thought-lines">
        {entries.map((entry) => (
          <div className="acp-thought-line" key={entry.id}>
            {entryImages(owner, entry)}
            <AcpMarkdown text={entry.text} />
          </div>
        ))}
      </div>
    </details>
  );
}

type MessageBlock =
  | { message: AcpEntry; copyable?: boolean }
  | { operations: AcpEntry[]; currentTurn: boolean; outcome?: AcpTurnResult['status'] }
  | { error: string; promptId: string };
function messageBlocks(entries: AcpEntry[]): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  let lastUser = -1;
  for (let i = entries.length - 1; i >= 0; i--)
    if (entries[i].kind === 'user') {
      lastUser = i;
      break;
    }
  let turnUser: AcpEntry | undefined;
  let turnUserIndex = -1;
  let turnEntries: AcpEntry[] = [];
  const finishTurn = () => {
    if (turnUser) blocks.push({ message: turnUser });
    const result = turnUser?.turnResult;

    let lastActivity = -1;
    for (let i = 0; i < turnEntries.length; i++)
      if (turnEntries[i].kind !== 'assistant') lastActivity = i;
    let finalAssistant = -1;
    for (let i = lastActivity + 1; i < turnEntries.length; i++)
      if (turnEntries[i].kind === 'assistant') finalAssistant = i;

    if (lastActivity < 0) {
      turnEntries.forEach((message, index) =>
        blocks.push({ message, copyable: index === turnEntries.length - 1 }),
      );
    } else {
      const activity = turnEntries.filter((_, index) => index !== finalAssistant);
      if (activity.length)
        blocks.push({ operations: activity, currentTurn: turnUserIndex === lastUser, outcome: result?.status });
      if (finalAssistant >= 0)
        blocks.push({ message: turnEntries[finalAssistant], copyable: true });
    }
    if (turnUser && result?.status === 'failed') blocks.push({ error: result.reason, promptId: turnUser.id });
  };
  for (const [index, entry] of entries.entries()) {
    if (entry.kind !== 'user') {
      turnEntries.push(entry);
      continue;
    }
    finishTurn();
    turnUser = entry;
    turnUserIndex = index;
    turnEntries = [];
  }
  finishTurn();
  return blocks;
}

function elapsedLabel(durationMs: number) {
  const totalSeconds = Math.floor(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}小时 ${String(minutes).padStart(2, '0')}分 ${String(seconds).padStart(2, '0')}秒`;
  if (minutes) return `${minutes}分 ${String(seconds).padStart(2, '0')}秒`;
  return `${seconds}秒`;
}

function WorkingIndicator({ view, tool }: { view: AcpSnapshot; tool: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!view.working) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [view.working]);
  const elapsed = view.turnDurationMs ?? Math.max(0, now - (view.turnStartedAt ?? now));
  const outcome = view.lastTurnStatus;
  const label = outcome === 'waiting' ? '等待委派回报' : outcome === 'failed' ? '意外终止' : outcome === 'cancelled' ? '已取消' : '已完成';
  return (
    <div className="acp-working-indicator" data-state={view.working ? 'working' : outcome} role="status">
      {view.working ? (
        <>
          <span className="acp-working-indicator__status-dot" aria-hidden="true" />
          <span className="acp-working-indicator__label">{tool} {waitingForAcpAnswer(view) ? '等待你回答' : view.approvals?.length ? '等待审批' : '正在工作中'}</span>
        </>
      ) : <span>{tool} {label}，</span>}
      <small className="acp-turn-time" aria-live="off">本轮用时 {elapsedLabel(elapsed)}</small>
      {view.working && (
        <span className="acp-working-indicator__dots" aria-hidden="true">
          {[0, 1, 2].map((index) => <span key={index} style={{ animationDelay: index * 160 + 'ms' }} />)}
        </span>
      )}
    </div>
  );
}

function OperationBatch({
  owner,
  entries,
  running,
  outcome,
  inspect,
}: {
  owner: string;
  entries: AcpEntry[];
  running: boolean;
  outcome?: AcpTurnResult['status'];
  inspect: Inspect;
}) {
  const [expanded, setExpanded] = useState(running);
  const title = running ? '思考与执行中' : outcome === 'failed' ? '思考与执行失败'
    : outcome === 'cancelled' ? '思考与执行已取消' : '思考与执行已完成';
  const rows: (AcpEntry | AcpEntry[])[] = [];
  for (const entry of entries) {
    const previous = rows.at(-1);
    if (entry.kind !== 'thought') rows.push(entry);
    else if (Array.isArray(previous)) previous.push(entry);
    else rows.push([entry]);
  }
  return (
    <section className="acp-batch" data-state={running ? 'working' : outcome}>
      <button
        className="batch-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <Brain size={14} />
        <span>{title}</span>
        <small>{entries.length} 条</small>
        <ChevronRight className={expanded ? 'turned' : ''} size={14} />
      </button>
      {expanded && (
        <div className="batch-items">
          {rows.map((row) =>
            Array.isArray(row) ? (
              <ThoughtGroup key={row[0].id} entries={row} owner={owner} />
            ) : (
              <Operation key={row.id} entry={row} inspect={inspect} owner={owner} />
            ),
          )}
        </div>
      )}
    </section>
  );
}

export function AcpSetup({
  initial,
  engine = 'codex',
  ready,
  close,
}: {
  initial: AcpEnvironment;
  engine?: WorkEngine;
  ready: () => void;
  close: () => void;
}) {
  const [env, setEnv] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [installation, setInstallation] = useState<Installation>();
  const [error, setError] = useState('');
  async function check(part?: 'cli' | 'adapter') {
    setBusy(true);
    setError('');
    if (part) setInstallation({ startedAt: performance.now(), complete: false });
    try {
      const next = await window.yispace.call<AcpEnvironment>(
        part ? 'terminal.acp.install' : 'terminal.acp.check',
        part ? { engine, part } : engine,
      );
      setEnv(next);
      if (next.cli && next.adapter) ready();
      else if (part && !next[part])
        setError('安装已结束，仍未检测到可运行的命令。请检查安装路径后重新检测。');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      setInstallation(undefined);
    }
  }
  return (
    <Modal
      title={'配置 ' + workEngines[engine].name + ' ACP 环境'}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="workbench-form">
        {workEngines[engine].protocol === 'native' ? <section>
          <p>Antigravity CLI 内置 ACP。请按官方指南安装或更新，然后在终端运行 agy 完成登录。</p>
          <button onClick={() => void window.yispace.call('link.open', antigravityInstallUrl)}>打开安装指南</button>
        </section> : (['cli', 'adapter'] as const).map((part) => (
          <section key={part}>
            <div className="acp-setup-row">
              <strong>{workEngines[engine].name} {part === 'cli' ? 'CLI' : 'ACP'}</strong>
              {env[part] ? (
                <small>
                  已就绪
                  {part === 'cli'
                    ? env.cliVersion ? ` · v${env.cliVersion}` : ''
                    : env.adapterVersion ? ` · v${env.adapterVersion}` : ''}
                </small>
              ) : (
                <button disabled={busy || !env.npm} onClick={() => void check(part)}>
                  安装
                </button>
              )}
            </div>
            {!env[part] && <ManualInstall args={workInstallArgs(engine, part)!} failed={!!error} />}
          </section>
        ))}
        {workEngines[engine].cliPackage && !env.npm && (
          <p>
            请先安装 Node.js LTS（包含 npm）。
            <button onClick={() => void window.yispace.call('link.open', 'https://nodejs.org/en/download')}>
              下载 Node.js
            </button>
          </p>
        )}
        {installation && <InstallProgress installation={installation} label="命令行工具" />}
        {error && <p role="alert">{error}</p>}
        <button disabled={busy} onClick={() => void check()}>
          重新检测
        </button>
      </div>
    </Modal>
  );
}

export function AcpWorkspace({
  visible,
  sshOffline,
  position,
  record,
  reconnect,
  report,
  drafts,
  state,
  inspect,
  onEditPrompt,
}: {
  visible: boolean;
  sshOffline: boolean;
  position: { acp?: number };
  state: Snapshot;
  inspect: Inspect;
  record: TerminalRecord;
  reconnect: number;
  report: (text: string) => void;
  drafts: Map<string, ChatDraftEntry>;
  onEditPrompt: (text: string) => void | Promise<void>;
}) {
  const { t, formatTime } = useI18n();
  const [view, setView] = useState<AcpSnapshot>();
  const [setup, setSetup] = useState<AcpEnvironment>();
  const [opening, setOpening] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [clearedThrough, setClearedThrough] = useState<string>();
  const [sessionAction, setSessionAction] = useState<'new' | 'export'>();
  const [contentWidth, setContentWidth] = useAcpContentWidth();
  const [showTurnNavigation, setShowTurnNavigation] = useState(false);
  const [editingPrompt, setEditingPrompt] = useState<{ id: string; text: string }>();
  const [savingEditPrompt, setSavingEditPrompt] = useState(false);
  const [visibleBlockCount, setVisibleBlockCount] = useState(ACP_BLOCK_WINDOW_INITIAL);
  const entries = view?.entries ?? [];
  const boundary = clearedThrough ? entries.findIndex(item => item.id === clearedThrough) : -1;
  const visibleEntries = useMemo(() => boundary < 0 ? entries : entries.slice(boundary + 1), [entries, boundary]);
  const userTurns = useMemo(() => visibleEntries.filter(item => item.kind === 'user'), [visibleEntries]);
  const blocks = useMemo(() => messageBlocks(visibleEntries), [visibleEntries]);
  const hiddenBlockCount = Math.max(0, blocks.length - visibleBlockCount);
  const renderedBlocks = useMemo(
    () => (hiddenBlockCount > 0 ? blocks.slice(hiddenBlockCount) : blocks),
    [blocks, hiddenBlockCount],
  );
  const prependAnchor = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const pendingScrollTarget = useRef<string | undefined>(undefined);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const dirtyWhileHidden = useRef(false);
  const refreshStateRef = useRef<() => void>(() => {});
  const pluginKey = selectionKey(state, { terminalId: record.id }, record.remoteCredentialRevision);
  const [entry] = useState(() => {
    const existing = drafts.get(record.id) ?? new ChatDraftEntry();
    drafts.set(record.id, existing);
    return existing;
  });
  const scroll = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const column = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  function isAtBottom(element: HTMLDivElement) {
    return element.scrollHeight - element.scrollTop - element.clientHeight < 64;
  }
  const loadEarlierBlocks = useCallback((step = ACP_BLOCK_WINDOW_STEP) => {
    const el = scroll.current;
    if (el) prependAnchor.current = { scrollHeight: el.scrollHeight, scrollTop: el.scrollTop };
    pinned.current = false;
    setVisibleBlockCount((count) => count + step);
  }, []);
  function followLatest() {
    pinned.current = true;
    position.acp = undefined;
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    setAtBottom(true);
  }
  async function runSessionAction(action: 'new' | 'export') {
    setSessionAction(action);
    try {
      if (action === 'new') await window.yispace.call('terminal.acp.newChat', record.id);
      else await window.yispace.call('terminal.acp.exportMarkdown', {
        id: record.id, markdown: acpTranscriptMarkdown(record, visibleEntries),
      });
    } catch (error) {
      report(String(error));
    } finally {
      setSessionAction(undefined);
    }
  }
  function scrollToBottom() {
    const element = scroll.current;
    if (!element) return;
    element.scrollTo({
      top: element.scrollHeight,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }
  useEffect(() => {
    let alive = true,
      revision = 0,
      stateInFlight = false,
      stateAgain = false;
    const read = async (open = false) => {
      const version = ++revision;
      try {
        const result = await window.yispace.call<AcpSnapshot>(
          open ? 'terminal.acp.open' : 'terminal.acp.state',
          record.id,
        );
        if (alive && version === revision)
          setView(
            (previous) =>
              result ?? (previous && { ...previous, connected: false, working: false, approvals: [], queued: [], queuePaused: false }),
          );
      } catch (e) {
        if (!alive) return;
        report(String(e));
        if (open && !record.remoteEndpoint && !record.target) {
          const env = await window.yispace.call<AcpEnvironment>('terminal.acp.check', record.engine).catch(() => undefined);
          if (alive && env && (!env.cli || !env.adapter)) setSetup(env);
        }
      } finally {
        if (open && alive) setOpening(false);
      }
    };
    const refreshState = () => {
      if (stateInFlight) {
        stateAgain = true;
        return;
      }
      stateInFlight = true;
      void (async () => {
        try {
          do {
            stateAgain = false;
            await read(false);
          } while (alive && stateAgain);
        } finally {
          stateInFlight = false;
        }
      })();
    };
    refreshStateRef.current = refreshState;
    dirtyWhileHidden.current = false;
    setOpening(!sshOffline);
    const off = window.yispace.onWorkUpdate((id, config) => {
      if (id !== record.id) return;
      if (config) {
        setView(previous => previous && { ...previous, ...config });
        return;
      }
      if (!visibleRef.current) {
        dirtyWhileHidden.current = true;
        return;
      }
      refreshState();
    });
    if (sshOffline) void read();
    else if (record.remoteEndpoint) void read().then(() => { if (alive) void read(true); });
    else void read(true);
    return () => {
      alive = false;
      refreshStateRef.current = () => {};
      off();
    };
  }, [record.id, record.engine, attempt, reconnect]);
  useEffect(() => {
    if (visible && dirtyWhileHidden.current) {
      dirtyWhileHidden.current = false;
      refreshStateRef.current();
    }
  }, [visible]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element || !visible || !view?.connected) return;
    pinned.current = position.acp === undefined;
    element.scrollTop = position.acp ?? element.scrollHeight;
    setAtBottom(isAtBottom(element));
    // Images, replayed messages and a resized composer can change the bottom after the first layout.
    const observer = new ResizeObserver(() => {
      if (pinned.current && element.clientHeight) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    observer.observe(column.current!);
    return () => observer.disconnect();
  }, [visible, view?.connected, position]);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    if (prependAnchor.current) {
      const anchor = prependAnchor.current;
      prependAnchor.current = null;
      el.scrollTop = anchor.scrollTop + (el.scrollHeight - anchor.scrollHeight);
      return;
    }
    if (pendingScrollTarget.current) {
      const target = document.getElementById(pendingScrollTarget.current);
      if (target) {
        pendingScrollTarget.current = undefined;
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return;
      }
    }
    if (visible && pinned.current) el.scrollTop = el.scrollHeight;
  }, [visible, renderedBlocks, view?.working]);
  return (
    <section className="acp-workspace" data-content-width={contentWidth} aria-label={workEngines[record.engine].name + ' ACP 工作区'}>
      <div className="acp-transcript-wrap">
        <AcpFloatingActions
          sessionAction={sessionAction}
          canClear={!!visibleEntries.length && !opening && !view?.working}
          canExport={!!visibleEntries.length && !sessionAction}
          contentWidth={contentWidth}
          onNewChat={() => void runSessionAction('new')}
          onClear={() => {
            setClearedThrough(entries.at(-1)?.id);
            setVisibleBlockCount(ACP_BLOCK_WINDOW_INITIAL);
            followLatest();
          }}
          onExport={() => void runSessionAction('export')}
          onContentWidthChange={setContentWidth}
        />
        {!!userTurns.length && (
          <>
            <button
              className="acp-turn-nav-toggle"
              aria-expanded={showTurnNavigation}
              onClick={() => setShowTurnNavigation(value => !value)}
            >
              <ListChecks size={15} />
              对话导航
              <small>{userTurns.length}</small>
            </button>
            {showTurnNavigation && (
              <nav className="acp-turn-nav" aria-label="对话回合导航">
                <strong>跳转到输入</strong>
                {userTurns.map((turn, index) => (
                  <button
                    key={turn.id}
                    title={turn.createdAt ? chatTimestamp(turn.createdAt) : undefined}
                    onClick={() => {
                      const targetId = `acp-message-${turn.id}`;
                      const existing = document.getElementById(targetId);
                      if (existing) {
                        existing.scrollIntoView({
                          block: 'center',
                          behavior: 'smooth',
                        });
                      } else {
                        const blockIndex = blocks.findIndex(
                          (block) => 'message' in block && block.message.id === turn.id,
                        );
                        if (blockIndex >= 0) {
                          pinned.current = false;
                          pendingScrollTarget.current = targetId;
                          setVisibleBlockCount((count) => Math.max(count, blocks.length - blockIndex + 4));
                        }
                      }
                      setShowTurnNavigation(false);
                    }}
                  >
                    <small>{index + 1}</small>
                    <span>{turn.text.replace(/\s+/g, ' ').trim() || '附件输入'}</span>
                  </button>
                ))}
              </nav>
            )}
          </>
        )}
        {opening && !view?.connected && (!record.remoteEndpoint || !view?.entries.length) && <ModeTransition to="acp" phase="connect" tool={workEngines[record.engine].name} />}
        <div
          className="acp-transcript"
          ref={scroll}
          onScroll={(e) => {
            if (!visible || !view?.connected || !e.currentTarget.clientHeight) return;
            const el = e.currentTarget;
            if (hiddenBlockCount > 0 && el.scrollTop < 120 && !prependAnchor.current) {
              loadEarlierBlocks();
            }
            const atEnd = isAtBottom(el);
            position.acp = atEnd ? undefined : el.scrollTop;
            setAtBottom(atEnd);
            pinned.current = atEnd;
          }}
        >
          <div className="acp-column" ref={column}>
          {((!opening && !view?.connected && !record.remoteEndpoint) ||
            (!visibleEntries.length && (view?.connected || !opening))) && (
            <div className="acp-welcome">
              <div className="mode-card-heading">
                <SessionMark record={record} size={28} />
                <AcpTag remote={!!record.remoteEndpoint} />
              </div>
              <h2>{view?.connected ? (boundary >= 0 ? '已清屏' : '在这个工作区开始编程') : 'ACP 未连接'}</h2>
              <p>{boundary >= 0 ? '继续发送消息会沿用本次对话的上下文。' : record.target ? record.name : record.workspace}</p>
            </div>
          )}
          {hiddenBlockCount > 0 && (
            <div className="acp-earlier-bar">
              <button type="button" className="acp-earlier-button" onClick={() => loadEarlierBlocks()}>
                加载更早记录（还有 {hiddenBlockCount} 段）
              </button>
            </div>
          )}
          {renderedBlocks.map((block) => {
            if ('error' in block) return (
              <p key={'error:' + block.promptId} role="alert" className="workbench-error acp-request-error">
                {block.error}
              </p>
            );
            if ('operations' in block) {
              const running = !!view?.working && block.currentTurn;
              return (
                <OperationBatch
                  key={block.operations[0].id + String(running)}
                  owner={record.id}
                  entries={block.operations}
                  running={running}
                  outcome={block.outcome}
                  inspect={inspect}
                />
              );
            }
            const entry = block.message;
            const hasUnsupportedEditAttachments = !!entry.images?.length || entry.text.includes('📎 ');
            return entry.kind === 'assistant' ? (
              <article key={entry.id} className="acp-answer">
                <AcpMarkdown text={entry.text} answer />
                {entryImages(record.id, entry)}
                {block.copyable && (
                  <div className="acp-answer-actions">
                    <CopyButton value={entry.text} label={t('common.copyAnswer')} />
                    {Boolean(entry.createdAt) && (
                      <time
                        dateTime={new Date(entry.createdAt!).toISOString()}
                        title={chatTimestamp(entry.createdAt!)}
                      >
                        {formatTime(entry.createdAt!)}
                      </time>
                    )}
                  </div>
                )}
              </article>
            ) : (
              <div key={entry.id} id={`acp-message-${entry.id}`} className="acp-user-message">
                {editingPrompt?.id === entry.id ? (
                  <div className="acp-user-edit-form">
                    <textarea
                      autoFocus
                      aria-label="编辑用户输入"
                      disabled={savingEditPrompt}
                      value={editingPrompt.text}
                      onChange={event => setEditingPrompt({ ...editingPrompt, text: event.target.value })}
                    />
                    <p>修订内容会放入新会话，旧会话保留；新会话不会继承旧上下文。</p>
                    <div>
                      <button type="button" onClick={() => setEditingPrompt(undefined)}>取消</button>
                      <button
                        type="button"
                        className="primary"
                        disabled={savingEditPrompt || !editingPrompt.text.trim()}
                        onClick={() => {
                          setSavingEditPrompt(true);
                          void Promise.resolve(onEditPrompt(editingPrompt.text))
                            .then(() => setEditingPrompt(undefined))
                            .catch(error => report(String(error)))
                            .finally(() => setSavingEditPrompt(false));
                        }}
                      >
                        {savingEditPrompt ? '正在打开' : '在新会话中继续'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="acp-user-actions">
                      {Boolean(entry.createdAt) && (
                        <time
                          dateTime={new Date(entry.createdAt!).toISOString()}
                          title={chatTimestamp(entry.createdAt!)}
                        >
                          {formatTime(entry.createdAt!)}
                        </time>
                      )}
                      <CopyButton value={entry.text} label={t('common.copyInput')} />
                      <button
                        type="button"
                        className="acp-user-edit-button"
                        title={hasUnsupportedEditAttachments ? t('common.editPromptUnsupported') : t('common.editPromptHint')}
                        aria-label={t('common.editPromptHint')}
                        disabled={!!view?.working || hasUnsupportedEditAttachments}
                        onClick={() => setEditingPrompt({ id: entry.id, text: entry.text })}
                      >
                        <Pencil size={13} />
                        <span>{t('common.edit')}</span>
                      </button>
                    </div>
                    <div className="acp-user"><AcpUserContent entry={entry} />{entryImages(record.id, entry)}</div>
                  </>
                )}
              </div>
            );
          })}
          {view?.questions?.map(form => (
            <AcpQuestionCard key={form.id} sessionId={record.id} form={form} working={view.working} />
          ))}
          {view?.approvals?.map(request => (
            <section className="acp-permission" key={request.id} aria-label="待审批操作">
              <strong>{request.title}</strong>
              {request.detail && <pre>{request.detail}</pre>}
              <div>
                {request.options.map(option => (
                  <button key={option.optionId} type="button" onClick={() => {
                    void window.yispace.call('terminal.acp.approve', {
                      id: record.id, requestId: request.id, optionId: option.optionId,
                    }).catch(error => report(String(error)));
                  }}>{option.name}</button>
                ))}
              </div>
            </section>
          ))}
          {view && (view.working || (visibleEntries.length > 0 && view.turnDurationMs !== undefined)) && <WorkingIndicator view={view} tool={workEngines[record.engine].name} />}
          {view?.error && !sshOffline && (
            <p role="alert" className="workbench-error">
              {view.error}
            </p>
          )}
          </div>
        </div>
        {!atBottom && (
          <button className="acp-scroll-bottom" aria-label="滚动到底部" onClick={scrollToBottom}>
            <ChevronDown size={16} />
            滚动到底部
          </button>
        )}
      </div>
      {setup && (
        <AcpSetup
          initial={setup}
          engine={record.engine}
          close={() => setSetup(undefined)}
          ready={() => {
            setSetup(undefined);
            report('');
            setAttempt(n => n + 1);
          }}
        />
      )}
      <div className="acp-compose acp-column">
        <AcpComposer
          key={pluginKey}
          pluginKey={pluginKey}
          visible={visible}
          draftEntry={entry}
          record={record}
          view={view}
          state={state}
          configured={options => setView(previous => previous && { ...previous, options })}
          report={report}
          sent={followLatest}
        />
      </div>
    </section>
  );
}
