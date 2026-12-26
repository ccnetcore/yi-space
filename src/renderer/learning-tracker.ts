import { useSyncExternalStore } from 'react';
import {
  LEARNING_TASKS,
  getLearningSummary,
  type LearningState,
  type LearningTask,
  type LearningUpdateAction,
  type LearningUpdateResult,
  type NotificationSettings,
} from '../shared/learning';
import type { Snapshot } from '../shared/types';
import type { ToolEnvironment } from '../shared/workbench';

export interface LearningCelebrationEvent {
  id: string;
  task: LearningTask;
  completedCount: number;
  totalCount: number;
  allCompleted: boolean;
  createdAt: number;
}

let celebrations: LearningCelebrationEvent[] = [];
const listeners = new Set<() => void>();
let recentWorktreePaths = new Set<string>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeCelebrations(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCelebrations() {
  return celebrations;
}

export function useLearningCelebrations() {
  return useSyncExternalStore(subscribeCelebrations, getCelebrations, getCelebrations);
}

export function dismissLearningCelebration(id: string) {
  const next = celebrations.filter((item) => item.id !== id);
  if (next.length !== celebrations.length) {
    celebrations = next;
    emit();
  }
}

export function markWorktreePrepared(workspacePath: string) {
  if (workspacePath) {
    recentWorktreePaths.add(workspacePath.replace(/[\\/]+$/, '').toLowerCase());
  }
}

export function consumeWorktreeMatch(workspacePath?: string): boolean {
  if (!workspacePath) return false;
  const key = workspacePath.replace(/[\\/]+$/, '').toLowerCase();
  if (recentWorktreePaths.has(key)) {
    recentWorktreePaths.delete(key);
    return true;
  }
  return false;
}

async function dispatchLearningAction(action: LearningUpdateAction): Promise<LearningState | undefined> {
  try {
    const result = await window.yispace.call<LearningUpdateResult>('learning.update', action);
    if (!result || typeof result !== 'object' || !('learning' in result)) return undefined;
    if (result.newlyCompletedCodes?.length) {
      const summary = getLearningSummary(result.learning);
      const added: LearningCelebrationEvent[] = [];
      for (const code of result.newlyCompletedCodes) {
        const task = LEARNING_TASKS.find((entry) => entry.code === code);
        if (!task) continue;
        added.push({
          id: `${code}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
          task,
          completedCount: summary.completedCount,
          totalCount: summary.totalCount,
          allCompleted: summary.allCompleted,
          createdAt: Date.now(),
        });
      }
      if (added.length) {
        celebrations = [...celebrations, ...added].slice(-4);
        emit();
      }
    }
    return result.learning;
  } catch {
    return undefined;
  }
}

export function trackLearning(steps: string | string[], passiveSteps?: string[]) {
  const list = (Array.isArray(steps) ? steps : [steps]).filter(Boolean);
  const passive = (passiveSteps ?? []).filter(Boolean);
  if (!list.length && !passive.length) return;
  void dispatchLearningAction({ type: 'steps', steps: list, passiveSteps: passive });
}

export function acceptLearningQuest() {
  return dispatchLearningAction({ type: 'accept' });
}

export function selectLearningTask(code: string) {
  return dispatchLearningAction({ type: 'select', code });
}

export function retryLearningTask(code: string) {
  return dispatchLearningAction({ type: 'retry', code });
}

export function markLearningPrizeViewed() {
  return dispatchLearningAction({ type: 'viewPrize' });
}

/**
 * Unified action observer hooked into App `act(...)` and direct IPC calls.
 * Keeps quest detection decoupled from business logic and forgiving to users.
 */
export function observeLearningAction(
  method: string,
  input: unknown,
  _result: unknown,
  snapshot?: Snapshot,
) {
  const payload = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;

  switch (method) {
    case 'notifications.save': {
      const next = payload as Partial<NotificationSettings>;
      if (next.enabled) trackLearning('notify_enable');
      break;
    }
    case 'settings.save': {
      const nextTheme = payload.theme;
      if (typeof nextTheme === 'string' && snapshot && nextTheme !== snapshot.settings.theme) {
        trackLearning('theme_switch');
      }
      break;
    }
    case 'agent.save': {
      if (!payload.id) trackLearning('contact_create');
      break;
    }
    case 'conversation.saveGroup': {
      if (!payload.id) {
        const hasCustomContact = snapshot?.agents.some((agent) => !agent.deleted && !agent.presetId);
        trackLearning('group_create', hasCustomContact ? ['contact_create'] : undefined);
      }
      break;
    }
    case 'message.send': {
      const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId : '';
      const conv = snapshot?.conversations.find((item) => item.id === conversationId);
      const hasCustomContact = snapshot?.agents.some((agent) => !agent.deleted && !agent.presetId);
      const passive: string[] = [];
      if (hasCustomContact) passive.push('contact_create');
      if (conv?.kind === 'group' || snapshot?.conversations.some((c) => c.kind === 'group' && !c.archivedAt)) {
        passive.push('group_create');
      }
      trackLearning('group_message_send', passive);
      break;
    }
    case 'terminal.project.save': {
      trackLearning('project_create');
      break;
    }
    case 'schedule.create': {
      trackLearning('schedule_create', ['tasks_browse']);
      break;
    }
    case 'connection.create': {
      if (payload.kind === 'weixin') {
        trackLearning(['weixin_bind', 'weixin_try_connect']);
      }
      break;
    }
    case 'connection.update': {
      const id = typeof payload.id === 'string' ? payload.id : '';
      const record = snapshot?.connections?.records.find((r) => r.id === id);
      if (record?.kind === 'weixin' && payload.conversationId) {
        trackLearning('weixin_bind');
      }
      break;
    }
    case 'connection.login':
    case 'connection.start':
    case 'connection.toggle': {
      const id = typeof input === 'string' ? input : typeof payload.id === 'string' ? payload.id : '';
      const record = snapshot?.connections?.records.find((r) => r.id === id);
      if (!record || record.kind === 'weixin') {
        trackLearning('weixin_try_connect', record?.conversationId ? ['weixin_bind'] : undefined);
      }
      break;
    }
    case 'ssh.save': {
      trackLearning('ssh_server_create');
      break;
    }
    case 'link.open': {
      const href = typeof input === 'string' ? input : '';
      if (href.includes('github.com/ccnetcore/yi-space/issues/new')) {
        trackLearning('feedback_submitted', ['about_visited']);
      }
      break;
    }
    default:
      break;
  }
}

export function observeToolEnvironment(env?: ToolEnvironment) {
  if (env?.git?.trim()) {
    trackLearning('git_installed');
  }
}