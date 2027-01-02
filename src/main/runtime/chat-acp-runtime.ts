import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable, Writable } from 'node:stream';
import {
  client, ndJsonStream, RequestError, CreateElicitationRequest, ElicitationPropertySchema,
  type ClientConnection, ContentBlock, SessionUpdate, StateUpdate, IdleStateUpdate, PlanUpdateContent, ToolCallContent, type CreateElicitationResponse,
} from '@agentclientprotocol/sdk/experimental/v2';
import { CLIENT_VERSION, clientRequestHeaders } from '../../shared/client-identity';
import { DEFAULT_REASONING_EFFORT } from '../../shared/reasoning';
import { DEFAULT_REQUEST_RETRIES } from '../../shared/provider';
import type { PluginTools } from '../plugins/plugin-tools';
import { acpRequestError } from '../acp-turn-result';
import { readTokenUsage } from '../yxai-usage-report';
import { RpcError, type AgentRuntime, type RuntimeEvent, type RuntimeInput, type RuntimeOptions } from './agent-runtime';
import { ChatMcp } from './chat-mcp';
import { RuntimeOutput } from './runtime-output';
import type { ToolInfo } from '../../shared/tool-info';
import type { TaskAction } from '../../shared/types';

type Done = Extract<RuntimeEvent, { type: 'done' }>;
type ToolResult = Awaited<ReturnType<PluginTools['call']>>;
type Message = { text: string; phase?: 'commentary' | 'partial_answer' | 'final_answer' };
type ToolTrace = { name: string; detail: string; info?: ToolInfo; action?: TaskAction };
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};
const setupTimeout = () => ({ cancellationSignal: AbortSignal.timeout(45000), stopWaitingOnCancel: true });

export class ChatAcpRuntime implements AgentRuntime {
  onEvent: (event: RuntimeEvent) => void = () => {};
  private mcp: ChatMcp;
  private child?: ChildProcessWithoutNullStreams;
  private connection?: ClientConnection;
  private exited?: Promise<void>;
  private closing?: Promise<void>;
  private sessionId?: string;
  private active = false;
  private finished = false;
  private actionCommitted = false;
  private endSignal = new AbortController();
  private stopDeadline?: NodeJS.Timeout;
  private failure?: string;
  private messages = new Map<string, Message>();
  private thoughts = new Set<string>();
  private tools = new Map<string, ToolTrace>();
  private terminals = new Map<string, string>();
  private terminalDecoders = new Map<string, TextDecoder>();
  private answers = new Map<string, (result: unknown) => void>();
  private output = new RuntimeOutput(event => this.dispatch(event));
  get pid(): number | undefined {
    return this.child?.pid;
  }

  constructor(private options: RuntimeOptions) {
    this.mcp = new ChatMcp(async (name, args, signal) => {
      if (name === 'yibot_action' && this.active && !this.finished && !this.actionCommitted) {
        const result = await this.interaction('item/tool/call', { tool: name, arguments: args }, signal);
        if (result) return result as ToolResult;
      }
      return { success: false, contentItems: [{ type: 'inputText', text: '此操作未执行。' }] };
    }, async signal => {
      if (!this.actionCommitted) return;
      // At the next native sampling boundary Codex has recorded the successful MCP result.
      // Hold this hook until the native interrupt has actually ended foreground work.
      const finished = AbortSignal.any([signal, this.endSignal.signal]);
      if (finished.aborted) return;
      const stopped = new Promise<void>(resolve => finished.addEventListener('abort', () => resolve(), { once: true }));
      await this.cancel();
      await stopped;
    });
  }

  private emit(event: RuntimeEvent) {
    this.output.emit(event);
  }

