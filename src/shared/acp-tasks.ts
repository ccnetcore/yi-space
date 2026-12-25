import type { WorkEngine } from './work-engines';
import type { AppState, Conversation } from './types';

export const acpWorkerScope = '开发任务仅负责分配给你的功能、专项自测和回报，说明变更位置、验证及限制；不要自行合入主工作区。';

export type AcpTaskStatus =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'needs_review'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export interface AcpTask {
  id: string;
  projectId: string;
  creatorId: string;
  creatorInputId?: string;
  creatorStopped?: boolean;
  targetId: string;
  chat?: { conversationId: string; taskId: string; kind: Conversation['kind']; name: string };
  parentTaskId?: string;
  title: string;
  prompt: string;
  acceptance?: string;
  status: AcpTaskStatus;
  attempt: number;
  inputId: string;
  order: number;
  requestId?: string;
  result?: string;
  error?: string;
  waitReason?: 'approval' | 'question';
  report?: { status: 'completed' | 'failed' | 'waiting'; result: string };
  delivery?: {
    id: string;
    state: 'pending' | 'queued' | 'delivered';
    resumeTaskId?: string;
    error?: string;
    manual?: boolean;
  };
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
  readResultKey?: string;
}

export interface AcpAgent {
  id: string;
  name: string;
  engine: WorkEngine;
  remote?: boolean;
  model?: string;
  connected: boolean;
  working: boolean;
  queued: number;
}

export const acpTaskStatusLabels: Record<AcpTaskStatus, string> = {
  queued: '排队中',
  running: '执行中',
  waiting: '等待中',
  needs_review: '需确认',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
};

export const activeAcpTask = (task: AcpTask) =>
  ['queued', 'running', 'waiting', 'needs_review'].includes(task.status);

export interface AcpAgentReference {
  id?: string;
  name: string;
  kind?: 'contact' | 'direct' | 'group';
  engine?: WorkEngine;
  start?: number;
  label?: string;
}

export function chatDelegationTargets(state: Pick<AppState, 'agents' | 'conversations'>) {
  const agents = new Map(state.agents.filter((agent) => !agent.deleted).map((agent) => [agent.id, agent]));
  const conversations = state.conversations.filter((chat) => !chat.scheduleId);
  const archived = new Set(
    conversations.filter((chat) => chat.kind === 'direct' && chat.archivedAt).map((chat) => chat.members[0]),
  );
  const active = conversations
    .filter((chat) => !chat.archivedAt && chat.members.includes(chat.leaderId) && agents.has(chat.leaderId))
    .sort((left, right) => right.updatedAt - left.updatedAt);
  const direct = new Set(active.filter((chat) => chat.kind === 'direct').map((chat) => chat.members[0]));
  return [
    ...active.map((chat) => ({
      key: 'conversation:' + chat.id,
      kind: chat.kind,
      name: chat.name,
      avatar: chat.avatar,
      detail:
        chat.kind === 'group'
          ? `${chat.members.length} 位成员 · 群主 ${agents.get(chat.leaderId)!.name} 接单`
          : `${agents.get(chat.leaderId)!.name} · ${new Date(chat.updatedAt).toLocaleString()} · ${chat.id.slice(0, 6)}`,
    })),
    ...[...agents.values()]
      .filter((agent) => !archived.has(agent.id) || direct.has(agent.id))
      .map((agent) => ({
        key: 'contact:' + agent.id,
        kind: 'contact' as const,
        name: agent.name,
        avatar: agent.avatar,
        detail:
          (direct.has(agent.id) ? '使用最近创建的私聊' : '委派时新建私聊') +
          (agent.description ? ` · ${agent.description}` : ''),
      })),
  ];
}

export type ParsedAcpInput =
  | { kind: 'references'; agents: AcpAgentReference[]; body: string }
  | { kind: 'task'; taskId: string; title: string; creatorId: string; body: string }
  | { kind: 'result'; taskId: string; title: string; targetId: string; status: string; body: string }
  | { kind: 'plain'; text: string };

/** Parse YiSpace-wrapped ACP inputs (agent references, delegated tasks, task reports) for UI rendering. */
export function parseAcpInput(text: string): ParsedAcpInput {
  const reference = text.match(
    /^([\s\S]*)\n\n<yispace_agent_references>\n([^\n]+)\n[\s\S]*<\/yispace_agent_references>$/,
  );
  if (reference) {
    try {
      const agents = JSON.parse(reference[2]) as AcpAgentReference[];
      if (Array.isArray(agents) && agents.every(agent => typeof agent?.name === 'string'))
        return { kind: 'references', agents, body: reference[1] };
    } catch {
      return { kind: 'plain', text };
    }
  }
  const task = text.match(
    /^<yispace_task id="([^"]+)">\n\n任务标题 ([^\n]+)\n\n创建者会话 ID ([^\n]+)\n\n([\s\S]*)\n\n这是 YiSpace 委派给你的任务。[\s\S]*\n\n<\/yispace_task>$/,
  );
  if (task) return { kind: 'task', taskId: task[1], title: task[2], creatorId: task[3], body: task[4] };
  const result = text.match(
    /^<yispace_task_result id="([^"]+)">\n\n任务 ([^\n]+)\n\n执行者会话 ID ([^\n]+)\n\n状态 ([^\n]+)([\s\S]*)\n\n(?:请根据此回报继续处理原始请求。|这是 YiSpace 异步回报。)[\s\S]*\n\n<\/yispace_task_result>$/,
  );
  if (result) {
    return {
      kind: 'result',
      taskId: result[1],
      title: result[2],
      targetId: result[3],
      status: result[4],
      body: result[5].replace(/\n\n关联的上级任务 ID [^\n]+。如继续执行该任务[^\n]+$/, ''),
    };
  }
  return { kind: 'plain', text };
}

export function inlineAgentParts(body: string, agents: AcpAgentReference[]) {
  const parts: (string | AcpAgentReference)[] = [];
  let end = 0;
  for (const agent of agents) {
    const { start, label } = agent;
    if (start === undefined || !Number.isInteger(start) || start < end || typeof label !== 'string' ||
        !label.startsWith('@') || !body.startsWith(label, start))
      return undefined;
    parts.push(body.slice(end, start), agent);
    end = start + label.length;
  }
  parts.push(body.slice(end));
  return parts;
}

/** Show the task content while the ACP prompt retains routing and tool instructions. */
export function acpInputText(text: string) {
  const parsed = parseAcpInput(text);
  if (parsed.kind === 'references') {
    if (inlineAgentParts(parsed.body, parsed.agents)) return parsed.body;
    return parsed.agents.map((agent) => '@' + agent.name).join(' ') + '\n' + parsed.body;
  }
  if (parsed.kind === 'task') return '委派任务 · ' + parsed.title + '\n\n' + parsed.body;
  if (parsed.kind === 'result') return '任务回报 · ' + parsed.title + ' · ' + parsed.status + parsed.body;
  return parsed.text;
}
