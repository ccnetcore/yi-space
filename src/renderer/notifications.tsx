import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  BellRing,
  CalendarClock,
  CheckCircle2,
  HelpCircle,
  Monitor,
  AppWindow,
  X,
} from 'lucide-react';
import {
  normalizeNotificationSettings,
  type NotificationSettings,
} from '../shared/learning';
import { liveStatuses, type RunStatus, type Snapshot } from '../shared/types';
import type { TerminalTurnStatus } from '../shared/workbench';
import type { Act } from './ui';
import { trackLearning } from './learning-tracker';
import './notifications.css';

export type AppNotificationKind = 'taskComplete' | 'scheduleComplete' | 'needsInput' | 'test';

export interface AppNotificationTarget {
  type: 'chat' | 'terminal';
  id: string;
}

export interface InAppNotificationItem {
  id: string;
  kind: AppNotificationKind;
  title: string;
  body: string;
  createdAt: number;
  target?: AppNotificationTarget;
}

const TOAST_DURATION_MS = 4500;
let inAppToasts: InAppNotificationItem[] = [];
const toastListeners = new Set<() => void>();
const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

function emitToasts() {
  for (const listener of toastListeners) listener();
}

export function dismissInAppNotification(id: string) {
  const timer = toastTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    toastTimers.delete(id);
  }
  const next = inAppToasts.filter((item) => item.id !== id);
  if (next.length !== inAppToasts.length) {
    inAppToasts = next;
    emitToasts();
  }
}

export function pushInAppNotification(
  input: Omit<InAppNotificationItem, 'id' | 'createdAt'>,
): string {
  const id = `notify:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`;
  const item: InAppNotificationItem = {
    ...input,
    id,
    createdAt: Date.now(),
  };
  inAppToasts = [...inAppToasts.slice(-2), item];
  emitToasts();
  const timer = setTimeout(() => dismissInAppNotification(id), TOAST_DURATION_MS);
  toastTimers.set(id, timer);
  return id;
}

export function useInAppNotifications() {
  return useSyncExternalStore(
    (listener) => {
      toastListeners.add(listener);
      return () => toastListeners.delete(listener);
    },
    () => inAppToasts,
    () => inAppToasts,
  );
}

export async function dispatchYiSpaceNotification(options: {
  kind: AppNotificationKind;
  title: string;
  body: string;
  forceSystem?: boolean;
  target?: AppNotificationTarget;
}): Promise<'in-app' | 'system'> {
  try {
    const res = await window.yispace.call<{ delivered?: 'in-app' | 'system' }>('notification.send', {
      title: options.title,
      body: options.body,
      forceSystem: options.forceSystem,
    });
    if (res && typeof res === 'object' && res.delivered === 'system') {
      return 'system';
    }
  } catch {
    if (options.forceSystem) return 'system';
  }
  pushInAppNotification({
    kind: options.kind,
    title: options.title,
    body: options.body,
    target: options.target,
  });
  return 'in-app';
}