  private dispatch(event: RuntimeEvent) {
    const sanitize = (value: unknown): unknown => {
      if (typeof value === 'string') {
        const safe = this.options.apiKey ? value.replaceAll(this.options.apiKey, '[REDACTED]') : value;
        return safe.replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [REDACTED]');
      }
      if (Array.isArray(value)) return value.map(sanitize);
      return value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([key, v]) => [key, sanitize(v)])) : value;
    };
    this.onEvent(sanitize(event) as RuntimeEvent);
  }

  private interaction(method: string, payload: Record<string, unknown>, signal?: AbortSignal) {
    const requestId = randomUUID();
    return new Promise<unknown>(resolve => {
      const abort = () => {
        this.answers.delete(requestId);
        this.emit({ type: 'resolved', requestId });
        resolve(undefined);
      };
      if (signal?.aborted) { resolve(undefined); return; }
      signal?.addEventListener('abort', abort, { once: true });
      this.answers.set(requestId, result => {
        signal?.removeEventListener('abort', abort);
        resolve(result);
      });
      this.emit({ type: 'interaction', method, requestId, payload });
    });
  }

  private async question(params: CreateElicitationRequest, signal: AbortSignal): Promise<CreateElicitationResponse> {
    if (!this.active || !CreateElicitationRequest.isForm(params) ||
        !('sessionId' in params) || params.sessionId !== this.sessionId) return { action: 'cancel' };
    const questions = [];
    const notes = new Map<string, string>();
    for (const [id, field] of Object.entries(params.requestedSchema.properties ?? {})) {
      if (!ElicitationPropertySchema.isString(field)) return { action: 'decline' };
      const meta = record(field._meta?.codex);
      if (meta.role === 'user_note' && typeof meta.questionId === 'string') { notes.set(meta.questionId, id); continue; }
      const options = field.oneOf?.map(option => ({ label: option.title, value: option.const, description: option.description })) ??
        field.enum?.map(value => ({ label: value, value, description: '' }));
      questions.push({ id, header: field.description || id, question: field.title || params.message,
        isSecret: meta.isSecret === true, options });
    }
    const response = record(await this.interaction('item/tool/requestUserInput', { questions }, signal));
    if (!response.answers) return { action: 'cancel' };
    const content: Record<string, string> = {};
    for (const q of questions) {
      const values = record(record(response.answers)[q.id]).answers;
      if (!Array.isArray(values) || !values.length) continue;
      const [answer, ...extra] = values.map(String);
      content[q.id] = q.options?.find(o => o.label === answer)?.value ?? answer;
      if (extra.length && notes.has(q.id)) content[notes.get(q.id)!] = extra.join('\n');
    }
    return { action: 'accept', content };
  }

  private async connect() {
    const o = this.options;
    await Promise.all([mkdir(o.home, { recursive: true }), mkdir(o.cwd, { recursive: true })]);
    this.endSignal.signal.throwIfAborted();
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA',
      'LOCALAPPDATA', 'COMSPEC', 'HOMEDRIVE', 'HOMEPATH']) if (process.env[key]) env[key] = process.env[key];
    const config = {
      model: o.model, model_provider: 'yibot',
      ...(o.reasoningEffort !== 'default' && { model_reasoning_effort: o.reasoningEffort ?? DEFAULT_REASONING_EFFORT }),
      model_providers: { yibot: { name: 'YiSpace provider', base_url: o.baseUrl, env_key: 'YISPACE_RUNTIME_KEY',
        http_headers: clientRequestHeaders({}),
        wire_api: 'responses', requires_openai_auth: false, supports_websockets: false,
        request_max_retries: o.requestRetries ?? DEFAULT_REQUEST_RETRIES,
        stream_max_retries: o.requestRetries ?? DEFAULT_REQUEST_RETRIES, stream_idle_timeout_ms: 600000 } },
      approval_policy: 'never', sandbox_mode: 'danger-full-access', approvals_reviewer: 'user',
      windows: { sandbox: 'unelevated' }, agents: { enabled: false, interrupt_message: false }, analytics: { enabled: false },
      hooks: { PreModelRequest: [{ hooks: [{ type: 'mcp_tool', server: 'chat', tool: 'yispace_before_model_request' }] }] },
      web_search: 'disabled', features: { memories: false, unbounded_connection_retries: false, default_mode_request_user_input: true },
      shell_environment_policy: { exclude: ['YISPACE_RUNTIME_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_CONFIG', 'ELECTRON_RUN_AS_NODE'],
        ...(o.meetingConfig && { set: { TMEET_CLI_CONFIG_DIR: o.meetingConfig } }) },
    };
    Object.assign(env, { ELECTRON_RUN_AS_NODE: '1', YISPACE_CHAT_ACP: '1', NO_BROWSER: '1', INITIAL_AGENT_MODE: 'agent-full-access', CODEX_ACP_PROMPT_SUGGESTIONS: 'false',
      NO_PROXY: '127.0.0.1,localhost,::1',
      MODEL_PROVIDER: 'yibot', CODEX_HOME: o.home, CODEX_PATH: o.executable, CODEX_CONFIG: JSON.stringify(config),
      YISPACE_RUNTIME_KEY: o.apiKey });
    // The packaged Codex path is under resources/codex/<target>/bin.
    const adapter = basename(dirname(dirname(dirname(o.executable)))) === 'codex'
      ? resolve(dirname(o.executable), '../../..', 'codex-acp/index.mjs')
      : require.resolve('@agentclientprotocol/codex-acp');
    const child = this.child = spawn(process.execPath, [adapter], { cwd: o.cwd, env, stdio: 'pipe', windowsHide: true });
    child.stderr.resume();
    this.exited = new Promise(resolve => child.once('close', () => resolve()));
    const connection = this.connection = client({ name: 'YiSpace' })
      .onNotification('session/update', ({ params }) => {
        if (this.active && !this.finished && params.sessionId === this.sessionId) this.update(params.update);
      })
      .onRequest('session/request_permission', ({ params, signal }) => {
        const option = this.active && !this.finished && !signal.aborted && params.sessionId === this.sessionId
          && params.options.find(choice => choice.kind === 'allow_once' || choice.kind === 'allow_always');
        return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } };
      })
      .onRequest('elicitation/create', ({ params, signal }) => this.question(params, signal))
      .connect(ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
        Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>));
    child.on('error', error => connection.close(error));
    child.stdin.on('error', error => connection.close(error));
    void connection.closed.then(() => {
      if (!this.closing && this.active) this.end({ type: 'done', status: 'interrupted', error: '内置 ACP 连接已关闭' });
    });
    const init = await connection.agent.request('initialize', { protocolVersion: 2, info: { name: 'YiSpace', version: CLIENT_VERSION },
      capabilities: { elicitation: { form: {} }, _meta: { jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } } } } }, setupTimeout());
    if (init.protocolVersion !== 2) throw new Error('内置适配器未协商 ACP v2');
    if (init._meta?.yispaceChat !== 1) throw new RpcError('内置聊天适配器版本不匹配，请重新安装依赖或更新应用。');
    return connection.agent;
  }

  private async prompt(input: RuntimeInput): Promise<ContentBlock[]> {
    const blocks: ContentBlock[] = [{ type: 'text', text: input.text }];
    const mime: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
    for (const path of input.images) {
      try { await access(path); } catch { throw new RpcError('无法读取图片附件：' + basename(path)); }
      blocks.push({ type: 'image', mimeType: mime[extname(path).toLowerCase()] ?? 'image/png', data: '', uri: pathToFileURL(path).href });
    }
    return blocks;
  }

  async start(input: RuntimeInput) {
    const agent = await this.connect();
    const params = { cwd: this.options.cwd, mcpServers: [await this.mcp.open(this.options.pluginTools ?? [])],
      ...(this.options.additionalDirectories?.length && { additionalDirectories: this.options.additionalDirectories }),
      ...(this.options.instructions && { systemPrompt: { mode: 'append' as const, content: [{ type: 'text' as const, text: this.options.instructions }] } }) };
    try {
      if (this.options.threadId) {
        this.sessionId = this.options.threadId;
        await agent.request('session/resume', { ...params, sessionId: this.sessionId }, setupTimeout());
      } else this.sessionId = (await agent.request('session/new', params, setupTimeout())).sessionId;
      // YiSpace owns conversation titles. An explicit title prevents an extra provider turn for naming.
      await agent.request('session/set_title', { sessionId: this.sessionId, title: this.options.conversationTitle?.trim() || 'YiSpace' }, setupTimeout());
    } catch (error) { throw new RpcError(acpRequestError(error)); }
    const threadId = this.sessionId;
    this.emit({ type: 'thread', threadId });
    const prompt = await this.prompt(input);
    this.active = true;
    try {
      // Keep existing valid keys so a retry after an upgrade still hits the retained prompt.
      const idempotencyKey = input.clientId.length <= 255 ? input.clientId
        : 'batch:' + createHash('sha256').update(input.clientId).digest('hex');
      const result = await agent.request('session/prompt', { sessionId: threadId, prompt, idempotencyKey }, setupTimeout());
      const receipt = record(result._meta?.yispace);
      const retained = record(receipt.retained);
      const turnId = typeof retained.turnId === 'string' ? retained.turnId
        : typeof receipt.turnId === 'string' ? receipt.turnId : undefined;
      if (turnId) this.emit({ type: 'turn', turnId });
      if (retained.turnId) {
        for (const item of Array.isArray(retained.messages) ? retained.messages : []) {
          if (typeof item.id === 'string' && typeof item.text === 'string')
            this.messages.set(item.id, { text: item.text, phase: item.phase });
        }
        const status = retained.status === 'completed' ? 'completed' : retained.status === 'failed' ? 'failed' : 'interrupted';
        this.end({ type: 'done', status, error: typeof retained.error === 'string' ? retained.error
          : status === 'completed' ? undefined : '已确认此前投递，本轮未重复执行。' }, true);
      }
      return { threadId, turnId };
    } catch (error) {
      if (error instanceof RequestError && error.code === -32602) throw new RpcError(acpRequestError(error));
      throw error;
    }
  }

  async steer(input: RuntimeInput) {
    if (!this.active || this.finished || this.actionCommitted || !this.connection) throw new RpcError('no active turn');
    const result = await this.connection.agent.request<{ outcome: string }>('_session/steering',
      { sessionId: this.sessionId, prompt: await this.prompt(input), _meta: { steering: { idleBehavior: 'promptRequired' } } }, setupTimeout());
    if (result.outcome === 'promptRequired') throw new RpcError('no active turn');
    if (result.outcome !== 'injected') throw new Error('追加消息的投递结果未确认');
  }

  private end(event: Done, recovered = false) {
    if (this.finished) return;
    this.finished = true;
    this.endSignal.abort();
    clearTimeout(this.stopDeadline);
    for (const [itemId, message] of this.messages) this.emit({ type: 'textDone', itemId, ...message, ...(recovered && { recovered }) });
    this.emit(this.actionCommitted ? { type: 'done', status: 'completed' } : event);
  }

  private update(update: SessionUpdate) {
    if (SessionUpdate.isCustom(update)) return;
    switch (update.sessionUpdate) {
      case 'agent_message':
      case 'agent_message_chunk': {
        const itemId = update.messageId;
        const message = this.messages.get(itemId) ?? { text: '' };
        const phase = record(record(update._meta?.jetbrains).air).phase;
        if (phase === 'commentary' || phase === 'partial_answer' || phase === 'final_answer') message.phase = phase;
        this.messages.set(itemId, message);
        if (update.sessionUpdate === 'agent_message_chunk') {
          if (ContentBlock.isText(update.content)) {
            message.text += update.content.text;
            this.emit({ type: 'text', itemId, delta: update.content.text });
          }
        } else if (update.content) {
          message.text = update.content.filter(ContentBlock.isText).map(c => c.text).join('');
          if (message.text) this.emit({ type: 'textDone', itemId, ...message });
        }
        break;
      }
      case 'agent_thought':
      case 'agent_thought_chunk': {
        const chunk = update.sessionUpdate === 'agent_thought_chunk';
        const blocks = chunk ? [update.content] : update.content ?? [];
        const text = blocks.filter(ContentBlock.isText).map(c => c.text).join('');
        // The adapter prefixes each summary part with blank lines, including the first.
        const detail = chunk && this.thoughts.has(update.messageId) ? text : text.replace(/^(?:\r?\n)+/, '');
        if (detail) {
          this.thoughts.add(update.messageId);
          this.emit({ type: 'thinking', itemId: update.messageId, detail, append: chunk, status: 'started' });
        }
        break;
      }
      case 'state_update':
        if (StateUpdate.isIdle(update) && update.stopReason) {
          const state = update as unknown as Record<string, unknown>;
          const usage = readTokenUsage({ usage: state.usage, _meta: state._meta });
          if (usage) this.emit({ type: 'usage', usage });
          const reason = update.stopReason;
          const detail = IdleStateUpdate.isError(update) ? update.error?.message : undefined;
          this.end({ type: 'done', status: reason === 'end_turn' ? 'completed' : reason === 'cancelled' ? 'interrupted' : 'failed',
            error: reason === 'end_turn' || reason === 'cancelled' ? undefined : detail ?? this.failure ?? reason });
        }
        break;
      case 'usage_update':
        this.emit({ type: 'contextEstimate', used: update.used, window: update.size });
        break;
      case 'notice':
        if (update.severity === 'error' || update.severity === 'warning') {
          const message = [update.title, update.description].filter(Boolean).join('\n');
          if (update.severity === 'error') this.failure = message;
          if (update.severity === 'error' || /retry|reconnect|重试/i.test(message))
            this.emit({ type: 'error', message, willRetry: update.severity === 'warning' });
        }
        break;
      case 'plan_update':
        if (PlanUpdateContent.isItems(update.plan)) this.emit({ type: 'plan', explanation: '', steps: update.plan.entries.map(e => ({
          step: e.content, status: e.status === 'in_progress' ? 'inProgress' : e.status === 'completed' ? 'completed' : 'pending',
        })) });
        break;
      case 'tool_call_update': {
        const itemId = update.toolCallId;
        const tool: ToolTrace = this.tools.get(itemId) ?? { name: '工具', detail: '' };
        tool.name = update.title ?? update.name ?? tool.name;
        const content = update.content ?? [];
        const text = content.flatMap(c => ToolCallContent.isContent(c) && ContentBlock.isText(c.content) ? [c.content.text] : []);
        const raw = record(update.rawInput);
        if (raw.server === 'chat' && raw.tool === 'yibot_action') {
          const args = record(raw.arguments);
          if (typeof args.action === 'string' && typeof args.text === 'string') {
            tool.action = { action: args.action, text: args.text,
              ...(Array.isArray(args.targets) && { targets: args.targets.filter((v): v is string => typeof v === 'string') }),
              ...((args.executionMode === 'parallel' || args.executionMode === 'serial') && { executionMode: args.executionMode }) };
            tool.detail = JSON.stringify(raw.arguments, null, 2).slice(-24000);
          }
        }
        if (tool.action && update.rawOutput != null)
          tool.detail = (tool.detail + '\n' + JSON.stringify(update.rawOutput, null, 2)).slice(-24000);
        else if (text.length) tool.detail = text.join('\n').slice(-24000);
        const patches: string[] = [];
        const files: NonNullable<ToolInfo['files']> = [];
        for (const c of content) {
          if (ToolCallContent.isTerminal(c)) this.terminals.set(c.terminalId, itemId);
          if (ToolCallContent.isDiff(c)) {
            const patch = c.patch?.text ?? '';
            patches.push(patch);
            const sections = patch.split(/^(?=diff --git )/m);
            c.changes.forEach((change, index) => {
              if (typeof change.path !== 'string') return;
              const lines = (sections[index] ?? '').split('\n');
              const hunk = lines.findIndex(line => line.startsWith('@@'));
              const body = hunk < 0 ? [] : lines.slice(hunk + 1);
              files.push({
                path: change.operation === 'move' ? change.oldPath + ' → ' + change.path : change.path,
                operation: change.operation === 'add' ? 'add' : change.operation === 'delete' ? 'delete' : 'update',
                added: body.filter(line => line.startsWith('+')).length,
                removed: body.filter(line => line.startsWith('-')).length,
              });
            });
          }
        }
        if (patches.length) {
          tool.info = { kind: 'files', files };
          tool.detail = patches.join('\n').slice(-24000);
        }
        this.tools.set(itemId, tool);
        this.emit({ type: 'tool', itemId, name: tool.name, detail: tool.detail, toolInfo: tool.info, taskAction: tool.action,
          status: update.status === 'completed' ? 'completed' : ['failed', 'cancelled'].includes(update.status ?? '') ? 'failed' : 'started' });
        break;
      }
      case 'terminal_update':
      case 'terminal_output_chunk': {
        const itemId = this.terminals.get(update.terminalId) ?? update.terminalId;
        const tool = this.tools.get(itemId) ?? { name: '执行命令', detail: '' };
        let decoder = this.terminalDecoders.get(update.terminalId);
        if (!decoder || (update.sessionUpdate === 'terminal_update' && update.output)) {
          decoder = new TextDecoder();
          this.terminalDecoders.set(update.terminalId, decoder);
        }
        if (update.sessionUpdate === 'terminal_update') {
          tool.info = { kind: 'command', command: update.command ?? tool.info?.command ?? tool.name,
            cwd: update.cwd ?? tool.info?.cwd, exitCode: update.exitStatus?.exitCode };
          if (!tool.detail || update.output) tool.detail = tool.info.command + '\n';
          if (update.output) tool.detail += decoder.decode(Buffer.from(update.output.data, 'base64'), { stream: true });
          if (update.exitStatus) {
            tool.detail += decoder.decode();
            this.terminalDecoders.delete(update.terminalId);
          }
        } else {
          const delta = decoder.decode(Buffer.from(update.data, 'base64'), { stream: true });
          tool.detail = (tool.detail + delta).slice(-24000);
          this.tools.set(itemId, tool);
          if (delta) this.emit({ type: 'tool', itemId, name: tool.name, detail: delta, append: true, status: 'started' });
          break;
        }
        tool.detail = tool.detail.slice(-24000);
        this.tools.set(itemId, tool);
        this.emit({ type: 'tool', itemId, name: tool.name, detail: tool.detail, toolInfo: tool.info,
          status: update.sessionUpdate === 'terminal_update' && update.exitStatus ? update.exitStatus.exitCode ? 'failed' : 'completed' : 'started' });
        break;
      }
    }
  }

  async cancel() {
    if (this.active && this.sessionId) await this.connection?.agent.notify('session/cancel', { sessionId: this.sessionId });
  }
  respond(id: string | number, result: unknown, options?: { finish?: boolean }) {
    const answer = this.answers.get(String(id));
    if (!answer) return;
    this.answers.delete(String(id));
    if (options?.finish && !this.actionCommitted) {
      this.actionCommitted = true;
      this.mcp.stopAccepting();
      answer({ ...record(result), terminal: true });
      // A concurrent tool or a broken transport can prevent the next sampling hook.
      this.stopDeadline = setTimeout(() => {
        void this.cancel().catch(() => this.end({ type: 'done', status: 'completed' }));
        this.stopDeadline = setTimeout(() => this.end({ type: 'done', status: 'completed' }), 3000);
      }, 8000);
      return;
    }
    answer(result);
  }
  close() { return this.closing ??= this.shutdown(); }
  private async shutdown() {
    this.active = false;
    this.endSignal.abort();
    this.output.flush();
    this.mcp.stopAccepting();
    for (const resolve of this.answers.values()) resolve(undefined);
    this.answers.clear();
    clearTimeout(this.stopDeadline);
    const child = this.child;
    if (child && this.exited) {
      child.stdin.end();
      const timer = setTimeout(() => {
        if (process.platform === 'win32' && child.pid)
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
        else child.kill();
      }, 3000);
      try { await this.exited; } finally { clearTimeout(timer); }
    }
    await this.mcp.close();
    await Promise.allSettled((this.options.pluginTools ?? []).map(plugin => plugin.close()));
  }
}
