import type { AppState, Task } from './types';
import type { AcpTask } from './acp-tasks';
import { isEmptyRuntimeMessage } from './chat-turns';

export type TaskSource = 'all' | 'chat' | 'desktop';
export type TaskCenterItem = {
  title: string;
  subtitle: string;
  detail?: string;
} & ({ source: 'desktop'; task: AcpTask } | { source: 'chat'; task: Task });

function chatTasks(state: AppState) {
  const linked = new Set(state.acpTasks.map((task) => task.chat?.taskId));
  return state.tasks.filter((task) => !task.parentId && !linked.has(task.id));
}

export function unreadResultKey(task: Task | AcpTask) {
  if (task.status !== 'completed' && task.status !== 'review') return;
  const key = 'attempt' in task
    ? `desktop:${task.id}:${task.attempt}`
    : `chat:${task.id}:${task.resultRunId ?? task.updatedAt}`;
  return task.readResultKey === key ? undefined : key;
}

export function taskNotifications(state?: AppState) {
  const chat = new Map<string, string>();
  const desktop = new Map<string, string>();
  const schedules = new Map<string, number>();
  const entries = new Set<string>();
  for (const task of state?.acpTasks ?? []) {
    const key = unreadResultKey(task);
    if (key) desktop.set(task.id, key);
  }
  if (state && (state.tasks.length || state.schedules.length)) {
    const conversations = new Map(
      state.conversations.filter((room) => !room.archivedAt && !room.muted).map((room) => [room.id, room]),
    );
    const replySeq = new Map<string, number>();
    const taskSeq = new Map<string, number>();
    const scheduleSeq = new Map<string, number>();
    for (const message of state.messages) {
      if (isEmptyRuntimeMessage(message)) continue;
      if (!message.runId && conversations.get(message.conversationId)?.scheduleId)
        scheduleSeq.set(message.id, message.seq);
      if (message.sender !== 'agent') continue;
      if (message.runId)
        replySeq.set(message.runId, Math.max(message.seq, replySeq.get(message.runId) ?? 0));
      if (message.taskId)
        taskSeq.set(message.taskId, Math.max(message.seq, taskSeq.get(message.taskId) ?? 0));
    }
    for (const task of chatTasks(state)) {
      const key = unreadResultKey(task);
      const room = conversations.get(task.conversationId);
      if (!key || !room) continue;
      const seq = task.resultRunId ? replySeq.get(task.resultRunId) : taskSeq.get(task.id);
      if (!seq || seq > room.readSeq) chat.set(task.id, key);
    }
    if (state.schedules.length) {
      for (const delivery of state.deliveries) {
        if (!conversations.get(delivery.conversationId)?.scheduleId) continue;
        const seq = delivery.runId && replySeq.get(delivery.runId);
        scheduleSeq.set(delivery.messageId, seq || delivery.seq);
      }
    }
    for (const job of state.schedules) {
      for (const entry of job.history) {
        if (entry.status !== 'completed' || entry.resultRead || !entry.conversationId) continue;
        const room = conversations.get(entry.conversationId);
        const seq = entry.messageId && scheduleSeq.get(entry.messageId);
        if (!room || room.readSeq >= (seq || 1)) continue;
        entries.add(entry.id);
        schedules.set(job.id, (schedules.get(job.id) ?? 0) + 1);
      }
    }
  }
  const independent = chat.size + desktop.size;
  return { chat, desktop, independent, schedules, entries, total: independent + entries.size };
}

export type TaskNotifications = ReturnType<typeof taskNotifications>;

export function markTaskResultsRead(state: AppState, keys: Set<string>) {
  for (const task of [...state.tasks, ...state.acpTasks]) {
    const key = unreadResultKey(task);
    if (key && keys.has(key)) task.readResultKey = key;
  }
  for (const job of state.schedules)
    for (const entry of job.history)
      if (entry.status === 'completed' && keys.has(`scheduled:${entry.id}`)) entry.resultRead = true;
}

export function taskCenterItems(state: AppState, query: string) {
  const chats = new Map(
    state.conversations.filter((chat) => !chat.archivedAt).map((chat) => [chat.id, chat.name]),
  );
  const agents = new Map(state.agents.map((agent) => [agent.id, agent.name]));
  const desktops = new Map(state.terminals.map((record) => [record.id, record.name]));
  const projects = new Map(state.terminalProjects.map((project) => [project.id, project.name]));
  const items: TaskCenterItem[] = [];
  for (const task of chatTasks(state)) {
    const chat = chats.get(task.conversationId);
    if (chat === undefined) continue;
    const agent = agents.get(task.agentId);
    items.push({
      source: 'chat',
      task,
      title: task.goal,
      subtitle: agent && agent !== chat ? `${chat} · ${agent}` : chat,
      detail: task.plan.length
        ? `${task.plan.filter((step) => step.status === 'completed').length} / ${task.plan.length} 个计划步骤`
        : undefined,
    });
  }
  for (const task of state.acpTasks) {
    const creator = desktops.get(task.creatorId) ?? '已移除的桌面端';
    const target = task.chat
      ? `${task.chat.kind === 'group' ? '群聊' : '私聊'} · ${chats.get(task.chat.conversationId) ?? task.chat.name}`
      : (desktops.get(task.targetId) ?? '已移除的桌面端');
    const project = projects.get(task.projectId);
    items.push({
      source: 'desktop',
      task,
      title: task.title,
      subtitle: `${creator} → ${target}`,
      detail: [
        project,
        task.delivery?.error ? '回报待重投' : task.delivery?.state === 'delivered' ? '回报已送达' : '',
      ]
        .filter(Boolean)
        .join(' · '),
    });
  }
  const keyword = query.trim().toLowerCase();
  return items
    .filter(
      (item) =>
        !keyword ||
        [item.title, item.subtitle, item.detail, item.source === 'desktop' && item.task.prompt].some(
          (value) => value && value.toLowerCase().includes(keyword),
        ),
    )
    .sort(
      (left, right) =>
        right.task.updatedAt - left.task.updatedAt || right.task.createdAt - left.task.createdAt,
    );
}
