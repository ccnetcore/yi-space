import { z } from 'zod';
import type { Service } from '../service';
import { repositoryLabel, type GitStatus } from '../../shared/workbench';
import type { Interaction } from '../../shared/types';
import { reasoningEfforts } from '../../shared/reasoning';
import { modelChoiceGroups, modelChoices } from '../../shared/model-catalog';

const id = z.string().min(1).max(128);
const toggle = z.object({ id, enabled: z.boolean() }).strict();
const questions = z
  .array(
    z.object({
      id,
      question: z.string(),
      header: z.string().optional(),
      isSecret: z.literal(false).optional(),
      options: z.array(z.object({ label: z.string(), description: z.string().optional() })).nullish(),
    }),
  )
  .min(1)
  .max(30);

export function webQuestion(interaction?: Interaction) {
  if (interaction?.kind !== 'questions' || interaction.state !== 'pending') return;
  const parsed = questions.safeParse(interaction.payload.questions);
  if (!parsed.success) return;
  return { id: interaction.id, freeText: interaction.method === 'item/tool/call', questions: parsed.data };
}
const schedule = z
  .object({
    name: z.string(),
    agentId: id,
    prompt: z.string(),
    nextAt: z.number(),
    mode: z.string(),
    intervalMinutes: z.number(),
    maxRuns: z.number().nullable(),
    repeatMode: z.string(),
    workspace: z.literal('').optional(),
  })
  .strict();
const commands = {
  'conversation.configureModel': z
    .object({
      id,
      settings: z
        .object({
          model: z.string().trim().min(1).max(200),
          reasoningEffort: z.enum(reasoningEfforts),
        })
        .strict()
        .nullable(),
    })
    .strict(),
  'interaction.respond': z
    .object({
      id,
      text: z.string().max(12000).optional(),
      answers: z.record(id, z.array(z.string().max(4000)).length(1)).optional(),
    })
    .strict(),
  'conversation.read': z.object({ id, seq: z.number().int().nonnegative() }).strict(),
  'conversation.pin': z.object({ id, pinned: z.boolean() }).strict(),
  'conversation.mute': z.object({ id, muted: z.boolean() }).strict(),
  'conversation.archive': id,
  'conversation.restore': id,
  'conversation.duplicate': id,
  'conversation.saveGroup': z
    .object({
      id: id.optional(),
      name: z.string().trim().min(1).max(40),
      members: z.array(id).min(1).max(30),
      leaderId: id,
    })
    .strict(),
  'conversation.updateGroup': z
    .object({
      id,
      announcement: z.string().max(4000),
      replyMode: z.enum(['leader', 'mentions', 'all']),
    })
    .strict(),
  'task.retry': z.object({ id, text: z.string().trim().min(1).max(8000) }).strict(),
  'task.delete': id,
  'memory.save': z
    .object({
      id: id.optional(),
      agentId: id,
      conversationId: id.optional(),
      text: z.string().max(4000),
      source: z.string().max(500),
      enabled: z.boolean(),
    })
    .strict(),
  'memory.delete': id,
  'schedule.create': schedule,
  'schedule.update': schedule.extend({ id }),
  'schedule.pause': z.object({ id, paused: z.boolean() }).strict(),
  'schedule.delete': id,
  'connection.update': toggle,
  'plugin.toggle': toggle,
  'agent.delete': id,
  'agent.save': z
    .object({
      id: id.optional(),
      name: z.string().max(60),
      description: z.string().max(500),
      avatar: z
        .string()
        .regex(/^builtin:[a-z]+$/)
        .optional(),
      memoryEnabled: z.boolean(),
      personality: z.string().max(16000).optional(),
      model: z.string().max(200),
    })
    .strict(),
  'message.rewind': z
    .object({ conversationId: id, messageId: id, lastSeq: z.number().int().positive() })
    .strict(),
  pat: z.object({ conversationId: id, agentId: id }).strict(),
};

