import { z } from 'zod';
import { acpModelChoiceGroups } from '../../shared/model-catalog';
import type { Provider } from '../../shared/types';
import { engineIds, workEngines } from '../../shared/work-engines';
import type { AcpConfigUpdate, AcpSnapshot, TerminalEvent, TerminalRecord, WorkMode } from '../../shared/workbench';
import type { Service } from '../service';
import { importWebFiles, submitOnce, webFiles } from './web-chat';
import { webSessions } from './web-workspace';

const id = z.string().min(1).max(256);
const mode = z.enum(['terminal', 'acp']);
const size = { cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) };
const current = { id, watch: z.uuid() };
const action = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({ op: z.literal('create'), projectId: id, engine: z.enum(engineIds), mode }),
  z.strictObject({
    op: z.literal('delegate'),
    id,
    targetId: id,
    requestId: z.uuid(),
    title: z.string().trim().min(1).max(200),
    prompt: z.string().trim().min(1).max(100000),
    acceptance: z.string().trim().max(10000).optional(),
  }),
  z.strictObject({
    op: z.literal('task'),
    id,
    taskId: id,
    action: z.enum(['cancel', 'complete', 'retry', 'redeliver', 'reorder']),
    prompt: z.string().trim().min(1).max(100000).optional(),
    beforeId: id.optional(),
  }),
  z.strictObject({ op: z.literal('restore'), id }),
  z.strictObject({ op: z.literal('rename'), id, name: z.string().trim().min(1).max(80) }),
  z.strictObject({ op: z.literal('order'), id, position: z.enum(['first', 'last', 'pin']) }),
  z.strictObject({ op: z.literal('switch'), id, mode }),
  z.strictObject({ op: z.enum(['stop', 'restart', 'archive', 'newChat']), id }),
  z.strictObject({ op: z.literal('close'), ...current }),
  z.strictObject({ op: z.literal('open'), ...current, ...size }),
  z.strictObject({ op: z.literal('resize'), ...current, ...size }),
  z.strictObject({ op: z.literal('write'), ...current, data: z.string().min(1).max(100000) }),
  z.strictObject({ op: z.literal('acp'), ...current }),
  z.strictObject({ op: z.literal('state'), ...current, before: id.optional(), from: id.optional() }),
  z.strictObject({ op: z.literal('image'), ...current, imageId: id }),
  z.strictObject({
    op: z.literal('send'),
    ...current,
    clientId: z.uuid().optional(),
    text: z.string().trim().max(128000),
    files: webFiles,
    mentions: z.array(id).max(30).optional(),
  }),
  z.strictObject({ op: z.literal('approve'), ...current, requestId: id, optionId: id }),
  z.strictObject({
    op: z.literal('answer'),
    ...current,
    requestId: id,
    answers: z.record(id, z.string().max(32000)).optional(),
  }),
  z.strictObject({
    op: z.literal('configure'),
    ...current,
    configId: id,
    value: z.string().min(1).max(1024),
  }),
  z.strictObject({ op: z.literal('sendQueuedNow'), ...current, promptId: id }),
  z.strictObject({ op: z.enum(['cancel', 'stopTurns', 'resumeQueue', 'clearQueue']), ...current }),
]);

function acpModelGroups(
  record: TerminalRecord,
  view: AcpConfigUpdate | undefined,
  provider: Provider | undefined,
) {
  const modelOption = view?.options?.find((option) => option.kind === 'model');
  const reported = modelOption?.choices?.map(({ value, name }) => ({ value, name })) ?? [];
  if (!provider) {
    return reported.length
      ? [{ label: '本地工具模型库', models: reported.map(({ value, name }) => ({ id: value, name })) }]
      : [];
  }
  const protocol = record.remoteEndpoint ? 'AntigravityAcp' : (workEngines[record.engine]?.protocol ?? 'Responses');
  return acpModelChoiceGroups(provider, protocol, reported).map(({ label, models }) => ({
    label,
    models: models.map(({ id, name, provider: owner, logo, multiplier, alsoListedIn }) => ({
      id,
      name,
      ...(owner ? { provider: owner } : {}),
      ...(logo ? { logo } : {}),
      ...(multiplier !== undefined ? { multiplier } : {}),
      ...(alsoListedIn?.length ? { alsoListedIn } : {}),
    })),
  }));
}

