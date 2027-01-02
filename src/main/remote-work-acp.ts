import { acpErrorFields, type AcpLog } from './acp-diagnostics';
import type { ContentBlock, PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk';
import { z } from 'zod';
import { acpControls, agyOptions } from './agy-options';
import { clientRequestHeaders } from '../shared/client-identity';
import type { RemotePermission } from '../shared/workbench';
import { executeLocalTool, toolsForPermission } from './remote-work-tools.mjs';
import { readTokenUsage, type ReportableTokenUsage } from './yxai-usage-report';

const toolCall = z.object({
  id: z.string().min(1).max(160),
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()),
});
const model = z.object({ id: z.string(), name: z.string().optional() });
const choice = z.object({ value: z.string(), name: z.string() });
const configOption = z.object({
  id: z.string(), category: z.string().nullish(), type: z.literal('select'), currentValue: z.string(),
  options: z.array(z.union([choice, z.object({ options: z.array(choice) })])),
});
const modelState = z.object({
  models: z.array(model).default([]), currentModelId: z.string().nullish(),
  configOptions: z.array(configOption).nullish(),
});
export function remoteOptions(info: z.infer<typeof modelState>) {
  return agyOptions(acpControls(info.configOptions ?? []), {
    id: 'model', kind: 'model', value: info.currentModelId ?? '',
    choices: info.models.map(item => ({ value: item.id, name: item.name ?? item.id })),
  });
}
const sessionInfo = modelState.extend({
  sessionId: z.string().uuid(),
  historyStorage: z.literal('client'),
  images: z.boolean().default(false),
});
function mergeRoundUsage(previous: ReportableTokenUsage | undefined, data: unknown) {
  const next = readTokenUsage(data);
  if (!next) return previous;
  if (!previous) return next;
  const merged = { ...previous, ...next };
  if (previous.totalTokens && !next.totalTokens) {
    const base = (previous.inputTokens ?? 0) + (previous.outputTokens ?? 0);
    const cache = (previous.cachedReadTokens ?? 0) + (previous.cachedWriteTokens ?? 0);
    const separateCache = cache > 0 && previous.totalTokens === base + cache;
    let total = previous.totalTokens;
    for (const field of ['inputTokens', 'outputTokens', 'cachedReadTokens', 'cachedWriteTokens'] as const) {
      if (previous[field] === undefined || next[field] === undefined) continue;
      if (field.startsWith('cached') && !separateCache) continue;
      total += next[field] - previous[field];
    }
    merged.totalTokens = Math.max((merged.inputTokens ?? 0) + (merged.outputTokens ?? 0), total);
  }
  return merged;
}

class RemoteRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export function remoteEndpoint(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('请填写完整的远程会话请求地址');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname === '/'
  )
    throw new Error('请输入包含会话路径的 HTTP(S) 地址，例如 http://127.0.0.1:8787/acp/api/sessions');
  return url.href.replace(/\/+$/, '');
}

