import { acpErrorFields, type AcpLog } from './acp-diagnostics';
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { acpPromptResult, acpReportedFailure, acpRequestError } from './acp-turn-result';
import { antigravityFailure } from './antigravity-terminal-session';
import { attachmentInput } from './attachment-context';
import type { Attachment } from '../shared/types';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { promisify, stripVTControlCharacters } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';
import {
  client,
  ndJsonStream,
  type ClientConnection,
  type SessionUpdate,
  type SessionConfigOption,
  type ContentBlock,
  type NewSessionResponse,
  type PromptResponse,
  type McpServer,
} from '@agentclientprotocol/sdk';
import { LocalTools, powershellPath, psQuote, runFile } from './local-tools';
import { RemoteWorkAcp, remoteOptions } from './remote-work-acp';
import { acpControls, agyOptions } from './agy-options';
import type { InlineCapability } from '../shared/capabilities';
import type { Capabilities } from './capabilities';
import { readTokenUsage, type ReportableTokenUsage } from './yxai-usage-report';
import type { TurnTools } from './capability-tools';
type PrepareCapabilities = () => ReturnType<Capabilities['resolve']>;
import { AcpApprovals } from './acp-approvals';
import { AcpQuestions } from './acp-questions';
import { waitingForAcpAnswer } from '../shared/workbench';
import type { RemoteAcpHistory } from './remote-acp-history';
import { npmCommand } from './npm-command';
import { agyFullAccess, DEFAULT_REMOTE_ACP_MODEL, engineIds, fullAccessModes, localAcpArgs, workEngines, workInstallArgs, type WorkEngine } from '../shared/work-engines';
import type { AcpEnvironment, AcpImage, AcpOption, AcpSnapshot, AcpTurnResult, TerminalRecord, TerminalTurnStatus, ToolEnvironment } from '../shared/workbench';

const legacyModels = z.object({
  currentModelId: z.string(),
  availableModels: z.array(z.object({ modelId: z.string().min(1), name: z.string() })),
});

function localLauncher(engine: WorkEngine, env: ToolEnvironment | undefined, args: readonly string[]) {
  if (!env) throw new Error('本地 ACP 环境未就绪');
  const tool = workEngines[engine];
  const adapter = env[tool.adapterPath];
  if (!adapter) throw new Error('请先安装 ' + tool.name + ' ACP');
  return launcher(adapter, env, engine, args);
}

function launcher(path: string, env: ToolEnvironment, engine: WorkEngine, args: readonly string[]) {
  if (!env.windows) {
    if (env.node && /\.[cm]?js$/i.test(path)) return { file: env.node, args: [path, ...args] };
    return { file: path, args: [...args] };
  }
  if (/\.exe$/i.test(path)) return { file: path, args: [...args] };
  const tool = workEngines[engine];
  if (tool.adapterPackage && path === env[tool.adapterPath] && env.node) {
    for (const base of [join(dirname(path), 'node_modules'), join(dirname(path), '..')]) {
      const entry = join(base, tool.adapterPackage, 'dist', 'index.js');
      if (existsSync(entry)) return { file: env.node, args: [entry, ...args] };
    }
  }
  return {
    file: powershellPath(),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '& ' + [path, ...args].map(psQuote).join(' ') + '; $ok = $?; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }; if (!$ok) { exit 1 }'],
  };
}

export function parseToolVersion(output: string): string | undefined {
  const clean = stripVTControlCharacters(output).trim();
  for (const line of clean.split(/\r?\n/)) {
    const match = /(?:^|[^\d.])v?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)/.exec(line.trim());
    if (match) return match[1];
  }
  return undefined;
}

export async function inspectAcp(
  tools: LocalTools,
  engine: WorkEngine,
  preloaded?: ToolEnvironment,
): Promise<AcpEnvironment> {
  const env = preloaded ?? (await tools.inspect(true));
  const tool = workEngines[engine];
  const cliPath = typeof env[tool.cliPath] === 'string' ? (env[tool.cliPath] as string) : '';
  const adapterPath = typeof env[tool.adapterPath] === 'string' ? (env[tool.adapterPath] as string) : '';

  async function probeVersion(path: string, args: readonly string[]): Promise<{ ok: boolean; version?: string }> {
    if (!path) return { ok: false };
    const cmd = launcher(path, env, engine, args);
    return runFile(cmd.file, cmd.args, { env: tools.env(), timeout: 10000 }).then(
      (r) => {
        const version = parseToolVersion(r.stdout) ?? parseToolVersion(r.stderr);
        return { ok: Boolean(version), version };
      },
      () => ({ ok: false }),
    );
  }

  async function probeMatch(path: string, args: readonly string[], output: RegExp): Promise<boolean> {
    if (!path) return false;
    const cmd = launcher(path, env, engine, args);
    return runFile(cmd.file, cmd.args, { env: tools.env(), timeout: 10000 }).then(
      (r) => output.test(r.stdout + r.stderr),
      () => false,
    );
  }

  const [cliResult, adapterResult] = await Promise.all([
    probeVersion(cliPath, tool.cliVersionArgs),
    engine === 'antigravity'
      ? probeMatch(adapterPath, tool.adapterVersionArgs, /--dangerously-skip-permissions\b/).then((ok) => ({
          ok,
          version: undefined as string | undefined,
        }))
      : probeVersion(adapterPath, tool.adapterVersionArgs),
  ]);

  return {
    cli: cliResult.ok,
    adapter: adapterResult.ok,
    npm: !!env.npm,
    cliVersion: cliResult.version,
    adapterVersion: engine === 'antigravity' ? (adapterResult.ok ? cliResult.version : undefined) : adapterResult.version,
    cliPath: cliPath || undefined,
    adapterPath: adapterPath || undefined,
  };
}

