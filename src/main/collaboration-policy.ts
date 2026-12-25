import { executionMode } from '../shared/task-execution';
import type { AppState, Conversation, Delivery, Message, Run, Task } from '../shared/types';

// Count all branches descended from the same user message, including invitations made through tools.
export function chatRelay(state: AppState, room: Conversation, incoming: Delivery, sender: string, explicit: boolean) {
  const chain = incoming.handoffChain ?? [sender];
  const depth = incoming.handoffDepth ?? chain.length - 1;
  const rootMessageId = incoming.rootMessageId ?? incoming.messageId;
  const limit = room.autoRelayLimit;
  let remaining = Infinity;
  if (limit === undefined && depth >= (explicit ? 5 : 6)) remaining = 0;
  else if (typeof limit === 'number' || (limit === undefined && !explicit)) {
    remaining = Math.max(0, (limit ?? 50) - state.deliveries.filter(d => d.rootMessageId === rootMessageId).length);
  }
  return {
    chain, remaining,
    next: (target: string) => ({
      rootMessageId, handoffDepth: depth + 1,
      handoffChain: [...new Set([...chain, target])],
    }),
  };
}

export function messageParticipants(c: Conversation, mentions: string[]): string[] {
  if (c.kind === 'direct') return c.members.slice(0, 1);
  const selected = mentions.flatMap((target) =>
    target === 'all' ? [c.leaderId, ...c.members.filter((id) => id !== c.leaderId)] : [target],
  );
  const fallback = c.replyMode === 'mentions' ? [] : c.replyMode === 'all' ? c.members : [c.leaderId];
  return [...new Set(selected.length ? selected : fallback)].filter((id) => c.members.includes(id));
}

export function initializeCollaboration(task: Task, c: Conversation, source: Message) {
  const members = messageParticipants(c, source.mentions);
  task.executionMode ??= executionMode(task);
  task.collaboration = {
    leaderId: task.agentId,
    members: [...new Set([task.agentId, ...members])],
    confirmed: true,
    scope: task.goal,
    grants: [],
  };
}

export function collaborationRoot(s: Readonly<AppState>, run: Run) {
  const task = s.tasks.find((t) => t.id === run.taskId);
  return task && (s.tasks.find((t) => t.id === task.rootId) ?? task);
}