function publicOptions(options: AcpSnapshot['options']) {
  return options?.map(({ id, kind, value, choices }) => ({
    id, kind, value, choices: choices.map(({ value, name }) => ({ value, name })),
  }));
}

function snapshot(
  view: AcpSnapshot | undefined,
  before?: string,
  from?: string,
  modelGroups?: ReturnType<typeof acpModelGroups>,
) {
  if (!view) return { connected: false, entries: [], queued: [] };
  let index = before ? view.entries.findIndex((entry) => entry.id === before) : view.entries.length;
  const start = !before && from ? view.entries.findIndex((entry) => entry.id === from) : 0;
  let cursor = view.entries.at(-1)?.id;
  let foundPrompt = false;
  const entries = [];
  let remaining = 360000;
  while (index > Math.max(0, start) && entries.length < 80) {
    const { id, kind, text, title, status, output, images, createdAt, turnResult, edits } =
      view.entries[index - 1];
    const entry = {
      id,
      kind,
      createdAt,
      title: title?.slice(0, 2000),
      status,
      text: text.slice(0, 128000),
      output: output?.slice(0, 64000),
      truncated: text.length > 128000 || (output?.length ?? 0) > 64000,
      images: images?.map(({ id, name }) => ({ id, name })),
      edits: edits?.slice(0, 100).map(({ path }) => ({ path })),
      turnResult: turnResult && {
        status: turnResult.status,
        reason: turnResult.status === 'failed' ? turnResult.reason.slice(0, 2000) : undefined,
      },
    };
    remaining -= JSON.stringify(entry).length;
    if (remaining < 0 && entries.length) break;
    if (status === 'in_progress' || (view.working && !foundPrompt)) cursor = id;
    if (kind === 'user') foundPrompt = true;
    entries.push(entry);
    index--;
  }
  const page = { entries: entries.reverse(), hasMore: index > 0 };
  if (before) return page;
  const {
    working,
    connected,
    queuePaused,
    sendingNowId,
    lastTurnStatus,
    turnStartedAt,
    turnDurationMs,
    usage,
  } = view;
  return {
    ...page,
    cursor,
    working,
    connected,
    queuePaused,
    sendingNowId,
    lastTurnStatus,
    turnStartedAt,
    turnDurationMs,
    usage: usage && { used: usage.used, size: usage.size },
    queued: view.queued.map(({ id, text }) => ({ id, text: text.slice(0, 2000) })),
    options: publicOptions(view.options),
    ...(modelGroups ? { modelGroups } : {}),
    approvals: view.approvals?.map(({ id, title, detail, options }) => ({
      id,
      title,
      detail,
      options: options.map(({ optionId, name }) => ({ optionId, name })),
    })),
    localQuestion: view.questions?.some((form) => form.fields.some((field) => field.secret)),
    questions: view.questions
      ?.filter((form) => !form.fields.some((field) => field.secret))
      .map(({ id, message, async, fields }) => ({
        id,
        message,
        async,
        fields: fields.map(({ id, title, description, options, required, noteFor }) => ({
          id,
          title,
          description,
          required,
          noteFor,
          secret: false,
          options: options?.map(({ value, label, description }) => ({ value, label, description })),
        })),
      })),
  };
}

type Subscription = { id: string; watch: string; mode: WorkMode };

