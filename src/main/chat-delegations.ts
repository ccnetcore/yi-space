import { randomUUID } from 'node:crypto';
import { activeAcpTask, type AcpTaskStatus } from '../shared/acp-tasks';
import type { AppState, TaskStatus } from '../shared/types';
import { runnableDelivery } from '../shared/task-state';

const desktopStatus: Record<TaskStatus, AcpTaskStatus> = {
  pending: 'queued',
  planning: 'running',
  running: 'running',
  waiting_children: 'running',
  awaiting_confirmation: 'waiting',
  waiting_user: 'waiting',
  blocked: 'waiting',
  review: 'completed',
  completed: 'completed',
  cancelled: 'cancelled',
  failed: 'failed',
  interrupted: 'interrupted',
};

export function syncChatDelegations(state: AppState) {
  const linked = state.acpTasks.filter((task) => task.chat);
  if (!linked.length) return false;
  const tasks = new Map(state.tasks.map((task) => [task.id, task]));
  let ready = false;
  for (const desktop of linked) {
    const chat = tasks.get(desktop.chat!.taskId);
    const active = activeAcpTask(desktop);
    if (!chat && !active) continue;
    let status: AcpTaskStatus = chat ? desktopStatus[chat.status] : 'failed';
    if (chat && status === 'queued' && !runnableDelivery(state, chat.conversationId, chat.agentId, chat.id))
      status = 'waiting';
    const question =
      chat?.status === 'waiting_user' ||
      (chat?.status === 'waiting_children' &&
        state.tasks.some((child) => child.rootId === chat.id && child.status === 'waiting_user'));
    if (question) status = 'waiting';
    const waitReason = question ? 'question' : undefined;
    if (desktop.status === status && desktop.waitReason === waitReason) continue;
    const now = Date.now();
    desktop.status = status;
    desktop.waitReason = waitReason;
    desktop.updatedAt = now;
    if (activeAcpTask(desktop)) {
      if (!active) {
        desktop.attempt++;
        delete desktop.delivery;
        delete desktop.startedAt;
        delete desktop.finishedAt;
        delete desktop.result;
        delete desktop.error;
      }
      if (status === 'running') desktop.startedAt ??= now;
      continue;
    }
    desktop.finishedAt = now;
    desktop.result =
      chat &&
      [
        chat.result,
        chat.verification && `验证：${chat.verification}`,
        chat.unresolved && `待解决：${chat.unresolved}`,
      ]
        .filter(Boolean)
        .join('\n\n');
    if (!chat) desktop.error = '关联的聊天任务已删除。';
    else if (status === 'failed' || status === 'interrupted')
      desktop.error = state.runs.findLast((run) => run.taskId === chat.id)?.error ?? chat.waitReason;
    desktop.delivery = { id: randomUUID(), state: 'pending' };
    ready = true;
  }
  return ready;
}