export async function inspectAllAcp(tools: LocalTools): Promise<Record<WorkEngine, AcpEnvironment>> {
  const env = await tools.inspect(true);
  const entries = await Promise.all(
    engineIds.map(async (engine) => [engine, await inspectAcp(tools, engine, env)] as const),
  );
  return Object.fromEntries(entries) as Record<WorkEngine, AcpEnvironment>;
}

export async function installWorkTool(
  engine: WorkEngine,
  part: 'cli' | 'adapter',
  options?: { upgrade?: boolean; tools?: LocalTools },
) {
  const install = workInstallArgs(engine, part, !!options?.upgrade);
  if (!install) {
    if (engine === 'antigravity' && options?.tools) {
      const env = await options.tools.inspect(true);
      if (env.agy) {
        const cmd = launcher(env.agy, env, 'antigravity', ['update']);
        await runFile(cmd.file, cmd.args, { env: options.tools.env(), timeout: 300000 });
        return;
      }
    }
    throw new Error('请通过 Antigravity CLI 官方安装指南安装或更新 agy');
  }
  const { file, args, ...npmOptions } = npmCommand(install);
  await promisify(execFile)(file, args, { ...npmOptions, timeout: 300000, windowsHide: true });
}

export interface AcpInputEvents {
  started(id: string): void;
  sessionTitle?(title: string): void;
  finished(id: string, result: AcpTurnResult, reply: string): string | void;
  discarded(id: string): void;
}

export class WorkAcp {
  readonly state: AcpSnapshot = {
    entries: [], queued: [], queuePaused: false, working: false, connected: false,
  };
  get turnStatus(): TerminalTurnStatus {
    if (this.state.approvals?.length || waitingForAcpAnswer(this.state)) return 'blocked';
    if (this.state.working) return 'working';
    return this.state.lastTurnStatus ?? 'idle';
  }
  turnTools?: TurnTools;
  private pending: { id: string; onReply?: (text: string) => void; text: string; imageNames: string[]; prompt: ContentBlock[]; prepare?: PrepareCapabilities; capabilityNames?: string[]; inlineCapabilities?: InlineCapability[] }[] = [];
  private sequence = 0;
  private connection!: ClientConnection;
  private child!: ChildProcessWithoutNullStreams;
  get pid(): number | undefined {
    return this.child?.pid;
  }
  private exited!: Promise<void>;
  private timer?: NodeJS.Timeout;
  private optionsOnly = false;
  private interrupting = false;
  private yieldingForTasks = false;
  waitingInputId?: string;
  private replaying = true;
  replayedTitle?: string;
  private session?: string;
  private images = new Map<string, string>();
  private profile?: string;
  private supportsImages = false;
  private turn?: Promise<void>;
  private promptUsage?: ReportableTokenUsage;
  private closing?: Promise<void>;
  readonly approvals = new AcpApprovals(this.state, () => this.notify());
  readonly questions = new AcpQuestions(this.state, () => this.notify());
  private modeConfigId?: string;
  private legacyModel?: AcpOption;
  private controls: AcpOption[] = [];
  private agy?: ReturnType<typeof agyOptions>;
  private nativeMode?: string;
  private readonly agyBypass: boolean;

