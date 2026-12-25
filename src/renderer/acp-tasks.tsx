import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  ArrowUpToLine,
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  ListTodo,
  Loader2,
  Maximize2,
  Minimize2,
  PauseCircle,
  Play,
  RotateCcw,
  Send,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { activeAcpTask, acpTaskStatusLabels, type AcpTask, type AcpTaskStatus } from '../shared/acp-tasks';
import type { AcpSnapshot, TerminalRecord } from '../shared/workbench';
import type { Snapshot } from '../shared/types';
import { unreadResultKey } from '../shared/task-center';
import { IconButton, TaskResultBadge } from './ui';
import { EngineMark } from './codex-mark';
import './acp-tasks.css';

function formatRelativeTime(ts: number) {
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 45_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const date = new Date(ts);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

function formatDuration(startedAt?: number, finishedAt?: number) {
  if (!startedAt || !finishedAt || finishedAt < startedAt) return undefined;
  const totalSeconds = Math.max(1, Math.round((finishedAt - startedAt) / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function StatusGlyph({ status, size = 12 }: { status: AcpTaskStatus; size?: number }) {
  switch (status) {
    case 'running':
      return <Loader2 size={size} className="spin" aria-hidden="true" />;
    case 'queued':
      return <Clock size={size} aria-hidden="true" />;
    case 'waiting':
      return <PauseCircle size={size} aria-hidden="true" />;
    case 'needs_review':
      return <Eye size={size} aria-hidden="true" />;
    case 'completed':
      return <CheckCircle2 size={size} aria-hidden="true" />;
    case 'failed':
    case 'interrupted':
      return <AlertCircle size={size} aria-hidden="true" />;
    case 'cancelled':
      return <Ban size={size} aria-hidden="true" />;
  }
}

function CopyMiniButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className={`acp-task-copy${copied ? ' copied' : ''}`}
      title={copied ? '已复制' : label}
      aria-label={copied ? '已复制' : label}
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => setCopied(true)).catch(() => {});
      }}
    >
      {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
      <span>{copied ? '已复制' : '复制'}</span>
    </button>
  );
}

interface TaskLinks {
  state: Snapshot;
  open: (record: TerminalRecord) => void;
  openChat: (id: string) => void;
}