export function useAgentNotificationMonitor(state?: Snapshot) {
  const seeded = useRef(false);
  const runStatuses = useRef(new Map<string, RunStatus>());
  const scheduleStatuses = useRef(new Map<string, RunStatus>());
  const terminalTurns = useRef(new Map<string, TerminalTurnStatus>());
  const seenInteractions = useRef(new Set<string>());

  useEffect(() => {
    if (!state) return;
    const config = normalizeNotificationSettings(state.settings.notifications);

    if (!seeded.current) {
      seeded.current = true;
      for (const run of state.runs) runStatuses.current.set(run.id, run.status);
      for (const job of state.schedules) {
        for (const entry of job.history) scheduleStatuses.current.set(entry.id, entry.status);
      }
      for (const proc of state.terminalProcesses) terminalTurns.current.set(proc.id, proc.turnStatus);
      for (const interaction of state.interactions) seenInteractions.current.add(interaction.id);
      return;
    }

    // 1. Track regular Chat Agent Run completions (excluding scheduled conversations)
    for (const run of state.runs) {
      const prev = runStatuses.current.get(run.id);
      runStatuses.current.set(run.id, run.status);
      const conv = state.conversations.find((c) => c.id === run.conversationId);
      if (conv?.scheduleId) continue;
      if (
        config.enabled &&
        config.agentTaskComplete &&
        run.status === 'completed' &&
        prev !== 'completed' &&
        (prev === undefined || liveStatuses.includes(prev))
      ) {
        if (conv?.muted) continue;
        const agent = state.agents.find((a) => a.id === run.agentId);
        const agentName = agent?.name || '智能体';
        const convName = conv?.name || '会话';
        void dispatchYiSpaceNotification({
          kind: 'taskComplete',
          title: '智能体任务完成',
          body: `「${agentName}」已在「${convName}」完成本轮执行。`,
          target: { type: 'chat', id: run.conversationId },
        });
      }
    }

    // 2. Track Scheduled Task completions independently
    for (const job of state.schedules) {
      for (const entry of job.history) {
        const prev = scheduleStatuses.current.get(entry.id);
        scheduleStatuses.current.set(entry.id, entry.status);
        if (
          config.enabled &&
          config.scheduledTaskComplete &&
          entry.status === 'completed' &&
          prev !== 'completed' &&
          (prev === undefined || liveStatuses.includes(prev))
        ) {
          const conv = entry.conversationId
            ? state.conversations.find((c) => c.id === entry.conversationId)
            : undefined;
          if (conv?.muted) continue;
          void dispatchYiSpaceNotification({
            kind: 'scheduleComplete',
            title: '定时任务已完成',
            body: `定时任务「${job.name}」已完成本次执行。`,
            target: entry.conversationId ? { type: 'chat', id: entry.conversationId } : undefined,
          });
        }
      }
    }

    // 3. Track Chat Interactions waiting for user answer
    for (const interaction of state.interactions) {
      if (seenInteractions.current.has(interaction.id)) continue;
      seenInteractions.current.add(interaction.id);
      if (config.enabled && config.agentNeedsInput && interaction.state === 'pending') {
        const run = state.runs.find((r) => r.id === interaction.runId);
        const agent = run ? state.agents.find((a) => a.id === run.agentId) : undefined;
        const agentName = agent?.name || '智能体';
        void dispatchYiSpaceNotification({
          kind: 'needsInput',
          title: '智能体需要你的回答',
          body: `「${agentName}」：${interaction.title || '正在等待你的确认或回答'}`,
          target: run ? { type: 'chat', id: run.conversationId } : undefined,
        });
      }
    }

    // 4. Track Desktop ACP session completions & user-input waits
    for (const proc of state.terminalProcesses) {
      const prev = terminalTurns.current.get(proc.id);
      terminalTurns.current.set(proc.id, proc.turnStatus);
      if (prev === proc.turnStatus) continue;
      const terminal = state.terminals.find((t) => t.id === proc.id);
      if (!terminal || terminal.mode !== 'acp') continue;

      if (
        config.enabled &&
        config.agentTaskComplete &&
        prev === 'working' &&
        proc.turnStatus === 'completed'
      ) {
        void dispatchYiSpaceNotification({
          kind: 'taskComplete',
          title: '桌面端任务完成',
          body: `「${terminal.name}」已完成当前任务回复。`,
          target: { type: 'terminal', id: terminal.id },
        });
      } else if (
        config.enabled &&
        config.agentNeedsInput &&
        (proc.turnStatus === 'waiting' || proc.turnStatus === 'blocked') &&
        prev !== 'waiting' &&
        prev !== 'blocked'
      ) {
        void dispatchYiSpaceNotification({
          kind: 'needsInput',
          title: '智能体需要你的回答',
          body: `桌面端会话「${terminal.name}」正在等待你的回答或权限确认。`,
          target: { type: 'terminal', id: terminal.id },
        });
      }
    }
  }, [state]);
}