export class WebWork {
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly updates = new Map<string, AcpSnapshot['options']>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly service: Service,
    private enabled: boolean,
    private readonly changed: () => void,
    private readonly emit: (peer: string, event: Record<string, unknown>) => void,
  ) {
    service.terminals.on('changed', changed);
    service.terminals.on('data', this.data);
    service.terminals.on('work-update', this.update);
    service.store.on('changed', this.checkAccess);
  }

  private readonly checkAccess = () => {
    if (this.service.store.state.settings.signedOut) this.revoke();
  };

  private revoke() {
    for (const [peer, { watch }] of this.subscriptions) this.emit(peer, { type: 'revoked', watch });
    this.subscriptions.clear();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.updates.clear();
  }

  setAccess(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled) this.revoke();
  }

  detach(peer: string) {
    this.subscriptions.delete(peer);
  }

  dispose() {
    this.service.terminals.off('changed', this.changed);
    this.service.terminals.off('data', this.data);
    this.service.terminals.off('work-update', this.update);
    this.service.store.off('changed', this.checkAccess);
    this.setAccess(false);
  }

  private readonly data = ({ id, sequence, data }: TerminalEvent) => {
    if (!this.enabled || this.service.store.state.settings.signedOut) return;
    for (const [peer, sub] of this.subscriptions) {
      if (sub.id === id && sub.mode === 'terminal')
        this.emit(peer, { type: 'data', watch: sub.watch, sequence, data });
    }
  };

  private configuration(id: string, options: AcpSnapshot['options']) {
    const { terminals, provider } = this.service.store.state;
    const record = terminals.find(item => item.id === id);
    return { options: publicOptions(options),
      ...(record && provider && { modelGroups: acpModelGroups(record, { options }, provider) }) };
  }

  private readonly update = (id: string, config?: AcpConfigUpdate) => {
    if (!this.enabled || ![...this.subscriptions.values()].some((sub) => sub.id === id && sub.mode === 'acp'))
      return;
    if (!this.updates.has(id) || this.updates.get(id)) this.updates.set(id, config?.options);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      for (const [peer, sub] of this.subscriptions) {
        if (sub.mode === 'acp' && this.updates.has(sub.id)) {
          const options = this.updates.get(sub.id);
          this.emit(peer, { type: 'update', watch: sub.watch, ...(options && this.configuration(sub.id, options)) });
        }
      }
      this.updates.clear();
    }, 120);
  };

  async call(peer: string, input: unknown) {
    const state = this.service.store.state;
    if (state.settings.signedOut) throw new Error('请先在本机登录 YiSpace');
    const request = action.parse(input);
    z.uuid().parse(peer);
    if (request.op === 'list')
      return {
        enabled: this.enabled,
        items: webSessions(this.service, this.enabled),
        projects: this.enabled ? state.terminalProjects.map(({ id, name }) => ({ id, name })) : [],
      };
    if (request.op === 'close') {
      if (this.subscriptions.get(peer)?.watch === request.watch) this.detach(peer);
      return true;
    }
    if (!this.enabled) throw new Error('请在本机允许网页操作终端与桌面端');
    const invoke = (method: string, params: unknown) => this.service.call(method, params);
    if (request.op === 'create') {
      const { projectId, engine, mode } = request;
      if (!state.terminalProjects.some((item) => item.id === projectId)) throw new Error('项目不存在');
      const created = (await invoke('terminal.session.create', {
        projectId,
        engine,
        mode,
      })) as TerminalRecord;
      return { id: created.id };
    }
    const { id } = request;
    const record = state.terminals.find((item) => item.id === id);
    if (!record || !!record.archivedAt !== (request.op === 'restore'))
      throw new Error('会话状态已变更，请刷新后重试');
    if (!('watch' in request)) {
      switch (request.op) {
        case 'delegate': {
          const { targetId, requestId, title, prompt, acceptance } = request;
          if (
            !state.terminals.some(
              (target) =>
                target.id === targetId &&
                target.id !== id &&
                target.mode === 'acp' &&
                !target.archivedAt &&
                target.projectId === record.projectId,
            )
          )
            throw new Error('请在同一项目中选择执行者');
          const task = (await invoke('terminal.tasks.create', {
            id,
            input: { targetId, requestId, title, prompt, acceptance },
          })) as { id: string };
          return { taskId: task.id };
        }
        case 'task': {
          const { taskId, action, prompt, beforeId } = request;
          if (
            record.mode !== 'acp' ||
            !state.acpTasks.some(
              (task) => task.id === taskId && (task.creatorId === id || task.targetId === id),
            )
          )
            throw new Error('任务不属于当前会话');
          await invoke(`terminal.tasks.${action}`, { id, taskId, prompt, beforeId });
          break;
        }
        case 'restore':
          await invoke('terminal.restore', { id, open: false });
          break;
        case 'rename':
          await invoke('terminal.session.rename', { id, name: request.name });
          break;
        case 'order':
          await invoke('terminal.session.order', { id, position: request.position });
          break;
        case 'switch':
          await invoke('terminal.switch', { id, mode: request.mode });
          break;
        case 'newChat':
          return { id: ((await invoke('terminal.acp.newChat', id)) as TerminalRecord).id };
        default:
          await invoke(`terminal.${request.op}`, id);
      }
      return true;
    }
    const terminal = request.op === 'open' || request.op === 'write' || request.op === 'resize';
    const mode = terminal ? 'terminal' : 'acp';
    if ((record.mode ?? 'terminal') !== mode) throw new Error('会话模式已变更，请重新打开');
    const { watch } = request;
    const opening = request.op === 'open' || request.op === 'acp';
    if (opening) {
      this.detach(peer);
      this.subscriptions.set(peer, { id, watch, mode });
    }
    const sub = this.subscriptions.get(peer);
    const check = () => {
      if (
        !this.enabled ||
        !sub ||
        sub.id !== id ||
        sub.watch !== watch ||
        sub.mode !== mode ||
        this.subscriptions.get(peer) !== sub ||
        this.service.store.state.settings.signedOut
      )
        throw new Error('会话已关闭，请重新打开');
    };
    check();
    const getState = async () => {
      const view = (await invoke('terminal.acp.state', id)) as AcpSnapshot | undefined;
      check();
      return view;
    };
    try {
      switch (request.op) {
        case 'open': {
          const buffer = (await invoke('terminal.open', { id, cols: request.cols, rows: request.rows })) as {
            data: string;
            sequence: number;
            truncated: boolean;
          };
          check();
          return { data: buffer.data, sequence: buffer.sequence, truncated: buffer.truncated };
        }
        case 'write':
          return invoke('terminal.write', { id, data: request.data });
        case 'resize':
          return invoke('terminal.resize', { id, cols: request.cols, rows: request.rows });
        case 'acp': {
          const view = (await invoke('terminal.acp.open', id)) as AcpSnapshot;
          check();
          return snapshot(view, undefined, undefined, acpModelGroups(record, view, state.provider));
        }
        case 'state': {
          const view = await getState();
          return snapshot(
            view,
            request.before,
            request.from,
            request.before ? undefined : acpModelGroups(record, view, state.provider),
          );
        }
        case 'image': {
          const image = await invoke('terminal.acp.image', { id, imageId: request.imageId });
          check();
          if (
            typeof image !== 'string' ||
            !/^data:image\/(png|jpeg|webp);base64,/.test(image) ||
            image.length > 4100000
          )
            throw new Error('请在桌面端查看此图片');
          return image;
        }
        case 'send': {
          const key = request.clientId && 'acp:' + id + ':' + request.clientId;
          await submitOnce(this.service, key, async () => {
            const attachments = await importWebFiles(this.service, request.files);
            check();
            await invoke('terminal.acp.send', {
              id,
              text: request.text,
              attachments,
              mentions: request.mentions,
            });
          });
          break;
        }
        case 'answer': {
          const form = (await getState())?.questions?.find((form) => form.id === request.requestId);
          if (!form || form.fields.some((field) => field.secret)) throw new Error('请在本机处理此问题');
          await invoke('terminal.acp.answer', { id, requestId: request.requestId, answers: request.answers });
          break;
        }
        case 'approve': {
          const approval = (await getState())?.approvals?.find((item) => item.id === request.requestId);
          if (!approval?.options.some((option) => option.optionId === request.optionId))
            throw new Error('此审批选项已失效');
          await invoke('terminal.acp.approve', {
            id,
            requestId: request.requestId,
            optionId: request.optionId,
          });
          break;
        }
        case 'configure': {
          const view = await getState();
          const option = view?.options?.find((item) => item.id === request.configId);
          const allowedInOption = option?.choices.some((choice) => choice.value === request.value);
          const allowedInCatalog =
            option?.kind === 'model' &&
            acpModelGroups(record, view, state.provider).some((group) =>
              group.models.some((model) => model.id === request.value),
            );
          if (!option || (!allowedInOption && !allowedInCatalog))
            throw new Error('此配置选项不可用');
          const confirmed = await invoke('terminal.acp.configure', {
            id, configId: request.configId, value: request.value, optionsOnly: true,
          }) as Pick<AcpSnapshot, 'options'>;
          check();
          this.update(id, confirmed);
          return this.configuration(id, confirmed?.options);
        }
        case 'sendQueuedNow':
          await invoke('terminal.acp.sendQueuedNow', { id, promptId: request.promptId });
          break;
        default:
          await invoke(`terminal.acp.${request.op}`, id);
      }
      this.update(id);
      return true;
    } catch (error) {
      if (opening && this.subscriptions.get(peer) === sub) this.detach(peer);
      if (
        opening &&
        error instanceof Error &&
        /^(ACP 环境未就绪|请安装或更新 Antigravity CLI|未找到 .* 命令)/.test(error.message)
      )
        throw new Error('请先在本机安装并检查对应的 CLI 和桌面端适配器');
      throw error;
    }
  }
}