async function* readEvents(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader(),
    decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      let match;
      while ((match = /\r?\n\r?\n/.exec(pending))) {
        const lines = pending.slice(0, match.index).split(/\r?\n/);
        pending = pending.slice(match.index + match[0].length);
        const event =
          lines
            .find((s) => s.startsWith('event:'))
            ?.slice(6)
            .trim() ?? 'message';
        const data = lines
          .filter((s) => s.startsWith('data:'))
          .map((s) => s.slice(5).trimStart())
          .join('\n');
        if (data) yield { event, data: JSON.parse(data) };
      }
      if (pending.length > 8_000_000) throw new Error('远程 ACP 事件过大');
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class RemoteWorkAcp {
  private id?: string;
  private active?: AbortController;
  private sessionPermission?: RemotePermission;
  private needsContext = true;
  constructor(
    private endpoint: string,
    private apiKey: string,
    private workspace: string,
    private runtime: string,
    private currentModelId: string,
    private permission: () => RemotePermission,
    private log?: AcpLog,
    private currentEffort?: string,
  ) {}
  get modelId() {
    return this.currentModelId;
  }
  private async request(path: string, body?: unknown, signal = AbortSignal.timeout(45000), method = 'POST') {
    const action = path.split('/')[2] || (method === 'DELETE' ? 'close' : 'open');
    const started = Date.now();
    const fields = () => ({ action, sessionId: this.id, elapsedMs: Date.now() - started });
    const res = await fetch(this.endpoint + path, {
      method,
      redirect: 'error',
      headers: clientRequestHeaders({
        Authorization: 'Bearer ' + this.apiKey,
        'Content-Type': 'application/json',
      }),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    }).catch(error => {
      this.log?.('http_error', { ...fields(), aborted: signal.aborted, ...acpErrorFields(error) });
      throw error;
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      this.log?.('http_error', { ...fields(), status: res.status, ...acpErrorFields(error?.error?.message ?? error?.error) });
      throw new RemoteRequestError(
        res.status,
        res.status === 401
          ? 'API Key 无效，请检查此远程服务的密钥'
          : String(error?.error?.message ?? error?.error ?? '远程 ACP 请求失败') + ' (HTTP ' + res.status + ')',
      );
    }
    return res;
  }
  async open() {
    const permission = this.permission();
    const res = await this.request('', {
      modelId: this.currentModelId,
      clientEnv: { os: process.platform, shell: process.platform === 'win32' ? 'powershell' : 'sh', cwd: this.workspace },
      tools: toolsForPermission(permission),
    });
    const data = await res.json();
    if (data.historyStorage !== 'client') throw new Error('请将远程 ACP 服务端更新到支持本地聊天记录的版本。');
    const info = sessionInfo.parse(data);
    const catalog = remoteOptions(info);
    const modelId = catalog.resolveModel(this.currentModelId, this.currentEffort);
    try {
      if ((info.currentModelId || info.models.length) && info.currentModelId !== modelId) {
        const applied = await this.request('/' + info.sessionId + '/model', { modelId });
        const state = modelState.parse(await applied.json());
        if (state.currentModelId !== modelId) throw new Error('远程 ACP 未恢复此前使用的模型 ' + modelId);
        Object.assign(info, state);
      }
      const effort = remoteOptions(info).nativeEffort;
      if (effort && this.currentEffort && effort.value !== this.currentEffort &&
          effort.choices.some(choice => choice.value === this.currentEffort)) {
        const applied = await this.request('/' + info.sessionId + '/config', { configId: effort.id, value: this.currentEffort });
        Object.assign(info, modelState.parse(await applied.json()));
        if (remoteOptions(info).nativeEffort?.value !== this.currentEffort) throw new Error('远程 ACP 未恢复思考等级');
      }
    } catch (error) {
      await this.request('/' + info.sessionId, undefined, AbortSignal.timeout(3000), 'DELETE')
        .then(r => r.body?.cancel()).catch(() => {});
      throw error;
    }
    this.sessionPermission = permission;
    this.id = info.sessionId;
    this.log?.('remote_opened', { sessionId: this.id }, 'info');
    this.currentModelId = info.currentModelId ?? modelId;
    this.currentEffort = remoteOptions(info).nativeEffort?.value;
    this.needsContext = true;
    return info;
  }
  async configure(value: string, effortId?: string) {
    const body = effortId ? { configId: effortId, value } : { modelId: value };
    const state = modelState.parse(
      await (await this.sessionRequest(effortId ? 'config' : 'model', body, AbortSignal.timeout(45000))).json(),
    );
    if (!effortId && state.currentModelId !== value) throw new Error('远程 ACP 未切换至所选模型 ' + value);
    this.currentModelId = state.currentModelId ?? this.currentModelId;
    this.currentEffort = remoteOptions(state).nativeEffort?.value;
    return state;
  }
  private async sessionRequest(action: string, body: object, signal: AbortSignal, context?: () => {role:string;text:string}[]) {
    const send = () => this.request('/' + this.id + '/' + action,
      context && this.needsContext ? {...body,context:context()} : body,signal);
    try {
      return await send();
    } catch (error) {
      // Only a definite missing session is safe to retry. A broken stream may already have executed work.
      if (!(error instanceof RemoteRequestError) || error.status !== 404 || !this.id || signal.aborted)
        throw error;
      if ('toolResults' in body) throw new Error('工具已在本机执行，远程会话已中断。本轮已停止，可在下一条消息中继续。');
      await this.open();
      signal.throwIfAborted();
      return send();
    }
  }
  async cancel() {
    const active = this.active;
    if (!active) return;
    active.abort();
    await this.request('/' + this.id + '/cancel', {}, AbortSignal.timeout(5000)).then((r) =>
      r.body?.cancel(),
    );
  }
  async close() {
    if (this.id)
      await this.request('/' + this.id, undefined, AbortSignal.timeout(3000), 'DELETE')
        .then((r) => r.body?.cancel())
        .catch(() => {});
    this.id = undefined;
  }
  async prompt(
    blocks: ContentBlock[],
    update: (event: SessionUpdate) => void,
    context = (): {role:string;text:string}[] => [],
    onUsage?: (usage: ReportableTokenUsage) => void,
  ): Promise<PromptResponse> {
    const turn = new AbortController();
    this.active = turn;
    const images = blocks.filter((b) => b.type === 'image').map(({ mimeType, data }) => ({ mimeType, data }));
    let body: object = {
      text: blocks
        .map((b) => (b.type === 'text' ? b.text : b.type === 'resource_link' ? b.name : ''))
        .filter(Boolean)
        .join('\n'),
      images,
      includeWire: false,
    };
    const seen = new Set<string>();
    let stage = 'prepare';
    let events = 0;
    const started = Date.now();
    try {
      if (!this.id || this.sessionPermission !== this.permission()) {
        await this.close();
        turn.signal.throwIfAborted();
        await this.open();
        turn.signal.throwIfAborted();
      }
      for (let round = 0; round < 40; round++) {
        stage = 'request';
        const response = await this.sessionRequest('turn', body, turn.signal, round === 0 ? context : undefined);
        this.needsContext = false;
        stage = 'stream';
        if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream'))
          throw new Error('远程 ACP 未返回事件流');
        const calls = new Map<string, z.infer<typeof toolCall>>();
        let stop: PromptResponse['stopReason'] | undefined;
        let roundUsage: ReportableTokenUsage | undefined;
        try {
          for await (const { event, data } of readEvents(response.body)) {
            events++;
            if (event === 'error') stage = 'server_event';
            if (event === 'session_info_update' && typeof data?.title === 'string')
              update({ sessionUpdate: 'session_info_update', title: data.title });
            if (event === 'message' || event === 'thought')
              update({
                sessionUpdate: event === 'thought' ? 'agent_thought_chunk' : 'agent_message_chunk',
                content: { type: 'text', text: z.string().parse(data.text) },
              });
            if (event === 'usage' && data && typeof data === 'object') {
              if (Number.isFinite(data.used) && Number.isFinite(data.size) && data.size > 0)
                update({ sessionUpdate: 'usage_update', used: data.used, size: data.size });
              roundUsage = mergeRoundUsage(roundUsage, data);
            }
            if (event === 'error') throw new Error(String(data.message));
            if (event === 'tool_call') {
              const call = toolCall.parse(data);
              calls.set(call.id, call);
            }
            if (event === 'done') {
              roundUsage = mergeRoundUsage(roundUsage, data);
              for (const call of z.array(toolCall).parse(data.toolCalls ?? [])) calls.set(call.id, call);
              stop = z
                .enum(['end_turn', 'cancelled', 'refusal', 'max_tokens', 'max_turn_requests'])
                .parse(data.stopReason);
              break;
            }
          }
        } finally {
          if (roundUsage) onUsage?.(roundUsage);
        }
        if (!stop) throw new Error('远程连接中断，本轮未完成');
        if (stop !== 'end_turn' || !calls.size) return { stopReason: stop };
        stage = 'tools';
        const results = [];
        for (const call of calls.values()) {
          turn.signal.throwIfAborted();
          if (seen.has(call.id)) throw new Error('收到重复的工具调用，已停止本轮执行');
          seen.add(call.id);
          update({
            sessionUpdate: 'tool_call',
            toolCallId: call.id,
            title: call.name + ' · ' + String(call.arguments.path ?? call.arguments.command ?? '.'),
            status: 'in_progress',
          });
          const result = await executeLocalTool(this.workspace, call, turn.signal, this.runtime, this.permission());
          update({
            sessionUpdate: 'tool_call_update',
            toolCallId: call.id,
            status: result.isError ? 'failed' : 'completed',
            rawOutput: result.output,
          });
          results.push({ id: call.id, name: call.name, ...result });
        }
        body = { toolResults: results, includeWire: false };
      }
      return { stopReason: 'max_turn_requests' };
    } catch (error) {
      if (!turn.signal.aborted) this.log?.('turn_failed', { sessionId: this.id, stage, events, elapsedMs: Date.now() - started, ...acpErrorFields(error) });
      if (turn.signal.aborted) return { stopReason: 'cancelled' };
      throw error;
    } finally {
      this.active = undefined;
    }
  }
}