export function InAppNotificationStack({
  onOpenChat,
  onOpenTerminal,
}: {
  onOpenChat: (conversationId: string) => void;
  onOpenTerminal: (terminalId: string) => void;
}) {
  const toasts = useInAppNotifications();
  if (!toasts.length) return null;

  return (
    <aside className="yispace-notify-stack" aria-label="应用内通知" aria-live="polite">
      {toasts.map((item) => (
        <div
          key={item.id}
          data-testid="yispace-inapp-toast"
          className={`yispace-notify-toast kind-${item.kind}${item.target ? ' clickable' : ''}`}
          onClick={() => {
            if (!item.target) return;
            if (item.target.type === 'chat') onOpenChat(item.target.id);
            else onOpenTerminal(item.target.id);
            dismissInAppNotification(item.id);
          }}
        >
          <div className="yispace-notify-icon" aria-hidden="true">
            {item.kind === 'taskComplete' ? (
              <CheckCircle2 size={17} />
            ) : item.kind === 'scheduleComplete' ? (
              <CalendarClock size={17} />
            ) : item.kind === 'needsInput' ? (
              <HelpCircle size={17} />
            ) : (
              <BellRing size={17} />
            )}
          </div>
          <div className="yispace-notify-content">
            <div className="yispace-notify-head">
              <strong>{item.title}</strong>
              <small>刚刚</small>
            </div>
            <p>{item.body}</p>
          </div>
          <button
            type="button"
            className="yispace-notify-close"
            aria-label="关闭应用通知"
            onClick={(event) => {
              event.stopPropagation();
              dismissInAppNotification(item.id);
            }}
          >
            <X size={14} />
          </button>
          <span className="yispace-notify-timer" aria-hidden="true" />
        </div>
      ))}
    </aside>
  );
}