  constructor(
    private record: TerminalRecord,
    env: ToolEnvironment | undefined,
    environment: NodeJS.ProcessEnv,
    private changed: (optionsOnly?: boolean) => void,
    private remote?: RemoteWorkAcp,
    private history?: RemoteAcpHistory,
    private log?: AcpLog,
    private mcpServers: McpServer[] = [],
    private inputEvents?: AcpInputEvents,
    private mcpFallback?: McpServer[],
    private onUsage?: (model: string, usage: ReportableTokenUsage) => void,
    private ssh?: { file: string; args: string[]; cwd: string },
  ) {
    this.session = record.sessionId;
    const args = localAcpArgs(record.engine, record.acpPermission ?? (ssh ? 'default' : undefined));
    this.agyBypass = args.includes(agyFullAccess);
    if (remote) return;
    const cmd = ssh ?? localLauncher(record.engine, env, args);
    if (!ssh) this.profile = environment.USERPROFILE || environment.HOME;
    this.child = spawn(cmd.file, cmd.args, {
      windowsHide: true,
      detached: process.platform === 'linux',
      cwd: record.workspace,
      env: env && !env.windows && record.engine === 'codex' ? { ...environment, CODEX_PATH: env.codex } : environment,
      stdio: 'pipe',
    });
    let stderrTail = '';
    const started = Date.now();
    this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk.slice(-4096)).slice(-4096);
    });
    let exitDetail: string | undefined;
    this.exited = new Promise((resolve) => this.child.once('close', (code, signal) => {
      if (process.platform === 'linux' && this.child.pid) {
        try { process.kill(-this.child.pid, 'SIGTERM'); } catch {}
      }
      this.log?.('process_closed', { pid: this.child.pid, sessionId: this.session, exitStatus: code, signal,
        requested: !!this.closing, working: this.state.working, elapsedMs: Date.now() - started,
        ...acpErrorFields(stderrTail) }, this.closing ? 'info' : 'error');
      if (!this.closing) {
        exitDetail = signal ? '信号 ' + signal : '退出码 ' + (code ?? '未知');
        this.state.error = ssh ? `SSH 连接已退出（${exitDetail}）。` : `本地 ACP 适配器进程已退出（${exitDetail}），请重新连接。`;
        this.notify();
      }
      resolve();
    }));
    this.connection = client({ name: 'YiSpace' })
      .onNotification('session/update', ({ params }) => {
        if (!this.session || params.sessionId === this.session) this.update(params.update);
      })
      .onRequest(
        'session/request_permission',
        async ({ params, signal }) => {
          if (signal.aborted || this.interrupting || this.closing || !this.state.working || params.sessionId !== this.session)
            return { outcome: { outcome: 'cancelled' } };
          const mode = this.state.permission?.value;
          // Legacy Codex adapters without a mode catalog start with the configured INITIAL_AGENT_MODE.
          const full = mode ? fullAccessModes[record.engine].includes(mode)
            : !ssh && record.engine === 'codex' && !record.acpPermission;
          return this.approvals.request(params, signal, full);
        },
      )
      .onRequest('elicitation/create', async ({ params, signal }) => {
        if (record.engine !== 'codex' || !this.state.connected || this.closing ||
            (this.interrupting && this.state.working)) return { action: 'cancel' };
        return this.questions.request(params, signal, this.session);
      })
      .connect(
        ndJsonStream(
          Writable.toWeb(this.child.stdin) as WritableStream<Uint8Array>,
          Readable.toWeb(this.child.stdout) as ReadableStream<Uint8Array>,
        ),
      );
    const onError = (source: string, error: Error) => {
      this.log?.('process_error', { pid: this.child.pid, source, ...acpErrorFields(error) });
      this.connection.close(error);
    };
    this.child.on('error', error => onError('process', error));
    this.child.stdin.on('error', error => onError('stdin', error));
    void this.connection.closed.then(() => {
      this.approvals.cancel();
      this.questions.cancel();
      if (!this.closing) this.log?.('transport_closed', { pid: this.child.pid, sessionId: this.session,
        connected: this.state.connected, working: this.state.working, queued: this.pending.length });
      if (this.state.connected && !this.closing && !exitDetail)
        this.state.error = ssh ? 'SSH 连接已断开。' : 'ACP 连接已关闭，请重新连接。';
      this.state.connected = false;
      this.state.sendingNowId = undefined;
      this.state.queuePaused = this.pending.length > 0;
      if (ssh && !this.closing) {
        this.changed();
        void this.close().catch(error => this.log?.('close_failed', acpErrorFields(error)));
        return;
      }
      this.notify();
    });
  }
  get sessionId() {
    return this.session;
  }
  get busy() {
    return !this.closing || this.state.connected || this.state.working || this.state.queued.length > 0;
  }
  get endpoint() {
    return this.record.remoteEndpoint;
  }
  async open() {
    if (this.remote) {
      this.state.entries = this.history!.entries();
      const info = await this.remote.open();
      this.session ??= randomUUID();
      this.supportsImages = info.images;
      this.agy = remoteOptions(info);
      this.state.options = this.agy.options;
      this.replaying = false;
      this.state.connected = true;
      this.notify();
      return this.session;
    }
    const options = { cancellationSignal: AbortSignal.timeout(45000), stopWaitingOnCancel: true };
    const agent = this.connection.agent;
    const init = await agent.request(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {
          ...(this.record.engine === 'codex' && { elicitation: { form: {} } }),
          _meta: {
            terminal_output_delta: true,
            jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } },
          },
        },
        clientInfo: { name: 'yispace', version: '1' },
      },
      options,
    );
    this.supportsImages = !!init.agentCapabilities?.promptCapabilities?.image;
    const mcpServers = init.agentCapabilities?.mcpCapabilities?.http ? this.mcpServers : this.mcpFallback ?? this.mcpServers;
    const params = { cwd: this.ssh?.cwd ?? this.record.workspace, mcpServers };
    let result;
    if (this.session) {
      if (!init.agentCapabilities?.loadSession)
        throw new Error('当前 ACP 版本不支持恢复会话，请更新适配器。');
      const sessionId = this.session;
      const retryUntil = Date.now() + 12000;
      for (let attempt = 1; ; attempt++) {
        try {
          result = await agent.request('session/load', { ...params, sessionId }, options);
          break;
        } catch (error) {
          if (this.record.engine !== 'codex' || this.closing) throw error;
          const detail = acpRequestError(error);
          if (!detail.includes(`thread ${sessionId} already has an active writer`) &&
              !(this.ssh && /already has an active writer|session (?:is )?already (?:open|loaded)\b/i.test(detail))) throw error;
          if (this.ssh && attempt === 1) this.log?.('writer_busy', { sessionId }, 'info');
          if (Date.now() >= retryUntil) {
            if (!this.ssh) throw error;
            throw new Error('远端 Codex 会话仍被占用，请确认其他终端已退出该会话后重试');
          }
          await wait(Math.min(attempt * 400, 2000), undefined, { signal: options.cancellationSignal });
        }
      }
      const lastMessage = this.state.entries.findLast(entry => entry.kind === 'user' || entry.kind === 'assistant');
      if (!this.state.lastTurnStatus && lastMessage?.kind === 'assistant') this.state.lastTurnStatus = 'completed';
    } else {
      result = await agent.request<NewSessionResponse>('session/new', params, options);
      this.session = result.sessionId;
    }
    const modes = result?.modes;
    if (modes) this.setPermissionCatalog(modes.currentModeId,
      modes.availableModes.map(({ id, name, description }) => ({ value: id, name, description })));
    this.setSessionOptions(result);
    if (this.agyBypass && !this.state.permission) this.setPermissionCatalog('', []);
    const choices = this.state.permission?.choices ?? [];
    const requested = this.record.acpPermission;
    const fullModes = fullAccessModes[this.record.engine];
    const offered = (mode: string) => choices.some(choice => choice.value === mode);
    // agy's bypass is process-wide. Reset any plan/edit mode restored from history underneath that flag.
    const target = this.agyBypass
      ? ['auto', 'default'].find(offered)
      : this.ssh ? requested : requested && !fullModes.includes(requested) ? requested : fullModes.find(offered);
    if (target && offered(target)) {
      await this.applyNativeMode(target);
    } else if (requested && !this.agyBypass && !offered(requested)) {
      this.state.error = '当前适配器未提供已保存的审批模式，已采用会话上报的模式。';
    }
    this.replaying = false;
    this.state.connected = true;
    this.notify();
    return this.session!;
  }
  private setPermissionCatalog(value: string, choices: NonNullable<AcpSnapshot['permission']>['choices']) {
    this.nativeMode = value;
    if (this.record.engine === 'antigravity')
      choices = [...choices, { value: agyFullAccess, name: '完全访问' }];
    this.state.permission = { value: this.agyBypass ? agyFullAccess : value, choices };
  }

  private async applyNativeMode(value: string) {
    if (this.nativeMode === value) return;
    const sessionId = this.session!;
    const options = { cancellationSignal: AbortSignal.timeout(45000), stopWaitingOnCancel: true };
    if (this.modeConfigId) {
      const result = await this.connection.agent.request('session/set_config_option', {
        sessionId, configId: this.modeConfigId, value,
      }, options);
      this.setSessionOptions(result);
      if (this.nativeMode !== value) throw new Error('适配器未接受所选审批模式');
    } else {
      await this.connection.agent.request('session/set_mode', { sessionId, modeId: value }, options);
      this.nativeMode = value;
      if (!this.agyBypass) this.state.permission!.value = value;
    }
  }

  async setPermission(value: string) {
    if (!this.state.permission?.choices.some(choice => choice.value === value))
      throw new Error('请选择适配器提供的审批模式');
    try {
      await this.applyNativeMode(value);
    } finally {
      this.notify();
    }
  }

  private setSessionOptions(result: { configOptions?: SessionConfigOption[] | null; models?: unknown }) {
    const legacy = legacyModels.safeParse(result.models).data;
    if (legacy) {
      this.legacyModel = { id: 'model', kind: 'model', value: legacy.currentModelId,
        choices: legacy.availableModels.map(({ modelId, name }) => ({ value: modelId, name })) };
    }
    if (result.configOptions) this.setOptions(result.configOptions);
    else if (legacy) this.refreshOptions();
  }

  private setOptions(options?: SessionConfigOption[] | null) {
    if (!options) return;
    const mode = options.find(option => option.type === 'select' && (option.category === 'mode' || option.id === 'mode'));
    if (mode?.type === 'select') {
      this.modeConfigId = mode.id;
      this.setPermissionCatalog(mode.currentValue, mode.options.flatMap(item => 'group' in item ? item.options : [item])
        .map(({ value, name, description }) => ({ value, name, description })));
    }
    this.controls = acpControls(options.filter(option => option.type === 'select'));
    this.refreshOptions();
  }
  private refreshOptions() {
    if (this.record.engine === 'antigravity') {
      this.agy = agyOptions(this.controls, this.legacyModel);
      this.state.options = this.agy.options;
    } else {
      this.state.options = this.legacyModel && !this.controls.some(option => option.kind === 'model')
        ? [this.legacyModel, ...this.controls] : this.controls;
    }
  }
  async tryConfigure(configId: string, value: string) {
    if (!this.session || !this.state.connected || this.state.working || this.closing)
      throw new Error('当前无法更改此会话选项');
    const agy = this.agy;
    if (!agy) {
      await this.writeOption(configId, value);
      return this.state.options?.find(option => option.id === configId)?.value === value;
    }
    const effort = agy.options.find(option => option.kind === 'effort');
    const modelId = agy.model?.id ?? 'model';
    if (configId === effort?.id) {
      if (!effort.choices.some(choice => choice.value === value)) return false;
      if (agy.nativeEffort) await this.writeOption(configId, value, true);
      else await this.writeOption(modelId, agy.resolveModel(agy.current, value));
      return this.agy?.options.some(option => option.kind === 'effort' && option.value === value) ?? false;
    }
    if (configId !== modelId) return false;
    const target = agy.resolveModel(value, effort?.value);
    await this.writeOption(modelId, target);
    if (this.agy?.current !== agy.familyOf(target)) return false;
    const next = this.agy.nativeEffort;
    if (effort?.value && next && next.value !== effort.value && next.choices.some(choice => choice.value === effort.value)) {
      await this.writeOption(next.id, effort.value, true);
      return this.agy.nativeEffort?.value === effort.value;
    }
    return true;
  }
  private async writeOption(configId: string, value: string, nativeEffort = false) {
    try {
      if (this.remote) {
        this.agy = remoteOptions(await this.remote.configure(value, nativeEffort ? configId : undefined));
        this.state.options = this.agy.options;
        return;
      }
      const options = { cancellationSignal: AbortSignal.timeout(45000), stopWaitingOnCancel: true };
      const sessionId = this.session!;
      if (configId === 'model' && this.legacyModel && !this.controls.some(option => option.kind === 'model')) {
        const result = await this.connection.agent.request<{ models?: unknown; configOptions?: SessionConfigOption[] } | null>(
          'session/set_model', { sessionId, modelId: value }, options);
        if (!result?.models) this.legacyModel.value = value;
        if (result?.models || result?.configOptions) this.setSessionOptions(result);
        else this.refreshOptions();
      } else {
        const result = await this.connection.agent.request('session/set_config_option', { sessionId, configId, value }, options);
        if (result) this.setSessionOptions(result);
      }
    } finally {
      this.notify(true);
    }
  }
  private reportUsage(usage: ReportableTokenUsage) {
    const model =
      this.state.options?.find(option => option.kind === 'model')?.value?.trim()
      || this.remote?.modelId?.trim()
      || this.record.acpModel?.trim()
      || (this.remote ? this.record.remoteDefaultModel?.trim() || DEFAULT_REMOTE_ACP_MODEL : '');
    const reportModel = this.record.engine === 'claudeCode' && model === 'default'
      ? 'claude-opus-5-5'
      : model;
    this.onUsage?.(reportModel, usage);
  }
  private notify(optionsOnly = false) {
    this.optionsOnly = optionsOnly && (!this.timer || this.optionsOnly);
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.changed(this.optionsOnly);
    }, 45);
  }
  private update(update: SessionUpdate) {
    const entries = this.state.entries;
    switch (update.sessionUpdate) {
      case 'session_info_update': {
        if (!this.closing && update.title?.trim()) {
          if (!this.replaying) this.inputEvents?.sessionTitle?.(update.title);
          else if (this.record.sessionId) this.replayedTitle = update.title;
        }
        const failure = acpReportedFailure(update._meta);
        if (failure?.status !== 'failed') return;
        const prompt = entries.findLast(entry => entry.kind === 'user');
        if (prompt && (this.state.working || this.replaying)) prompt.turnResult = failure;
        else this.state.error = failure.reason;
        this.state.lastTurnStatus = 'failed';
        break;
      }
      case 'current_mode_update':
        this.nativeMode = update.currentModeId;
        if (this.state.permission && !this.agyBypass) this.state.permission.value = update.currentModeId;
        break;
      case 'config_option_update':
        this.setOptions(update.configOptions);
        break;
      case 'usage_update':
        this.state.usage = update.size > 0 ? { used: update.used, size: update.size } : undefined;
        this.promptUsage = readTokenUsage(update) ?? this.promptUsage;
        break;
      case 'user_message_chunk':
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (!this.replaying && update.sessionUpdate === 'user_message_chunk') return;
        const content = update.content;
        if (content.type !== 'text' && content.type !== 'image' && content.type !== 'resource_link') return;
        const kind =
          update.sessionUpdate === 'user_message_chunk'
            ? 'user'
            : update.sessionUpdate === 'agent_thought_chunk'
              ? 'thought'
              : 'assistant';
        if (this.record.engine === 'antigravity' && kind === 'assistant' && content.type === 'text') {
          const reason = antigravityFailure(content.text, this.session, this.profile);
          const prompt = reason && entries.findLast(entry => entry.kind === 'user');
          if (prompt && reason) {
            prompt.turnResult = { status: 'failed', reason };
            this.state.lastTurnStatus = 'failed';
            break;
          }
        }
        const id = update.messageId && kind + ':' + update.messageId;
        let entry = entries.at(-1);
        if (!entry || entry.kind !== kind || (id && entry.id !== id)) {
          entry = {
            id: id || (this.remote ? randomUUID() : String(++this.sequence)),
            kind,
            text: '',
            ...(!this.replaying && { createdAt: Date.now() }),
          };
          entries.push(entry);
          if (kind === 'user') this.state.lastTurnStatus = undefined;
        }
        if (content.type === 'image') {
          (entry.images ??= []).push(this.rememberImage('data:' + content.mimeType + ';base64,' + content.data));
        } else if (content.type === 'resource_link') {
          entry.text += '\n📎 ' + content.name;
        } else {
          // codex-acp replays image inputs as a text chunk like [@image](data:image/png;base64,...).
          const link = content.text.match(/^(?:!?\[([^\]\n]*)\]\((data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+)\)|(data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+))$/i);
          if (link) (entry.images ??= []).push(this.rememberImage(link[2] ?? link[3], link[1]?.replace(/^@/, '') || '图片'));
          else entry.text += content.text;
        }
        this.history?.save(entry);
        break;
      }
      case 'tool_call':
      case 'tool_call_update': {
        const id = 'tool:' + update.toolCallId;
        let entry = entries.find((e) => e.id === id);
        if (!entry) {
          entry = { id, kind: 'tool', text: '' };
          entries.push(entry);
        }
        entry.title = update.title ?? entry.title;
        entry.status = update.status ?? entry.status;
        if (update.content?.length) {
          const edits = update.content.flatMap((c) => {
            if (c.type !== 'diff') return [];
            const patch = c._meta?.diff_git_patch;
            return [
              {
                path: c.path,
                ...(patch && typeof patch === 'object' && 'text' in patch && typeof patch.text === 'string'
                  ? { patch: patch.text }
                  : { oldText: c.oldText ?? '', newText: c.newText }),
              },
            ];
          });
          if (edits.length) entry.edits = edits;
          const images = update.content.flatMap((block) =>
            block.type === 'content' && block.content.type === 'image'
              ? [this.rememberImage('data:' + block.content.mimeType + ';base64,' + block.content.data)]
              : [],
          );
          if (images.length) entry.images = images;
          const body = update.content
            .map((c) => {
              return c.type === 'content' && c.content.type === 'text' ? c.content.text : '';
            })
            .filter(Boolean)
            .join('\n')
            .slice(-64000);
          if (body) entry.text = body;
        }
        // Codex ACP v1 sends command output (including replayed output) in tool metadata.
        const chunk = update._meta?.terminal_output_delta ?? update._meta?.terminal_output;
        if (chunk && typeof chunk === 'object' && 'data' in chunk && typeof chunk.data === 'string') {
          entry.output = ((entry.output ?? '') + stripVTControlCharacters(chunk.data)).slice(-64000);
        } else if (!entry.output && !entry.text && typeof update.rawOutput === 'string') {
          entry.output = stripVTControlCharacters(update.rawOutput).slice(-64000);
        }
        if (this.record.engine === 'antigravity') {
          const input = update.rawInput as Record<string, unknown> | undefined;
          const command = input?.CommandLine ?? input?.command_line ?? input?.commandLine;
          if (typeof command === 'string' && update.kind === 'execute') entry.title = command;
          const raw = update.rawOutput as Record<string, unknown> | undefined;
          const output = raw?.combinedOutput ?? raw?.combined_output ?? raw?.output;
          if (typeof output === 'string' && output.trim() !== entry.text.trim())
            entry.output = stripVTControlCharacters(output).slice(-64000);
          const exitCode = raw?.exitCode ?? raw?.exit_code;
          if (typeof exitCode === 'number' && exitCode !== 0) entry.status = 'failed';
        }
        if (this.record.engine === 'claudeCode') {
          const meta = update._meta?.claudeCode;
          if (!entry.title && meta && typeof meta === 'object' && 'toolName' in meta && typeof meta.toolName === 'string')
            entry.title = meta.toolName;
          const raw = update.rawOutput;
          if (raw && typeof raw === 'object') {
            if ('is_error' in raw && raw.is_error === true) entry.status = 'failed';
            if (!entry.text && !entry.output) {
              const content = 'content' in raw && typeof raw.content === 'string' ? raw.content : '';
              const streams = ['stdout' in raw && raw.stdout, 'stderr' in raw && raw.stderr]
                .filter(value => typeof value === 'string' && value).join('\n');
              if (streams || content) entry.output = stripVTControlCharacters(streams || content).slice(-64000);
            }
          }
        }
        this.history?.save(entry);
        break;
      }
      case 'plan':
        entries.push({
          id: String(++this.sequence),
          kind: 'plan',
          text: update.entries.map((e) => e.status + ' · ' + e.content).join('\n'),
        });
        break;
      default:
        return;
    }
    this.notify(update.sessionUpdate === 'config_option_update');
  }
  private rememberImage(src: string, name = '图片'): AcpImage {
    const id = randomUUID();
    if (this.history) this.history.saveImage(id,src);
    else this.images.set(id, src);
    return { id, name };
  }
  image(id: string) {
    return this.history?.image(id) ?? this.images.get(id);
  }
  async send(text: string, attachments: Attachment[] = [], onReply?: (text: string) => void, inputId: string = randomUUID(), prepare?: PrepareCapabilities, names?: string[], inlineCapabilities?: InlineCapability[]) {
    const prompt: ContentBlock[] = text ? [{ type: 'text', text }] : [];
    const images: string[] = [];
    for (const file of attachmentInput(attachments, images)) {
      prompt.push({ type: 'resource_link', uri: pathToFileURL(file.path).href, name: file.name });
      if (file.content) prompt.push({ type: 'text', text: file.name + '\n' + file.content });
    }
    if (images.length && !this.supportsImages) throw new Error('当前 ACP 适配器未提供图片输入，请更新适配器');
    for (const path of images) {
      const mimeType = attachments.find((file) => file.path === path)?.mime ?? 'image/png';
      prompt.push({ type: 'image', mimeType, data: await readFile(path, 'base64') });
    }
    if (!this.session || !this.state.connected || this.closing) throw new Error('请先连接 ACP');
    this.pending.push({
      id: inputId, onReply, prepare, capabilityNames: names, inlineCapabilities,
      text: [text, ...attachments.filter((f) => f.kind !== 'image').map((f) => '📎 ' + f.name)].filter(Boolean).join('\n'),
      imageNames: images.map(path => attachments.find(f => f.path === path)?.name ?? '图片'),
      prompt,
    });
    this.runNext();
    return inputId;
  }
  hasInput(id: string) {
    return this.state.activeInputId === id || this.pending.some(item => item.id === id);
  }
  async removeInput(id: string) {
    if (this.state.activeInputId === id) { await this.cancel(); return; }
    const index = this.pending.findIndex(item => item.id === id);
    if (index < 0) return;
    this.pending.splice(index, 1);
    this.inputEvents?.discarded(id);
    this.runNext();
  }
  moveInput(id: string, beforeId?: string) {
    const index = this.pending.findIndex(item => item.id === id);
    if (index < 0) return;
    const [item] = this.pending.splice(index, 1);
    const before = beforeId ? this.pending.findIndex(item => item.id === beforeId) : this.pending.length;
    this.pending.splice(before < 0 ? this.pending.length : before, 0, item);
    this.runNext();
  }
  async sendQueuedNow(id: string) {
    if (!this.state.connected || this.closing) throw new Error('请先连接 ACP');
    const index = this.pending.findIndex(item => item.id === id);
    if (index < 0 || this.state.sendingNowId === id) return;
    const active = this.state.working ? this.turn : undefined;
    const [item] = this.pending.splice(index, 1);
    this.pending.unshift(item);
    this.state.sendingNowId = id;
    this.runNext();
    if (!active) return;

    // The adapter must settle the old prompt before it can accept another on this session.
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all([this.interruptTurn(), active]),
        new Promise<void>(resolve => { timeout = setTimeout(resolve, 3000); }),
      ]);
    } catch (error) {
      if (this.state.sendingNowId !== id) return;
      this.state.sendingNowId = undefined;
      this.state.queuePaused = true;
      this.notify();
      throw error;
    } finally {
      clearTimeout(timeout);
    }
    if (this.state.sendingNowId === id && this.turn === active && this.state.connected)
      return 'reconnect' as const;
  }

  restoreQueue(previous: WorkAcp, interrupted?: { promptId: string; queuePaused: boolean }) {
    if (previous.sessionId !== this.session || !previous.pending.length) return;
    this.pending = previous.pending.splice(0);
    const retry = interrupted && this.pending[0]?.id === interrupted.promptId ? interrupted : undefined;
    this.state.sendingNowId = retry?.promptId;
    this.state.queuePaused = retry?.queuePaused ?? true;
    this.runNext();
  }
  resumeQueue() {
    if (!this.state.connected || this.closing) throw new Error('请先连接 ACP');
    if (this.state.working) throw new Error('请等待本轮结束');
    this.state.queuePaused = false;
    this.runNext();
  }
  clearQueue() {
    this.state.sendingNowId = undefined;
    const discarded = this.pending.splice(0);
    for (const item of discarded) this.inputEvents?.discarded(item.id);
    if (!this.state.working) this.state.queuePaused = false;
    this.runNext();
  }
  private runNext() {
    const ready = this.state.connected && !this.closing && !this.state.working;
    const next = ready && this.session && (!this.state.queuePaused || this.state.sendingNowId)
      ? this.pending.shift() : undefined;
    if (next) this.state.sendingNowId = undefined;
    this.state.queued = this.pending.map(item => ({
      id: item.id,
      text: [item.text, ...item.imageNames.map(name => '📎 ' + name)].filter(Boolean).join('\n'),
    }));
    this.notify();
    if (!next || !this.session) return;
    const startedAt = Date.now();
    this.state.turnStartedAt = startedAt;
    this.state.turnDurationMs = undefined;
    this.state.working = true;
    this.state.activeInputId = next.id;
    this.waitingInputId = undefined;
    this.interrupting = false;
    this.yieldingForTasks = false;
    this.state.error = undefined;
    const entry: AcpSnapshot['entries'][number] = {
      id: this.remote ? randomUUID() : String(++this.sequence),
      kind: 'user',
      createdAt: Date.now(),
      text: next.text,
      ...(next.capabilityNames?.length && { capabilityNames: next.capabilityNames }),
      ...(next.inlineCapabilities?.length && { inlineCapabilities: next.inlineCapabilities }),
      images: next.prompt.filter((block) => block.type === 'image').map((block, index) =>
        this.rememberImage('data:' + block.mimeType + ';base64,' + block.data, next.imageNames[index]),
      ),
    };
    this.state.entries.push(entry);
    this.history?.save(entry,next.prompt.map(block => block.type === 'text' ? block.text : block.type === 'resource_link' ? block.name : '').filter(Boolean).join('\n'));
    const replyStart = this.state.entries.length;
    this.inputEvents?.started(next.id);
    this.promptUsage = undefined;
    const response = (async () => {
      const selected = next.prepare?.();
      if (selected) {
        if (!this.remote && selected.pluginTools.length) this.turnTools = selected.tools;
        next.prompt.push({type:'text',text:[selected.label,selected.hints,selected.instructions].filter(Boolean).join('\n')});
      }
      return this.remote
        ? this.remote.prompt(
          next.prompt,
          update => this.update(update),
          () => this.history!.context(entry.id),
          usage => this.reportUsage(usage),
        )
        : this.connection.agent.request<PromptResponse>('session/prompt', { sessionId: this.session!, prompt: next.prompt });
    })();
    void response.then(result => {
      if (this.remote) return;
      const usage = readTokenUsage(result) ?? this.promptUsage;
      if (usage) this.reportUsage(usage);
    }).catch(() => undefined).finally(() => {
      this.promptUsage = undefined;
    });
    this.turn = response
      .then(
        result => acpPromptResult(result, entry.turnResult),
        (error): AcpTurnResult => this.closing ? { status: 'cancelled' }
          : { status: 'failed', reason: entry.turnResult?.status === 'failed' ? entry.turnResult.reason : acpRequestError(error) },
      )
      .then(result => {
        if (this.interrupting && result.status !== 'failed')
          result = { status: this.yieldingForTasks && !this.closing ? 'completed' : 'cancelled' };
        if (!this.remote && result.status === 'failed') this.log?.('turn_failed', {
          sessionId: this.session, pid: this.child.pid, elapsedMs: Date.now() - startedAt,
          ...acpErrorFields(result.reason),
        });
        entry.turnResult = result;
        this.history?.save(entry);
        this.state.lastTurnStatus = result.status;
        this.state.turnDurationMs = Math.max(0, Date.now() - startedAt);
        if (result.status === 'failed') this.state.sendingNowId = undefined;
        if (result.status !== 'completed' && !this.state.sendingNowId) this.state.queuePaused = true;
        const reply = this.state.entries.slice(replyStart).findLast(item => item.kind === 'assistant');
        const text = [reply?.text.trim(), reply?.images?.length ? '[包含图片，请在 YiSpace 桌面端查看]' : ''].filter(Boolean).join('\n');
        const waiting = this.inputEvents?.finished(next.id, result, text);
        if (waiting) {
          this.waitingInputId = waiting;
          this.state.lastTurnStatus = 'waiting';
        }
        if (!next.onReply) return;
        if (result.status === 'cancelled') next.onReply('本轮 ACP 执行已停止。');
        else if (result.status === 'failed') next.onReply('本轮 ACP 执行意外终止，请在桌面端查看原因。');
        else {
          next.onReply(waiting ? '已委派，等待 YiSpace 回报。' : text || '本轮已完成，没有文字回复。');
        }
      })
      .finally(() => {
        void this.turnTools?.close();
        this.turnTools = undefined;
        this.approvals.cancel();
        this.questions.cancel(true);
        this.state.turnStartedAt = undefined;
        this.state.working = false;
        this.state.activeInputId = undefined;
        if (!this.pending.length) this.state.queuePaused = false;
        this.runNext();
      });
  }
  async yieldForTasks(inputId: string) {
    if (this.remote || this.closing || this.interrupting || !this.state.working || this.state.activeInputId !== inputId) return;
    await this.interruptTurn(true);
  }
  cancel() {
    this.state.sendingNowId = undefined;
    if (this.state.working) this.state.queuePaused = true;
    else if (this.state.lastTurnStatus === 'waiting') {
      this.waitingInputId = undefined;
      this.state.lastTurnStatus = 'cancelled';
      this.notify();
    }
    return this.interruptTurn();
  }
  private async interruptTurn(yieldingForTasks = false) {
    this.yieldingForTasks = yieldingForTasks;
    this.interrupting = true;
    void this.turnTools?.close();
    this.turnTools=undefined;
    this.approvals.cancel();
    this.questions.cancel(true);
    if (this.remote) return this.remote.cancel();
    if (this.session && this.state.connected && this.state.working)
      await this.connection.agent.notify('session/cancel', { sessionId: this.session });
  }
  close() {
    return (this.closing ??= this.shutdown());
  }
  private async shutdown() {
    this.questions.cancel();
    if (this.remote) {
      try { await this.cancel(); } catch { /* The server may already be offline. */ }
      await this.turn;
      await this.remote.close();
      this.history?.close();
      this.state.connected = false;
      clearTimeout(this.timer);
      return;
    }
    try {
      await this.cancel().catch(error => {
        if (!this.ssh) throw error;
        this.log?.('cancel_failed', acpErrorFields(error));
      });
      if (this.turn) await Promise.race([this.turn, new Promise((resolve) => setTimeout(resolve, 2500))]);
      if (this.session && this.state.connected)
        await this.connection.agent
          .request(
            'session/close',
            { sessionId: this.session },
            { cancellationSignal: AbortSignal.timeout(2500), stopWaitingOnCancel: true },
          )
          .catch(() => {});
    } finally {
      this.state.connected = false;
      this.connection.close();
      this.child.stdin.end();
      const kill = setTimeout(() => {
        if (this.child.pid && this.child.exitCode === null) {
          if (process.platform !== 'win32') return this.child.kill('SIGKILL');
          void runFile('taskkill.exe', ['/PID', String(this.child.pid), '/T', '/F']).catch(() =>
            this.child.kill(),
          );
        }
      }, 2500);
      await this.exited;
      clearTimeout(kill);
      clearTimeout(this.timer);
    }
  }
}