const view = z
  .object({
    page: z.enum(['tasks', 'schedules', 'contacts', 'terminals', 'git', 'connections', 'plugins']),
    id: id.optional(),
  })
  .strict();

export function webSessions(service: Service, includeArchived = false) {
  const state = service.store.state;
  const processes = new Map(service.terminals.states().map((item) => [item.id, item]));
  const projects = new Map(state.terminalProjects.map(({ id, name }) => [id, name]));
  return state.terminals
    .filter((item) => includeArchived || !item.archivedAt)
    .map(
      ({ id, name, projectId, mode, engine, updatedAt, pinned, archivedAt, remoteEndpoint, listOrder }) => {
        const process = processes.get(id);
        return {
          id,
          name,
          projectId,
          project: projectId && projects.get(projectId),
          mode: mode ?? 'terminal',
          engine,
          updatedAt,
          pinned,
          archivedAt,
          remote: !!remoteEndpoint,
          listOrder,
          status: process?.status,
          turn: process?.turnStatus,
          pendingMode: process?.pendingMode,
          exitCode: process?.exitCode,
        };
      },
    );
}

async function workspaceView(service: Service, input: unknown, workAccess: boolean) {
  const { page, id } = view.parse(input);
  const state = service.store.state;
  switch (page) {
    case 'contacts': {
      const agent = state.agents.find((item) => !item.deleted && item.id === id);
      return {
        personality: agent?.personality,
        models: state.provider
          ? [...new Set([...modelChoices(state.provider).map((item) => item.id), ...state.provider.models, ...(state.provider.customModels ?? [])])]
          : [],
        modelGroups: state.provider
          ? modelChoiceGroups(state.provider).map(({ label, models }) => ({
              label,
              models: models.map(({ id, name, provider: owner, logo, multiplier, alsoListedIn }) => ({
                id,
                name,
                ...(owner ? { provider: owner } : {}),
                ...(logo ? { logo } : {}),
                ...(multiplier !== undefined ? { multiplier } : {}),
                ...(alsoListedIn?.length ? { alsoListedIn } : {}),
              })),
            }))
          : [],
        memories: state.memories
          .filter((item) => item.agentId === id)
          .map(({ id, agentId, conversationId, text, source, enabled }) => ({
            id,
            agentId,
            conversationId,
            text,
            source,
            enabled,
          })),
      };
    }
    case 'tasks': {
      const tasks = state.tasks.map(({ id, goal, agentId, conversationId, status, updatedAt }) => ({
        id,
        title: goal.slice(0, 160),
        agentId,
        conversationId,
        status,
        updatedAt,
        acp: false,
      }));
      const desktop = (workAccess ? state.acpTasks : []).map(
        ({ id, title, creatorId, targetId, chat, status, updatedAt, order }) => ({
          id,
          title: title.slice(0, 160),
          agentId: targetId,
          creatorId,
          order,
          conversationId: chat?.conversationId,
          status,
          updatedAt,
          acp: true,
        }),
      );
      const task = state.tasks.find((item) => item.id === id);
      const work = workAccess && state.acpTasks.find((item) => item.id === id);
      return {
        items: [...tasks, ...desktop].sort((left, right) => right.updatedAt - left.updatedAt),
        detail: task
          ? {
              goal: task.goal,
              result: task.result,
              verification: task.verification,
              unresolved: task.unresolved,
              plan: task.plan.map(({ step, status }) => ({ step, status })),
              changes: task.changes.slice(-50).map(({ at, text }) => ({ at, text })),
            }
          : work
            ? {
                goal: work.prompt,
                result: work.result,
                verification: work.acceptance,
                deliveryFailed: !!work.delivery?.error,
                waitReason: work.waitReason,
                attempt: work.attempt,
              }
            : undefined,
      };
    }
    case 'schedules':
      return state.schedules.map(
        ({
          id,
          name,
          prompt,
          agentId,
          repeatMode,
          intervalMinutes,
          maxRuns,
          mode,
          nextAt,
          paused,
          sharedConversationId,
          history,
        }) => ({
          id,
          name,
          prompt,
          agentId,
          repeatMode,
          intervalMinutes,
          maxRuns,
          mode,
          nextAt,
          paused,
          sharedConversationId,
          history: history.map(({ id, at, status, conversationId, messageId }) => ({
            id,
            at,
            status,
            conversationId,
            messageId,
          })),
        }),
      );
    case 'terminals':
      return webSessions(service);
    case 'connections':
      return service.connections
        .snapshot()
        .records.map(
          ({ id, name, kind, conversationId, targetKind, status, enabled, lastReceivedAt, lastSentAt }) => ({
            id,
            name,
            kind,
            conversationId,
            targetKind,
            status,
            enabled,
            lastReceivedAt,
            lastSentAt,
          }),
        );
    case 'plugins':
      return state.plugins.map(({ id, name, enabled, configured, kind, connected, installed }) => ({
        id,
        name,
        enabled,
        configured,
        kind,
        connected,
        installed,
      }));
    case 'git': {
      const repositories = state.repositories.map((repo) => ({ id: repo.id, name: repositoryLabel(repo) }));
      if (!repositories.some((repo) => repo.id === id)) return { repositories };
      const status = (await service.call('git.status', id)) as GitStatus;
      return {
        repositories,
        branch: status.branch,
        ahead: status.ahead,
        behind: status.behind,
        files: status.files.map(({ path, index, worktree, conflict }) => ({
          path,
          index,
          worktree,
          conflict,
        })),
        branches: status.branches.map(({ name, current }) => ({ name, current })),
        commits: status.commits.map(({ short, date, subject }) => ({ short, date, subject })),
      };
    }
  }
}

