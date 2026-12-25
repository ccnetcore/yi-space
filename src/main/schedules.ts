import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AppState, Conversation, Message } from '../shared/types';
import type { ScheduledJob, ScheduleEntry } from '../shared/schedules';
import type { Store } from './store';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const scheduleInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    agentId: z.string().min(1),
    prompt: z.string().trim().min(1).max(32000),
    workspace: z.string().trim().max(4000).optional().default(''),
    repeatMode: z.enum(['once', 'interval', 'daily']).optional(),
    nextAt: z.number().int().positive().max(8640000000000000),
    intervalMinutes: z.number().int().min(0).max(525600),
    maxRuns: z.number().int().min(1).max(10000).nullable(),
    mode: z.enum(['separate', 'shared']),
  })
  .strict();

function validateWorkspace(workspace: string) {
  if (!workspace) return undefined;
  let valid = false;
  try { valid = isAbsolute(workspace) && existsSync(workspace) && statSync(workspace).isDirectory(); }
  catch { valid = false; }
  if (!valid)
    throw new Error('项目目录必须是存在的绝对路径');
  return realpathSync(workspace);
}

export function createSchedule(state: AppState, raw: unknown, scheduleId?: string) {
  const input = scheduleInput.parse(raw);
  if (!state.agents.some((a) => a.id === input.agentId && !a.deleted))
    throw new Error('请选择可用的执行联系人');
  const workspace = validateWorkspace(input.workspace);
  const existing = scheduleId ? state.schedules.find(job => job.id === scheduleId) : undefined;
  if (scheduleId && !existing) throw new Error('定时任务不存在');
  const repeatMode = input.repeatMode ?? (input.intervalMinutes ? 'interval' : 'once');
  const job: ScheduledJob = {
    ...input,
    workspace,
    repeatMode,
    intervalMinutes: repeatMode === 'interval' ? input.intervalMinutes : repeatMode === 'daily' ? 1440 : 0,
    maxRuns: repeatMode === 'once' ? 1 : input.maxRuns,
    id: existing?.id ?? randomUUID(),
    paused: existing?.paused ?? false,
    history: existing?.history ?? [],
    sharedConversationId: input.mode === 'shared' && existing?.agentId === input.agentId
      ? existing.sharedConversationId
      : undefined,
  };
  if (existing) state.schedules[state.schedules.indexOf(existing)] = job;
  else state.schedules.push(job);
  if (job.sharedConversationId) {
    const chat = state.conversations.find(conversation => conversation.id === job.sharedConversationId);
    if (chat) chat.workspace = workspace;
  }
  return job;
}

function recordAttempt(job: ScheduledJob, entry: ScheduleEntry) {
  job.history.push(entry);
  const repeatMode = job.repeatMode ?? (job.intervalMinutes ? 'interval' : 'once');
  if (repeatMode === 'daily') {
    const latestDue = new Date(job.nextAt);
    while (true) {
      const following = new Date(latestDue);
      following.setDate(following.getDate() + 1);
      if (following.getTime() > entry.at) {
        entry.dueAt = latestDue.getTime();
        job.nextAt = following.getTime();
        break;
      }
      latestDue.setDate(latestDue.getDate() + 1);
    }
  } else if (repeatMode === 'interval' && job.intervalMinutes > 0) {
    const period = job.intervalMinutes * 60000;
    const dueAt = job.nextAt + Math.floor((entry.at - job.nextAt) / period) * period;
    entry.dueAt = dueAt;
    job.nextAt = dueAt + period;
  }
}

export function dispatchDueSchedules(
  store: Store,
  now: number,
  enqueue: (s: AppState, conversationId: string, text: string) => Message,
) {
  for (const job of store.state.schedules) {
    if (job.paused || (job.maxRuns != null && job.history.length >= job.maxRuns) || job.nextAt > now) continue;
    store.mutate((s) => {
      const current = s.schedules.find((row) => row.id === job.id)!;
      const entry: ScheduleEntry = { id: randomUUID(), dueAt: current.nextAt, at: now, status: 'queued' };
      const agent = s.agents.find((a) => a.id === current.agentId && !a.deleted);
      if (!agent) {
        current.paused = true;
        entry.status = 'failed';
        entry.error = '执行联系人已删除';
      } else {
        if (current.workspace) {
          let actual: string | undefined;
          try {
            if (existsSync(current.workspace) && statSync(current.workspace).isDirectory())
              actual = realpathSync(current.workspace);
          } catch { actual = undefined; }
          if (!actual) {
            entry.status = 'failed';
            entry.error = `项目目录不存在或不可访问：${current.workspace}`;
            recordAttempt(current, entry);
            return;
          }
        }
        let chat = s.conversations.find((c) => c.id === current.sharedConversationId && !c.archivedAt);
        if (!chat) {
          const name =
            current.mode === 'shared'
              ? current.name
              : `${current.name} · 第 ${current.history.length + 1} 次`;
          chat = {
            id: randomUUID(),
            kind: 'direct',
            name,
            avatar: agent.avatar,
            leaderId: agent.id,
            members: [agent.id],
            scheduleId: current.id,
            readSeq: 0,
            createdAt: now,
            updatedAt: now,
            workspace: current.workspace,
          } satisfies Conversation;
          s.conversations.push(chat);
          if (current.mode === 'shared') current.sharedConversationId = chat.id;
        }
        entry.conversationId = chat.id;
        entry.messageId = enqueue(s, chat.id, current.prompt).id;
      }
      recordAttempt(current, entry);
    });
  }
}

// Preserve the last execution result even after its conversation is archived or removed.
export function syncScheduleHistory(s: AppState) {
  for (const job of s.schedules)
    for (const entry of job.history) {
      if (!entry.messageId || ['completed', 'cancelled'].includes(entry.status)) continue;
      const delivery = s.deliveries.find((d) => d.messageId === entry.messageId);
      if (!delivery) {
        if (!['failed', 'interrupted'].includes(entry.status)) entry.status = 'cancelled';
        continue;
      }
      const run = delivery.runId && s.runs.find((r) => r.id === delivery.runId);
      if (delivery.state === 'discarded') entry.status = 'cancelled';
      else if (delivery.state === 'failed') entry.status = 'failed';
      else if (delivery.state === 'uncertain') entry.status = 'interrupted';
      else entry.status = run ? run.status : 'queued';
      entry.error = delivery.error ?? (run ? run.error : undefined);
    }
}