export function NotificationsSettingsPanel({
  state,
  act,
}: {
  state: Snapshot;
  act: Act;
}) {
  const [current, setCurrent] = useState(() =>
    normalizeNotificationSettings(state.settings.notifications),
  );
  const [feedback, setFeedback] = useState('');
  const latestRef = useRef(current);
  latestRef.current = current;

  useEffect(() => {
    setCurrent(normalizeNotificationSettings(state.settings.notifications));
  }, [
    state.settings.notifications?.enabled,
    state.settings.notifications?.agentTaskComplete,
    state.settings.notifications?.scheduledTaskComplete,
    state.settings.notifications?.agentNeedsInput,
  ]);

  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 3600);
    return () => clearTimeout(timer);
  }, [feedback]);

  async function update(patch: Partial<NotificationSettings>) {
    const next: NotificationSettings = { ...latestRef.current, ...patch };
    latestRef.current = next;
    setCurrent(next);
    if (next.enabled) trackLearning('notify_enable');
    await act('notifications.save', next);
  }

  async function sendTest(forceSystem = false) {
    if (latestRef.current.enabled) trackLearning('notify_enable');
    const delivered = await dispatchYiSpaceNotification({
      kind: 'test',
      title: 'YiSpace 通知测试',
      body: forceSystem
        ? '后台模式下，YiSpace 会通过 Windows 系统通知第一时间提醒你。'
        : '当前焦点在 YiSpace 客户端内，已在右下角弹出通知，稍后自动消失。',
      forceSystem,
    });
    setFeedback(
      delivered === 'system'
        ? '已触发 Windows 系统通知，请留意桌面右下角通知栏'
        : '已在客户端右下角弹出应用内通知',
    );
  }

  return (
    <div className="settings-grouped-pane">
      <div className="settings-section-block">
        <div className="settings-group-title">通知总开关</div>
        <div className={`notify-master-card${current.enabled ? '' : ' off'}`}>
          <div
            className="notify-master-left"
            onClick={() => void update({ enabled: !latestRef.current.enabled })}
          >
            <input
              type="checkbox"
              aria-label="开启 YiSpace 通知"
              checked={current.enabled}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => void update({ enabled: event.target.checked })}
            />
            <div className="notify-master-text">
              <div className="notify-master-title-row">
                <span>开启 YiSpace 通知</span>
                <span className={`notify-status-pill${current.enabled ? ' on' : ''}`}>
                  {current.enabled ? '已开启' : '未开启'}
                </span>
              </div>
              <p className="notify-master-desc">
                自动感知窗口焦点状态，在任务完成或智能体等待回答时及时通知你。
              </p>
            </div>
          </div>
          <div className="notify-master-actions">
            <button
              type="button"
              className="host-accent-btn notify-test-btn"
              onClick={() => void sendTest(false)}
            >
              <BellRing size={14} aria-hidden="true" />
              测试通知
            </button>
            <button
              type="button"
              className="settings-subtle-btn notify-test-btn"
              title="直接触发一次 Windows 系统通知预览"
              onClick={() => void sendTest(true)}
            >
              系统通知预览
            </button>
          </div>
        </div>

        <div className="settings-group-title">通知选项</div>
        <div className="notify-options-list">
          <div
            className={`notify-option-card${current.enabled ? '' : ' dimmed'}`}
            onClick={() =>
              void update({ agentTaskComplete: !latestRef.current.agentTaskComplete })
            }
          >
            <input
              type="checkbox"
              aria-label="智能体任务完成通知"
              checked={current.agentTaskComplete}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => void update({ agentTaskComplete: event.target.checked })}
            />
            <div className="notify-option-icon complete" aria-hidden="true">
              <CheckCircle2 size={17} />
            </div>
            <div className="notify-option-body">
              <span className="notify-option-title">智能体任务完成通知</span>
              <p className="notify-option-desc">
                聊天伙伴或桌面端 ACP 智能体完成当前回合工作时发送完成提醒。
              </p>
            </div>
          </div>

          <div
            className={`notify-option-card${current.enabled ? '' : ' dimmed'}`}
            onClick={() =>
              void update({ scheduledTaskComplete: !latestRef.current.scheduledTaskComplete })
            }
          >
            <input
              type="checkbox"
              aria-label="定时任务完成通知"
              checked={current.scheduledTaskComplete}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => void update({ scheduledTaskComplete: event.target.checked })}
            />
            <div className="notify-option-icon schedule" aria-hidden="true">
              <CalendarClock size={17} />
            </div>
            <div className="notify-option-body">
              <span className="notify-option-title">定时任务完成通知</span>
              <p className="notify-option-desc">
                按计划自动运行的定时任务执行完毕时发送完成提醒。
              </p>
            </div>
          </div>

          <div
            className={`notify-option-card${current.enabled ? '' : ' dimmed'}`}
            onClick={() => void update({ agentNeedsInput: !latestRef.current.agentNeedsInput })}
          >
            <input
              type="checkbox"
              aria-label="智能体需要用户回答"
              checked={current.agentNeedsInput}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => void update({ agentNeedsInput: event.target.checked })}
            />
            <div className="notify-option-icon question" aria-hidden="true">
              <HelpCircle size={17} />
            </div>
            <div className="notify-option-body">
              <span className="notify-option-title">智能体需要用户回答</span>
              <p className="notify-option-desc">
                当智能体提出问题、等待方案确认或请求操作权限审批时第一时间提醒你处理。
              </p>
            </div>
          </div>
        </div>
        {feedback && <p className="notify-inline-feedback">{feedback}</p>}
      </div>

      <div className="settings-section-block">
        <div className="settings-group-title">展示策略</div>
        <div className="notify-delivery-grid">
          <div className="notify-delivery-card">
            <div className="notify-delivery-head">
              <AppWindow size={16} aria-hidden="true" />
              <span>前台焦点 · 客户端右下角</span>
            </div>
            <p>
              当前焦点选中 YiSpace 客户端时，通知在客户端右下角轻巧滑出，展示数秒后自动消失。
            </p>
          </div>
          <div className="notify-delivery-card">
            <div className="notify-delivery-head">
              <Monitor size={16} aria-hidden="true" />
              <span>后台运行 · Windows 桌面通知</span>
            </div>
            <p>
              当客户端最小化、隐藏至托盘或切换到其他窗口时，通过原生 Windows 系统通知提醒并自动关闭。
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}