export async function webWorkspace(
  service: Service,
  action: { method: string; input?: unknown },
  workAccess = false,
) {
  const { method, input } = action;
  if (method === 'workspace.view') return workspaceView(service, input, workAccess);
  if (!Object.hasOwn(commands, method)) throw new Error('网页端不支持此操作');
  const parsed = commands[method as keyof typeof commands].safeParse(input);
  if (!parsed.success) throw new Error('请检查输入的内容');
  const state = service.store.state;
  let params: unknown = parsed.data;
  if (method === 'interaction.respond') {
    const data = commands[method].parse(input);
    const pending = webQuestion(state.interactions.find((item) => item.id === data.id));
    if (!pending) throw new Error('此问题请在桌面端处理');
    if (pending.freeText) {
      if (!data.text?.trim()) throw new Error('请填写回复');
      params = { id: data.id, text: data.text };
    } else {
      const answers = Object.fromEntries(
        pending.questions.map((question) => [question.id, data.answers?.[question.id]]),
      );
      if (Object.values(answers).some((answer) => !answer?.[0]?.trim())) throw new Error('请回答所有问题');
      params = { id: data.id, answers };
    }
  } else if (method === 'schedule.update') {
    const data = commands[method].parse(input);
    params = { ...data, workspace: state.schedules.find((job) => job.id === data.id)?.workspace };
  } else if (method === 'agent.save') {
    const data = commands[method].parse(input);
    const agent = state.agents.find((item) => item.id === data.id && !item.deleted);
    if (data.id && !agent) throw new Error('联系人不存在');
    params = {
      ...data,
      avatar: data.avatar ?? agent?.avatar,
      personality: data.personality ?? agent?.personality,
      workspace: agent?.workspace,
    };
  } else if (method === 'conversation.saveGroup') {
    const data = commands[method].parse(input);
    params = { ...data, avatar: state.conversations.find((chat) => chat.id === data.id)?.avatar };
  }
  const result = await service.call(method, params);
  if (result && typeof result === 'object' && 'id' in result && typeof result.id === 'string')
    return { id: result.id };
  return true;
}