export function AcpTasks({
  record,
  state,
  revision,
  open,
  openChat,
}: TaskLinks & {
  record: TerminalRecord;
  revision: number;
}) {
  const tasks = state.acpTasks.filter(task => task.projectId === record.projectId &&
    (task.creatorId === record.id || task.targetId === record.id))
    .sort((left, right) => left.order - right.order || left.createdAt - right.createdAt);
  const [view, setView] = useState<AcpSnapshot>();
  const [scope, setScope] = useState<'assigned' | 'created'>('assigned');
  const [filter, setFilter] = useState<'all' | 'active' | 'done'>('all');
  const [selected, setSelected] = useState<string>();
  const [detailExpanded, setDetailExpanded] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!selected) return;
    listRef.current?.querySelector<HTMLElement>('.acp-task-row.is-selected')?.scrollIntoView({
      block: 'nearest',
    });
  }, [selected, detailExpanded]);

  useEffect(() => {
    let alive = true,
      version = 0;
    const refresh = async () => {
      const current = ++version;
      try {
        const nextView = await window.yispace.call<AcpSnapshot | undefined>('terminal.acp.state', record.id);
        if (alive && current === version) setView(nextView);
      } catch (err) {
        if (alive) setError(String(err));
      }
    };
    void refresh();
    const offWork = window.yispace.onWorkUpdate((id) => {
      if (id === record.id) void refresh();
    });
    return () => {
      alive = false;
      offWork();
    };
  }, [record.id, revision]);

  const assignedTasks = tasks.filter((item) => item.targetId === record.id);
  const createdTasks = tasks.filter((item) => item.creatorId === record.id);
  const assignedActive = assignedTasks.filter(activeAcpTask).length;
  const createdActive = createdTasks.filter(activeAcpTask).length;
  const scoped = scope === 'assigned' ? assignedTasks : createdTasks;
  const activeCount = scoped.filter(activeAcpTask).length;
  const doneCount = scoped.length - activeCount;
  const visible =
    filter === 'all'
      ? scoped
      : filter === 'active'
        ? scoped.filter(activeAcpTask)
        : scoped.filter((item) => !activeAcpTask(item));

  const task = scoped.find((item) => item.id === selected);
  const findRecord = (id: string) => state.terminals.find((item) => item.id === id);

  const queueRank = (item: AcpTask) =>
    tasks.filter(
      (row) => row.targetId === item.targetId && row.status === 'queued' && row.order <= item.order,
    ).length;

  return (
    <section
      className={`acp-tasks${task ? ' has-detail' : ''}${task && detailExpanded ? ' detail-expanded' : ''}`}
      aria-label="ACP 任务"
    >
      <div className="acp-task-toolbar">
        <div className="acp-task-scopes" role="group" aria-label="任务范围">
          <button
            type="button"
            aria-label="分配给我"
            aria-pressed={scope === 'assigned'}
            onClick={() => {
              setScope('assigned');
              setFilter('all');
              setSelected(undefined);
              setDetailExpanded(false);
            }}
          >
            <span>分配给我</span>
            {assignedTasks.length > 0 && (
              <em className={`acp-scope-count${assignedActive > 0 ? ' is-active' : ''}`} aria-hidden="true">
                {assignedTasks.length}
              </em>
            )}
          </button>
          {!record.remoteEndpoint && <button
            type="button"
            aria-label="我创建的"
            aria-pressed={scope === 'created'}
            onClick={() => {
              setScope('created');
              setFilter('all');
              setSelected(undefined);
              setDetailExpanded(false);
            }}
          >
            <span>我创建的</span>
            {createdTasks.length > 0 && (
              <em className={`acp-scope-count${createdActive > 0 ? ' is-active' : ''}`} aria-hidden="true">
                {createdTasks.length}
              </em>
            )}
          </button>}
        </div>
        {scoped.length > 0 && (
          <div className="acp-task-filters" role="group" aria-label="状态筛选">
            {(
              [
                ['all', '全部', scoped.length],
                ['active', '进行中', activeCount],
                ['done', '已结束', doneCount],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                <span>{label}</span>
                <small aria-hidden="true">{count}</small>
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="acp-task-alert">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{error}</span>
          <button
            type="button"
            className="acp-task-alert-close"
            aria-label="关闭错误提示"
            onClick={() => setError('')}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}

      {view?.queuePaused && scope === 'assigned' && (
        <div className="acp-task-paused">
          <div className="acp-task-paused-info">
            <PauseCircle size={14} aria-hidden="true" />
            <div>
              <strong>输入队列已暂停</strong>
              <small>排队中的任务将等待队列恢复后执行</small>
            </div>
          </div>
          <button
            type="button"
            disabled={view.working || !view.connected}
            onClick={() => {
              void window.yispace
                .call('terminal.acp.resumeQueue', record.id)
                .catch((err) => setError(String(err)));
            }}
          >
            <Play size={12} aria-hidden="true" />
            继续队列
          </button>
        </div>
      )}

      <div className="acp-task-list" ref={listRef}>
        {!scoped.length ? (
          <div className="acp-task-empty">
            <span className="acp-task-empty-icon" aria-hidden="true">
              <ListTodo size={18} />
            </span>
            <strong>{scope === 'assigned' ? '还没有分配给此 Agent 的任务' : '此 Agent 还没有创建任务'}</strong>
            <p>
              {scope === 'assigned'
                ? '当其他 ACP 桌面端向此会话委派任务时，会实时显示在这里。'
                : '输入 @ 选择桌面端、联系人或聊天会话，即可委派任务并自动追踪进度。'}
            </p>
          </div>
        ) : !visible.length ? (
          <div className="acp-task-empty is-compact">
            <strong>当前筛选下暂无任务</strong>
            <button type="button" onClick={() => setFilter('all')}>
              查看全部任务
            </button>
          </div>
        ) : (
          visible.map((item) => {
            const peerId = scope === 'assigned' ? item.creatorId : item.targetId;
            const peer = findRecord(peerId);
            const isSelected = selected === item.id;
            const unread = unreadResultKey(item);
            const rank = !item.chat && item.status === 'queued' ? queueRank(item) : 0;
            return (
              <button
                type="button"
                key={item.id}
                className={`acp-task-row status-${item.status}${isSelected ? ' is-selected' : ''}`}
                aria-pressed={isSelected}
                onClick={() => {
                  setSelected(isSelected ? undefined : item.id);
                  if (!isSelected && unread)
                    void window.yispace.call('task.readResults', [unread]).catch(err => setError(String(err)));
                }}
              >
                <div className="acp-task-row-head">
                  <strong>{item.title}</strong>
                  {unread && <TaskResultBadge count={1} />}
                  <span className={`acp-task-status status-${item.status}`}>
                    <StatusGlyph status={item.status} size={11} />
                    <span>{acpTaskStatusLabels[item.status]}</span>
                  </span>
                </div>
                <div className="acp-task-row-meta">
                  <span className="acp-task-peer">
                    <span className="acp-task-peer-role">{scope === 'assigned' ? '来自' : '交给'}</span>
                    {peer && (
                      <span className="acp-task-peer-icon" aria-hidden="true">
                        <EngineMark engine={peer.engine} size={11} />
                      </span>
                    )}
                    <span className="acp-task-peer-name">{item.chat
                      ? `${item.chat.kind === 'group' ? '群聊' : '私聊'} · ${item.chat.name}`
                      : peer?.name ?? '会话已删除'}</span>
                  </span>
                  <span className="acp-task-row-tail">
                    {rank > 0 && <span className="acp-task-rank">排队第 {rank} 项</span>}
                    {item.waitReason && <span className="acp-task-wait-tag">{item.waitReason === 'question' ? '待回答' : '待审批'}</span>}
                    {item.delivery?.error && (
                      <span className="acp-task-delivery-err" title={item.delivery.error} aria-hidden="true">
                        <AlertTriangle size={11} />
                      </span>
                    )}
                    <time className="acp-task-time">{formatRelativeTime(item.updatedAt)}</time>
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>

      {task && (
        <AcpTaskDetail key={task.id} task={task} actorId={record.id} state={state} open={open} openChat={openChat}
          drawer={{ expanded: detailExpanded, toggle: () => setDetailExpanded(value => !value),
            close: () => { setSelected(undefined); setDetailExpanded(false); } }} />
      )}
    </section>
  );
}

export function AcpTaskDetail({
  task,
  actorId,
  state,
  open,
  openChat,
  drawer,
  showChatTask,
  onDelete,
}: TaskLinks & {
  task: AcpTask;
  actorId?: string;
  drawer?: { expanded: boolean; toggle: () => void; close: () => void };
  showChatTask?: (id: string) => void;
  onDelete?: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [followUp, setFollowUp] = useState('');
  const chat = state.conversations.find((item) => item.id === task.chat?.conversationId && !item.archivedAt);
  const linked = state.tasks.find((item) => item.id === task.chat?.taskId);
  const first = state.acpTasks
    .filter(
      (item) =>
        item.targetId === task.targetId &&
        item.status === 'queued' &&
        (item.creatorId === actorId || item.targetId === actorId),
    )
    .sort((left, right) => left.order - right.order)[0];
  const duration = formatDuration(task.startedAt, task.finishedAt);
  async function action(method: string, extra?: object) {
    setBusy(true);
    setError('');
    try {
      await window.yispace.call('terminal.tasks.' + method, { id: actorId, taskId: task.id, ...extra });
      setFollowUp('');
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  function submitFollowUp() {
    if (busy || !followUp.trim()) return;
    void action('retry', { prompt: task.prompt + '\n\n补充说明\n' + followUp.trim() });
  }
  return (
    <article className="acp-task-detail" aria-label="任务详情">
      <header className="acp-task-detail-head">
        <div className="acp-task-detail-title-row">
          <h3>{task.title}</h3>
          {onDelete && !activeAcpTask(task) && (
            <IconButton title="删除任务" disabled={busy} onClick={onDelete}>
              <Trash2 size={16} />
            </IconButton>
          )}
          {drawer && (
            <div className="acp-task-detail-tools">
              <button
                type="button"
                className="acp-task-icon-btn"
                title={drawer.expanded ? '恢复分栏高度' : '展开详情'}
                aria-label={drawer.expanded ? '恢复分栏高度' : '展开详情'}
                onClick={drawer.toggle}
              >
                {drawer.expanded ? (
                  <Minimize2 size={13} aria-hidden="true" />
                ) : (
                  <Maximize2 size={13} aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className="acp-task-icon-btn"
                title="关闭详情"
                aria-label="关闭详情"
                onClick={drawer.close}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
        <div className="acp-task-detail-meta">
          <span className={`acp-task-status status-${task.status}`}>
            <StatusGlyph status={task.status} size={11} />
            <span>{acpTaskStatusLabels[task.status]}</span>
          </span>
          <small>第 {task.attempt} 次执行</small>
          {task.waitReason && (
            <small className="is-warn">
              {task.waitReason === 'question' ? '等待你回答' : '等待工具审批'}
            </small>
          )}
          {duration && <small>耗时 {duration}</small>}
          <small>{formatRelativeTime(task.updatedAt)}</small>
        </div>
      </header>

      <div className="acp-task-detail-body">
        {error && (
          <div role="alert" className="acp-task-alert">
            {error}
          </div>
        )}
        <div className="acp-task-links">
          {(
            [
              ['创建者', task.creatorId],
              ['执行者', task.targetId],
            ] as const
          ).map(([label, targetId], idx) => {
            const peer = state.terminals.find((item) => item.id === targetId && !item.archivedAt && item.mode === 'acp');
            const destination = idx === 1 && task.chat ? chat : undefined;
            const name =
              destination?.name ?? peer?.name ?? (idx === 1 && task.chat ? task.chat.name : '会话不可用');
            return (
              <div className="acp-task-link-slot" key={label}>
                {idx === 1 && <ArrowRight size={12} className="acp-task-flow-arrow" aria-hidden="true" />}
                <button
                  type="button"
                  className="acp-task-link-btn"
                  disabled={!peer && !destination}
                  title={peer || destination ? `切换到 ${name}` : '会话不可用'}
                  onClick={() => {
                    if (destination) openChat(destination.id);
                    if (peer) open(peer);
                  }}
                >
                  <span className="acp-task-link-role">
                    {idx === 1 && task.chat ? (task.chat.kind === 'group' ? '群聊' : '私聊') : label}
                  </span>
                  {peer && (
                    <span className="acp-task-link-icon" aria-hidden="true">
                      <EngineMark engine={peer.engine} size={12} />
                    </span>
                  )}
                  <span className="acp-task-link-name">{name}</span>
                  {(peer || destination) && (
                    <ArrowUpRight size={11} className="acp-task-link-jump" aria-hidden="true" />
                  )}
                </button>
              </div>
            );
          })}
          {linked && showChatTask && (
            <button className="acp-task-link-btn" onClick={() => showChatTask(linked.id)}>
              查看聊天执行过程
            </button>
          )}
        </div>
        {task.chat && task.status === 'waiting' && (
          <div className="acp-task-paused">
            {linked?.waitReason || '请前往聊天会话处理待回复的问题或暂停的消息。'}
          </div>
        )}

        <div className="acp-task-section">
          <div className="acp-task-section-head">
            <h4>任务说明</h4>
            <CopyMiniButton value={task.prompt} label="复制任务说明" />
          </div>
          <pre>{task.prompt}</pre>
        </div>

        {task.acceptance && (
          <div className="acp-task-section">
            <div className="acp-task-section-head">
              <h4>验收要求</h4>
            </div>
            <pre>{task.acceptance}</pre>
          </div>
        )}

        {task.result && (
          <div className={`acp-task-section is-result${task.status === 'completed' ? ' is-success' : ''}`}>
            <div className="acp-task-section-head">
              <h4>执行结果</h4>
              <CopyMiniButton value={task.result} label="复制执行结果" />
            </div>
            <pre>{task.result}</pre>
          </div>
        )}

        {task.error && (
          <div role="alert" className="acp-task-alert">
            <AlertCircle size={14} aria-hidden="true" />
            <span>{task.error}</span>
          </div>
        )}

        {task.delivery && (
          <div
            className={`acp-task-delivery state-${task.delivery.state}${task.delivery.error ? ' has-error' : ''}`}
          >
            {task.delivery.error ? (
              <AlertTriangle size={12} aria-hidden="true" />
            ) : task.delivery.state === 'delivered' ? (
              <CheckCircle2 size={12} aria-hidden="true" />
            ) : (
              <Clock size={12} aria-hidden="true" />
            )}
            <span>
              回报
              {task.delivery.state === 'delivered'
                ? '已送达'
                : task.delivery.state === 'queued'
                  ? '已进入创建者队列'
                  : '待投递'}
            </span>
          </div>
        )}

        {task.delivery?.error && (
          <div className="acp-task-alert">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{task.delivery.error}</span>
          </div>
        )}

        {actorId &&
          (activeAcpTask(task) ||
            ['failed', 'cancelled', 'interrupted'].includes(task.status) ||
            !!task.delivery?.error) && (
            <div className="acp-task-actions">
              {task.status === 'queued' && !task.chat && (
                <button
                  type="button"
                  disabled={busy || first?.id === task.id}
                  title={first?.id === task.id ? '当前已在队首' : '将此任务调整到执行队列最前面'}
                  onClick={() => {
                    if (first) void action('reorder', { beforeId: first.id });
                  }}
                >
                  <ArrowUpToLine size={13} aria-hidden="true" />
                  移到队首
                </button>
              )}
              {task.status === 'needs_review' && (
                <button
                  type="button"
                  className="is-success"
                  disabled={busy}
                  onClick={() => void action('complete')}
                >
                  <Check size={13} aria-hidden="true" />
                  确认完成
                </button>
              )}
              {(!task.chat || (chat && linked)) &&
                ['failed', 'cancelled', 'interrupted'].includes(task.status) && (
                  <button
                    type="button"
                    className="is-primary"
                    disabled={busy}
                    onClick={() => void action('retry')}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    重试任务
                  </button>
                )}
              {task.delivery?.error && (
                <button
                  type="button"
                  className="is-primary"
                  disabled={busy}
                  onClick={() => void action('redeliver')}
                >
                  <Send size={13} aria-hidden="true" />
                  重新投递回报
                </button>
              )}
              {activeAcpTask(task) && (
                <button
                  type="button"
                  className="is-danger"
                  disabled={busy}
                  onClick={() => void action('cancel')}
                >
                  <XCircle size={13} aria-hidden="true" />
                  取消任务
                </button>
              )}
            </div>
          )}

        {actorId && !task.chat && ['waiting', 'needs_review'].includes(task.status) && (
          <div className="acp-task-followup">
            <div className="acp-task-followup-head">
              <label htmlFor={`acp-followup-${task.id}`}>补充说明并继续</label>
              <small>Ctrl + Enter 发送</small>
            </div>
            <textarea
              id={`acp-followup-${task.id}`}
              aria-label="继续任务的补充说明"
              placeholder="补充上下文、修改要求或下一步指令…"
              value={followUp}
              onChange={(event) => setFollowUp(event.target.value)}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                  event.preventDefault();
                  submitFollowUp();
                }
              }}
            />
            <button
              type="button"
              className="is-primary"
              disabled={busy || !followUp.trim()}
              onClick={submitFollowUp}
            >
              <Send size={13} aria-hidden="true" />
              继续任务
            </button>
          </div>
        )}
      </div>
    </article>
  );
}
