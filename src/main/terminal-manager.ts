import type { Diagnostics } from './diagnostics';
import { acpErrorFields, type AcpLog } from './acp-diagnostics';
import { WorkAcp, installWorkTool, inspectAcp, inspectAllAcp } from './work-acp';
import { RequestError } from '@agentclientprotocol/sdk';
import { acpRequestError } from './acp-turn-result';
import { AcpTaskService, delegationInstructions, isDelegationMessage } from './acp-tasks';
import { acpInputText, chatDelegationTargets } from '../shared/acp-tasks';
import { limitName } from '../shared/conversation';
import type { Scheduler } from './scheduler';
import { capabilityIds, inlineCapabilities, type Capabilities } from './capabilities';
import { randomUUID } from 'node:crypto';
import { AcpTaskMcp } from './acp-task-mcp';
import { RemoteWorkAcp, remoteEndpoint } from './remote-work-acp';
import { RemoteAcpHistory } from './remote-acp-history';
import { dialog, safeStorage } from 'electron';
import { agyFullAccess, DEFAULT_REMOTE_ACP_ENDPOINT, DEFAULT_REMOTE_ACP_MODEL, engineIds, localAcpArgs, workEngines, type WorkEngine } from '../shared/work-engines';
import { workRuntimes } from './work-engine-runtime';
import { DEFAULT_REMOTE_PERMISSION, remotePermissions, type WorkMode } from '../shared/workbench';
import { EventEmitter } from 'node:events';
import { mkdirSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import { readFile, writeFile, readdir, rm, rmdir } from 'node:fs/promises';
import { createWorkspaceFile, deleteWorkspaceFile, previewWorkspaceFile, saveWorkspaceFile } from './workspace-file';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, isAbsolute, resolve, sep } from 'node:path';
import { type TerminalActivity, sessionUuid as UUID } from './terminal-session';
import type { IPty } from 'node-pty';
import { z } from 'zod';
import { Store, id, terminalProjectFor } from './store';
import { LocalTools, directory, psQuote } from './local-tools';
import { GitManager } from './git-manager';
import { isWorktreeCache, WorktreeDeletion } from './worktree-deletion';
import { t as translate } from '../shared/i18n';
import { parseTerminalArguments } from '../shared/terminal-command';
import { TerminalConfig } from './terminal-config';
import { findServer, sessionTarget, shellLaunch, sshAcpLaunch } from './ssh';
import { defaultSshIdleMinutes } from '../shared/ssh';
import { usesYxCatalog } from '../shared/model-catalog';
import { compareListOrder, moveListEntry } from '../shared/list-order';
import type { YxUsageReporter } from './yxai-usage-report';
import type {
  TerminalRecord,
  TerminalBuffer,
  TerminalEvent,
  TerminalProcess,
  TreeEntry,
} from '../shared/workbench';

const ID = z.string().min(1).max(150);

const titleText = (text: string) => text.replace(/\s+/g, ' ').trim();

function acpTitleChange(record: TerminalRecord, session: WorkAcp, title?: string) {
  if (!record.acpTitleSource || record.mode !== 'acp' || record.archivedAt) return;
  if (!title && record.acpTitleSource !== 'default') return;
  const latest = session.state.entries.findLast((entry) => entry.kind === 'user');
  if (isDelegationMessage(latest?.text) || isDelegationMessage(title)) return;
  const first = session.state.entries.find(
    (entry) =>
      entry.kind === 'user' &&
      !isDelegationMessage(entry.text) &&
      !/^\s*<send_user_message_question_reply\b/.test(entry.text) &&
      (entry.text.trim() || entry.images?.length),
  );
  if (!first && (!title || !record.sessionId || latest)) return;
  const [message, file] = (first?.text ?? '').split(/(?:^|\n)📎 /, 2);
  const attachment = file || first?.images?.[0]?.name;
  const prompt =
    titleText(acpInputText(message).split('<yispace_agent_references>', 1)[0]) ||
    (attachment ? '📎 ' + attachment : '');
  const native = titleText(title ?? '');
  const prefix = titleText([message, file].filter(Boolean).join(' '));
  const echo =
    native === prompt ||
    native === prefix ||
    native === titleText(first?.text ?? '') ||
    (native.endsWith('…') && prefix.startsWith(native.slice(0, -1))) ||
    ((file || first?.capabilityNames?.length) && native.startsWith(prefix + ' '));
  const generated = native && !echo && !/<(?:yispace_|send_user_message_question_reply)/.test(native);
  if (!generated && record.acpTitleSource !== 'default') return;
  const name = generated
    ? native
        .slice(0, 80)
        .replace(/[\uD800-\uDBFF]$/, '')
        .trimEnd()
    : limitName(prompt).trimEnd();
  const acpTitleSource = generated ? 'agent' : 'prompt';
  if (!name || (name === record.name && record.acpTitleSource === acpTitleSource)) return;
  return { name, acpTitleSource } as const;
}

function sessionScope(record?: Pick<TerminalRecord, 'target' | 'remoteEndpoint'>) {
  return record?.target?.kind === 'ssh' ? 'ssh:' + record.target.serverId : record?.remoteEndpoint;
}

function remoteKeyFile(slot?: TerminalRecord['remoteKeySlot']) {
  return slot === 'alternate' ? 'remote-key-alt.bin' : 'remote-key.bin';
}

type Live = {
  pty: IPty;
  exited: Promise<void>;
  submitted: boolean;
  buffer: string;
  sequence: number;
  truncated: boolean;
  status: 'running' | 'exited';
  exitCode?: number;
  timer?: NodeJS.Timeout;
  session?: TerminalActivity;
  error?: string;
  command: string;
};
function closeTab(tabs: { ids: string[]; selected?: string }, id: string) {
  const index = tabs.ids.indexOf(id);
  if (index < 0) return;
  tabs.ids.splice(index, 1);
  if (tabs.selected === id) tabs.selected = tabs.ids[Math.min(index, tabs.ids.length - 1)];
}

export class TerminalManager extends EventEmitter {
  readonly tasks: AcpTaskService;
  private taskMcp: AcpTaskMcp;
  private live = new Map<string, Live>();
  private acp = new Map<string, WorkAcp>();
  private sshIdle = new Map<string, { lastActivity: number; files: number }>();
  private sshTimer?: NodeJS.Timeout;
  private transitions = new Map<string, Promise<unknown>>();
  private deletingProjects = new Set<string>();
  private deletingWorktree?: string;
  private worktreeDeletion: WorktreeDeletion;
  private openingSessions = new Map<string, string>();
  private pendingModes = new Map<string, WorkMode>();
  private processErrors = new Map<string, string>();
  private opening = new Set<string>();
  private installing?: Promise<void>;
  private starting = new Set<string>();
  private closed = false;
  localAcpTurn?: (id: string, inputId: string) => ((part: 'input' | 'reply', text: string) => void) | undefined;
  constructor(
    private store: Store,
    private tools: LocalTools,
    private runtimeExecutable = '',
    private getProviderKey?: () => string,
    private logs?: Diagnostics,
    git = new GitManager(store, tools),
    chat?: Scheduler,
    private capabilities?: Capabilities,
    private usageReporter?: YxUsageReporter,
  ) {
    super();
    this.worktreeDeletion = new WorktreeDeletion(store, tools, git, id => {
      const session = this.acp.get(id);
      const terminal = this.live.get(id);
      if (this.closed || this.opening.has(id) || this.starting.has(id) || this.pendingModes.has(id) ||
          this.turnActive(id) || session?.state.approvals?.length || session?.state.questions?.length ||
          session?.turnStatus === 'waiting' || (terminal?.status === 'running' && terminal.submitted &&
            (!terminal.session || terminal.session.turnStatus === 'idle')))
        throw new Error(translate('app.worktree.busy'));
    });
    this.tasks = new AcpTaskService(store, {
      chat,
      view: id => this.acp.get(id)?.state,
      worktreeBranch: (creator, workspace) => git.delegatedWorktreeBranch(creator, workspace),
      yieldTurn: async (id, inputId) => { await this.acp.get(id)?.yieldForTasks(inputId); },
      create: async (creator, { engine, model, remote, worktree }) => {
        if (remote && worktree) this.yiKeyForEndpoint(DEFAULT_REMOTE_ACP_ENDPOINT);
        const linked = worktree ? await git.addWorktreeWithBranch(creator.workspace, worktree.name) : undefined;
        const workspace = linked?.path ?? creator.workspace;
        const inheritedModel = engine === creator.engine && creator.acpModelExplicit !== false ? creator.acpModel : undefined;
        const inheritedEffort = engine === creator.engine && creator.acpReasoningEffortExplicit !== false
          ? creator.acpReasoningEffort : undefined;
        const selectedModel = model ?? inheritedModel;
        return this.saveRecord(
          { name: workEngines[engine].name, engine, workspace, mode: 'acp' }, creator.projectId,
          remote ? { endpoint: DEFAULT_REMOTE_ACP_ENDPOINT, useYiKey: true, modelId: model ?? DEFAULT_REMOTE_ACP_MODEL } : undefined,
          remote ? undefined : {
            ...(selectedModel !== undefined && { acpModel: selectedModel, acpModelExplicit: true }),
            ...(engine === creator.engine && {
              acpPermission: creator.acpPermission,
              ...(inheritedEffort !== undefined && { acpReasoningEffort: inheritedEffort, acpReasoningEffortExplicit: true }),
            }),
          }, { delegated: { branch: linked?.branch } });
      },
      submit: async (id, text, inputId) => {
        if (!this.tasks.canSubmit(id, inputId)) return;
        await this.call('terminal.acp.open', id, undefined, undefined, true);
        await this.call('terminal.acp.submitTask', { id, text, inputId });
      },
      remove: async (id, inputId) => { await this.call('terminal.acp.removeTask', { id, inputId }); },
      reorder: async (id, inputId, beforeId) => { await this.call('terminal.acp.reorderTask', { id, inputId, beforeId }); },
    });
    this.taskMcp = new AcpTaskMcp(this.tasks,async (actorId,args)=>{
      const tools = this.acp.get(actorId)?.turnTools;
      if (!tools) throw new Error('本轮未选择工具');
      return tools.invoke(args);
    });
    this.tasks.start();
  }
  get busy() {
    return this.starting.size > 0 || this.transitions.size > 0 ||
      [...this.live.values()].some(terminal => terminal.status === 'running') ||
      [...this.acp.values()].some(session => session.busy);
  }
  isOpenAcp(id: string) {
    const record = this.store.state.terminals.find(t => t.id === id);
    return record?.mode === 'acp' && !record.archivedAt && !!this.store.state.settings.terminalTabs?.ids.includes(id)
      && !this.closed && !this.opening.has(id) && !this.deletingProjects.has(record.projectId ?? '')
      && !!this.acp.get(id)?.state.connected;
  }
  states(): TerminalProcess[] {
    const processes: TerminalProcess[] = [];
    for (const { id, engine, acpPermission, archivedAt, target } of this.store.state.terminals) {
      if (archivedAt) continue;
      const acp = this.acp.get(id);
      const terminal = this.live.get(id);
      const opening = this.opening.has(id);
      const connectionError = acp && !acp.state.connected ? acp.state.error : undefined;
      const error = this.processErrors.get(id) ?? (acp ? connectionError : terminal?.error);
      if (!acp && !terminal && !opening && !error) continue;
      const status = acp ? (acp.state.connected ? 'running' : 'exited') : terminal?.status;
      processes.push({
        id,
        status: opening ? 'starting' : status ?? 'exited',
        acpConnected: this.isOpenAcp(id),
        turnStatus: acp?.turnStatus ?? terminal?.session?.turnStatus ?? 'idle',
        exitCode: acp ? undefined : terminal?.exitCode,
        command: acp && target?.kind === 'ssh' ? 'SSH · ' + workEngines[engine].adapter
          : acp ? [workEngines[engine].adapter, ...localAcpArgs(engine, acpPermission)].join(' ') : terminal?.command,
        pendingMode: this.pendingModes.get(id),
        error: error && target?.kind === 'ssh' && !opening && status !== 'running'
          ? error.replace(/。?$/, '。') + '请点击右下角的「重新连接终端」按钮重新连接。' : error,
      });
    }
    return processes;
  }
  private turnActive(id: string) {
    const terminal = this.live.get(id);
    const acp = this.acp.get(id)?.state;
    return acp?.working || !!acp?.queued.length || (terminal?.status === 'running' && terminal.session?.working);
  }
  private watchSsh({ id, target }: TerminalRecord) {
    if (target?.kind !== 'ssh') return;
    this.sshIdle.set(id, { lastActivity: Date.now(), files: 0 });
    this.sshTimer ??= setInterval(() => this.checkSshIdle(), 5000).unref();
  }
  private unwatchSsh(id: string) {
    if (!this.sshIdle.delete(id) || this.sshIdle.size) return;
    clearInterval(this.sshTimer);
    this.sshTimer = undefined;
  }
  private sshActivity(id: string) {
    const idle = this.sshIdle.get(id);
    if (idle) idle.lastActivity = Date.now();
  }
  async withSshFiles<Result>(id: string, run: () => Promise<Result>) {
    const idle = this.sshIdle.get(id);
    if (!idle) return run();
    idle.files++;
    try {
      return await run();
    } finally {
      idle.files--;
      idle.lastActivity = Date.now();
    }
  }
  private checkSshIdle() {
    const minutes = this.store.state.settings.sshIdleTimeoutMinutes ?? defaultSshIdleMinutes;
    if (this.closed || !minutes) return;
    const cutoff = Date.now() - minutes * 60000;
    for (const [id, idle] of this.sshIdle) {
      if (idle.lastActivity > cutoff || idle.files || this.transitions.has(id)) continue;
      const session = this.acp.get(id);
      if (session && (!session.state.connected || this.turnActive(id) || session.state.approvals?.length ||
          session.state.questions?.length || session.turnStatus === 'waiting')) continue;
      this.unwatchSsh(id);
      const operation = this.expireSsh(id, minutes).finally(() => {
        if (this.transitions.get(id) === operation) this.transitions.delete(id);
      });
      this.transitions.set(id, operation);
    }
  }
  private async expireSsh(id: string, minutes: number) {
    try {
      const live = this.live.get(id);
      if (live?.status === 'running') {
        this.stop(id);
        await live.exited;
      } else await this.closeAcp(id);
      this.processErrors.set(id, `SSH 已空闲 ${minutes} 分钟，连接已自动断开。`);
      this.logs?.write('info', 'ssh.idle_timeout', { terminalId: id, minutes });
    } catch (error) {
      this.processErrors.set(id, `关闭 SSH 连接失败：${(error as Error).message}`);
    }
    this.emit('changed');
  }
  private finishPendingSwitch(id: string) {
    const mode = this.pendingModes.get(id);
    if (!mode || this.closed || this.turnActive(id)) return;
    this.pendingModes.delete(id);
    void this.call('terminal.switch', { id, mode }).catch(error => {
      this.processErrors.set(id, String(error));
      this.emit('changed');
    });
  }
  private record(value: unknown) {
    const key = ID.parse(value);
    const record = this.store.state.terminals.find((t) => t.id === key);
    if (!record) throw new Error('终端记录不存在');
    return record;
  }
  private terminalConfig(id: unknown) {
    const record = this.record(id);
    if (record.target || record.remoteEndpoint) throw new Error('仅支持本地工具配置');
    return new TerminalConfig(() => this.tools.env(), record.engine);
  }
  private activeRecord(value: unknown) {
    const record = this.record(value);
    if (record.archivedAt) throw new Error('会话已归档，请先恢复后再操作');
    return record;
  }
  private yiKeyForEndpoint(endpoint: string) {
    if (!usesYxCatalog(endpoint)) throw new Error('自定义服务器请手动填写该服务器的 API Key');
    const { provider, settings } = this.store.state;
    const key = !settings.signedOut && usesYxCatalog(provider.baseUrl) && provider.hasKey && this.getProviderKey?.();
    if (!key) throw new Error('当前没有可用的意心 Ai 密钥，请先登录或手动填写 API Key');
    return key;
  }
  private moveSession(id: string, position: 'first' | 'last' | 'pin' | 'activity') {
    const record = this.activeRecord(id);
    if (position === 'activity' && record.pinned) return;
    const pinned = position === 'pin' ? !record.pinned : !!record.pinned;
    const peers = this.store.state.terminals.filter(t => t.id !== id && !t.archivedAt && t.projectId === record.projectId && !!t.pinned === pinned).sort(compareListOrder);
    const target = position === 'last' ? peers.at(-1) : peers[0];
    if (position !== 'pin' && (!target || (position === 'last' ? compareListOrder(record, target) > 0 : compareListOrder(record, target) < 0))) return;
    const order = peers.map(t => t.id);
    if (position === 'last') order.push(id); else order.unshift(id);
    this.store.mutate(s => {
      const ranks = new Map(order.map((key, index) => [key, index]));
      for (const t of s.terminals) {
        if (t.id === id) t.pinned = pinned;
        const rank = ranks.get(t.id);
        if (rank !== undefined) t.listOrder = rank;
      }
    });
  }
  private assertSessionOwner(id: string, sessionId?: string, scope = sessionScope(this.store.state.terminals.find(item => item.id === id))) {
    if (!sessionId) return;
    const uuid = sessionId.toLowerCase();
    // Use the first saved owner for legacy records already sharing a thread.
    const owner = this.store.state.terminals.find(item => sessionScope(item) === scope && item.sessionId?.toLowerCase() === uuid);
    if (owner && owner.id !== id)
      throw new Error(owner.archivedAt ? '此会话已归档（「' + owner.name + '」），请在设置 → 数据管理 → 归档数据中恢复。' : '此会话已在项目列表中，请打开「' + owner.name + '」。');
    const opening = this.openingSessions.get(uuid);
    if (!scope && opening && opening !== id) throw new Error('此会话正在其他会话记录中打开。');
    for (const [key, session] of this.acp)
      if (key !== id && session.state.connected && session.sessionId?.toLowerCase() === uuid &&
          sessionScope(this.store.state.terminals.find(item => item.id === key) ?? { remoteEndpoint: session.endpoint }) === scope)
        throw new Error('此会话已在其他会话记录中打开。');
  }
  private captureSession(record: TerminalRecord, current: Live) {
    if (!current.session || this.closed || this.live.get(record.id) !== current || current.error) return;
    const saved = this.record(record.id).sessionId;
    const previous = current.session.turnStatus;
    const sessionId = current.session.savedId(saved);
    if (previous !== current.session.turnStatus) {
      if (current.session.working) this.moveSession(record.id, 'activity');
      this.emit('changed');
    }
    if (!sessionId) return;
    try {
      this.saveSession(record.id, sessionId);
    } catch (error) {
      current.error = (error as Error).message;
      // The native history picker can select an already owned thread. Close this second attachment.
      this.stopProcess(current);
      this.emit('changed');
      return;
    }
    return sessionId;
  }
  private saveSession(terminalId: string, sessionId: string) {
    this.assertSessionOwner(terminalId, sessionId);
    if (this.closed || this.record(terminalId).sessionId === sessionId) return;
    this.store.mutate((s) => {
      const entry = s.terminals.find(t => t.id === terminalId)!;
      entry.sessionId = sessionId;
      entry.updatedAt = Date.now();
    });
  }
  private async launch(record: TerminalRecord, workspace: string) {
    if (record.target) return { ...shellLaunch(this.store, record.target), session: undefined, environment: undefined };
    const tool = workEngines[record.engine];
    const env = await this.tools.inspect(true);
    const shell = env.windows ? env.powershell : env.posixShell;
    if (!shell) throw new Error('未找到可用的终端 Shell');
    const executable = env[tool.cliPath];
    if (!executable) {
      const install = tool.cliPackage ? '请按环境引导使用 npm 安装' : '请按官方指南安装 Antigravity CLI';
      throw new Error('未找到 ' + tool.name + ' 命令，' + install + '后重新检测');
    }
    const dbDir = join(this.store.root, 'terminal-state', record.id);
    mkdirSync(dbDir, { recursive: true });
    const { session, args, displayArgs, environment } = workRuntimes[record.engine]
      .terminal(record, workspace, dbDir, this.tools.env());
    let shellArgs: string[];
    if (env.windows) {
      const command = `& ${psQuote(executable)} ${args.map(psQuote).join(' ')}`;
      const script = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); $OutputEncoding = [Console]::OutputEncoding; Set-Location -LiteralPath ${psQuote(workspace)}; ${command}; $Host.UI.RawUI.WindowTitle = ${psQuote(session.exitTitle)}`;
      shellArgs = ['-NoLogo', '-NoExit', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
    } else {
      shellArgs = ['-c', 'title=$1; shift; "$@"; printf "\\033]0;%s\\007" "$title"; exec "$0" -i',
        shell, session.exitTitle, executable, ...args];
    }
    return { file: shell, args: shellArgs, session, environment, command: [tool.command, ...displayArgs].join(' ') };
  }
  private async start(record: TerminalRecord, cols: number, rows: number) {
    if (this.closed) throw new Error('应用正在退出');
    this.assertSessionOwner(record.id, record.sessionId);
    const previous = this.live.get(record.id);
    if (previous?.status === 'running') return this.buffer(record.id);
    if (record.target?.kind === 'ssh' && previous) await previous.exited;
    if (this.starting.has(record.id)) throw new Error('终端正在启动');
    this.starting.add(record.id);
    try {
      const workspace = directory(record.workspace);
      const { file, args, session, environment, command } = await this.launch(record, workspace);
      const pty = await import('node-pty');
      if (this.closed) throw new Error('应用正在退出');
      const terminalEnv = this.tools.env();
      for (const key of Object.keys(terminalEnv))
        if (['NO_COLOR', 'FORCE_COLOR', 'CLICOLOR', 'TERM', 'COLORTERM'].includes(key.toUpperCase()))
          delete terminalEnv[key];

      const child = pty.spawn(
        file,
        args,
        {
          name: 'xterm-256color',
          cols,
          rows,
          cwd: workspace,
          env: {
            ...terminalEnv,
            ...environment,
            TERM: 'xterm-256color',
            COLORTERM: 'truecolor',
            CLICOLOR: '1',
            FORCE_COLOR: '1',
            TERM_PROGRAM: 'YiSpace',
          } as Record<string, string>,
          useConpty: process.platform === 'win32',
        },
      );
      let resolveExit!: () => void;
      const current: Live = {
        exited: new Promise<void>(resolve => { resolveExit = resolve; }),
        submitted: false,
        pty: child,
        buffer: '',
        sequence: 0,
        truncated: false,
        status: 'running',
        session,
        command,
        timer: session && setInterval(() => {
          try {
            this.captureSession(record, current);
            this.finishPendingSwitch(record.id);
          } catch {}
        }, 1500),
      };
      current.timer?.unref();
      this.live.set(record.id, current);
      this.watchSsh(record);
      child.onData((data) => {
        if (this.live.get(record.id) !== current) return;
        if (data) this.sshActivity(record.id);
        if (session) {
          const prefix = session.prefix;
          const finished = session.finished;
          const previousTurn = session.turnStatus;
          session.observe(data);
          if (previousTurn !== session.turnStatus) {
            if (session.turnStatus === 'working') this.moveSession(record.id, 'activity');
            this.emit('changed');
          }
          if (prefix !== session.prefix || finished !== session.finished) this.captureSession(record, current);
          this.finishPendingSwitch(record.id);
        }
        current.sequence++;
        current.buffer += data;
        if (current.buffer.length > 1024 * 1024) {
          current.buffer = current.buffer.slice(-1024 * 1024);
          current.truncated = true;
        }
        this.emit('data', { id: record.id, sequence: current.sequence, data } satisfies TerminalEvent);
      });
      child.onExit(({ exitCode }) => {
        resolveExit();
        const naturallyExited = current.status === 'running';
        current.status = 'exited';
        current.exitCode = exitCode;
        clearInterval(current.timer);
        if (naturallyExited) {
          try {
            child.kill();
          } catch {
            /* Release ConPTY handles after shell exit. */
          }
        }
        if (!this.closed && this.live.get(record.id) === current) {
          this.unwatchSsh(record.id);
          if (naturallyExited && record.target?.kind === 'ssh' && exitCode !== 0) {
            current.error = `SSH 连接已断开（退出码 ${exitCode}）。`;
            this.logs?.write('info', 'ssh.terminal_exit', { terminalId: record.id, exitCode });
          }
          try {
            this.captureSession(record, current);
          } catch {}
          this.finishPendingSwitch(record.id);
          this.emit('changed');
        }
      });
      this.store.mutate((s) => {
        const t = s.terminals.find((t) => t.id === record.id)!;
        t.startedAt ??= Date.now();
        t.updatedAt = Date.now();
      });
      this.emit('changed');
      return this.buffer(record.id);
    } finally {
      this.starting.delete(record.id);
    }
  }
  private buffer(id: string): TerminalBuffer {
    const live = this.live.get(id);
    return { data: live?.buffer ?? '', sequence: live?.sequence ?? 0, truncated: live?.truncated ?? false };
  }
  stop(id: string) {
    const current = this.live.get(id);
    if (!current || current.status !== 'running') return;
    this.unwatchSsh(id);
    try {
      this.captureSession(this.record(id), current);
    } catch {}
    this.stopProcess(current);
    this.emit('changed');
  }
  private stopProcess(current: Live) {
    if (current.status !== 'running') return;
    clearInterval(current.timer);
    current.status = 'exited';
    current.pty.kill();
  }
  processDescriptors() {
    const records = new Map(this.store.state.terminals.map((item) => [item.id, item]));
    const acp: {
      id: string;
      name: string;
      engine: WorkEngine;
      workspace: string;
      status: 'working' | 'idle' | 'blocked';
      pid?: number;
      isSsh: boolean;
      isRemote: boolean;
    }[] = [];
    for (const [id, session] of this.acp) {
      const record = records.get(id);
      if (!record) continue;
      const turnStatus = session.turnStatus;
      acp.push({
        id,
        name: record.name,
        engine: record.engine,
        workspace: record.workspace,
        status: turnStatus === 'working' ? 'working' : turnStatus === 'blocked' ? 'blocked' : 'idle',
        pid: session.pid,
        isSsh: record.target?.kind === 'ssh',
        isRemote: !!record.remoteEndpoint,
      });
    }
    const terminals: {
      id: string;
      name: string;
      command: string;
      workspace: string;
      status: 'running' | 'exited';
      pid: number;
      isSsh: boolean;
    }[] = [];
    for (const [id, live] of this.live) {
      if (live.status !== 'running') continue;
      const record = records.get(id);
      terminals.push({
        id,
        name: record?.name ?? id,
        command: live.command,
        workspace: record?.workspace ?? '',
        status: live.status,
        pid: live.pty.pid,
        isSsh: record?.target?.kind === 'ssh',
      });
    }
    return { acp, terminals };
  }
  dispose() {
    this.closed = true;
    this.tasks.stop();
    return this.stopAll().finally(() => this.taskMcp.close());
  }
  async stopAll() {
    this.tasks.pause();
    this.pendingModes.clear();
    for (const id of this.live.keys()) this.stop(id);
    await Promise.allSettled([...this.transitions.values()]);
    for (const id of this.live.keys()) this.stop(id);
    await Promise.all([...this.acp.keys()].map(id => this.closeAcp(id)));
  }
  async call(method: string, raw: unknown, accepting?: () => boolean, onReply?: (text: string) => void, internal = false): Promise<unknown> {
    if (this.deletingWorktree) {
      const deleting = this.deletingWorktree;
      const input = raw as { id?: string; ids?: string[] } | null;
      if (method === 'terminal.worktree.delete' || raw === deleting || input?.id === deleting ||
          (Array.isArray(raw) && raw.includes(deleting)) || (Array.isArray(input?.ids) && input.ids.includes(deleting)) ||
          (method === 'terminal.project.delete' && this.record(deleting).projectId === raw))
        throw new Error(translate('app.worktree.busy'));
    }
    if (!this.closed && !internal && ['terminal.acp.open', 'terminal.tasks.create', 'terminal.tasks.retry', 'terminal.tasks.redeliver', 'terminal.tasks.complete'].includes(method)) this.tasks.resume();
    if (method.startsWith('terminal.tasks.')) {
      const p = z.object({ id: ID, taskId: ID.optional(), beforeId: ID.optional(), prompt: z.string().trim().min(1).max(100000).optional(), input: z.unknown().optional() }).parse(raw);
      switch (method) {
        case 'terminal.tasks.agents': return this.tasks.agents(p.id);
        case 'terminal.tasks.createAgent': return this.tasks.createAgent(p.id, p.input);
        case 'terminal.tasks.create': return this.tasks.create(p.id, p.input);
        case 'terminal.tasks.list': return this.tasks.list(p.id);
        case 'terminal.tasks.status': return this.tasks.status(p.id, ID.parse(p.taskId));
        case 'terminal.tasks.cancel': return this.tasks.cancel(p.id, ID.parse(p.taskId));
        case 'terminal.tasks.retry': return this.tasks.retry(p.id, ID.parse(p.taskId), p.prompt);
        case 'terminal.tasks.reorder': return this.tasks.reorder(p.id, ID.parse(p.taskId), p.beforeId);
        case 'terminal.tasks.redeliver': return this.tasks.redeliver(p.id, ID.parse(p.taskId));
        case 'terminal.tasks.complete': return this.tasks.complete(p.id, ID.parse(p.taskId));
      }
      throw new Error('未知任务操作');
    }
    if (method === 'terminal.acp.check') return inspectAcp(this.tools, z.enum(engineIds).default('codex').parse(raw ?? undefined));
    if (method === 'terminal.acp.checkAll') return inspectAllAcp(this.tools);
    if (method === 'terminal.acp.install') {
      const { engine, part, upgrade } = z.object({
        engine: z.enum(engineIds),
        part: z.enum(['cli', 'adapter']),
        upgrade: z.boolean().optional(),
      }).parse(
        typeof raw === 'string' ? { engine: 'codex', part: raw === 'codex' ? 'cli' : raw } : raw,
      );
      if (this.installing) throw new Error('安装正在进行');
      this.installing = installWorkTool(engine, part, { upgrade, tools: this.tools });
      try { await this.installing; return await inspectAcp(this.tools, engine); }
      finally { this.installing = undefined; }
    }
    if ((method === 'terminal.archive' && Array.isArray(raw)) || method === 'terminal.deleteArchived' ||
        (method === 'terminal.restore' && raw && typeof raw === 'object' && 'ids' in raw)) {
      const input = method === 'terminal.restore' ? (raw as { ids: unknown }).ids : raw;
      const ids = [...new Set(z.array(ID).min(1).max(500).parse(input))];
      const records = ids.map(id => this.record(id));
      if (records.some(record => this.deletingProjects.has(record.projectId ?? '')))
        throw new Error('项目正在删除');
      const operation = Promise.allSettled(ids.map(id => this.transitions.get(id)))
        .then(() => this.dispatch(method, method === 'terminal.restore' ? raw : ids));
      for (const id of ids) this.transitions.set(id, operation);
      try { return await operation; }
      finally {
        for (const id of ids) if (this.transitions.get(id) === operation) this.transitions.delete(id);
      }
    }
    const key = typeof raw === 'string' ? raw : (raw as { id?: string } | null)?.id;
    const owner = key && this.store.state.terminals.find(t => t.id === key)?.projectId;
    if (owner && this.deletingProjects.has(owner)) throw new Error('项目正在删除');
    if (method === 'terminal.worktree.preview') return this.worktreeDeletion.preview(ID.parse(raw));
    if (method === 'terminal.worktree.delete') {
      const id = ID.parse(key);
      if (this.transitions.has(id)) throw new Error(translate('app.worktree.busy'));
      this.deletingWorktree = id;
      const operation = this.worktreeDeletion.execute(raw, () => this.stopForWorktreeDeletion(id),
        () => this.dispatch('terminal.delete', id));
      this.transitions.set(id, operation);
      try { return await operation; }
      finally {
        this.transitions.delete(id);
        this.deletingWorktree = undefined;
      }
    }
    // Serialize submissions with session changes so attachment reads preserve send order.
    if (key && [
      'terminal.open', 'terminal.acp.open', 'terminal.acp.configure', 'terminal.acp.permission', 'terminal.acp.send', 'terminal.acp.newChat',
      'terminal.acp.sendQueuedNow', 'terminal.acp.resumeQueue', 'terminal.acp.clearQueue', 'terminal.switch', 'terminal.restart',
      'terminal.acp.submitTask', 'terminal.acp.removeTask', 'terminal.acp.reorderTask', 'terminal.config.quick.save',
      'terminal.stop', 'terminal.delete', 'terminal.archive', 'terminal.restore', 'terminal.save', 'terminal.session.edit', 'terminal.project.delete', 'terminal.acp.stopTurns',
    ].includes(method)) {
      const previous = this.transitions.get(key);
      const operation = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
        if (method !== 'terminal.restore' && method !== 'terminal.delete' && method !== 'terminal.stop' &&
            this.store.state.terminals.some(record => record.id === key && record.archivedAt))
          throw new Error('会话已归档，请先恢复后再操作');
        if (accepting && (!accepting() || !this.isOpenAcp(key))) throw new Error('绑定已更换或桌面端会话未开启');
        const starting =
          (method === 'terminal.restart' && this.record(key).target?.kind === 'ssh') ||
          (method === 'terminal.open' && this.live.get(key)?.status !== 'running') ||
          (method === 'terminal.acp.open' && !this.acp.get(key)?.state.connected);
        if (!starting) return this.dispatch(method, raw, onReply);
        this.processErrors.delete(key);
        this.opening.add(key);
        this.emit('changed');
        try {
          return await this.dispatch(method, raw);
        } catch (error) {
          this.processErrors.set(key, (error as Error).message);
          throw error;
        } finally {
          this.opening.delete(key);
          this.emit('changed');
        }
      });
      this.transitions.set(key, operation);
      try { return await operation; }
      finally { if (this.transitions.get(key) === operation) this.transitions.delete(key); }
    }
    return this.dispatch(method, raw);
  }
  private async requireAcp(engine: WorkEngine) {
    const env = await inspectAcp(this.tools, engine);
    if ((!env.cli || !env.adapter) && workEngines[engine].adapterArgs.length)
      throw new Error('请安装或更新 Antigravity CLI，并确认 agy acp 可用后重新检测。');
    if (!env.cli || !env.adapter) throw new Error('ACP 环境未就绪，请安装 ' + workEngines[engine].name + ' CLI 和 ACP 适配器后重新检测。');
  }
  private async remoteApiKey(record: TerminalRecord) {
    const endpoint = record.remoteEndpoint!;
    if (record.remoteUseYiKey) return this.yiKeyForEndpoint(endpoint);
    const file = join(this.store.root, 'terminal-state', record.id, remoteKeyFile(record.remoteKeySlot));
    const credentials = JSON.parse(safeStorage.decryptString(await readFile(file)));
    if (credentials.endpoint !== endpoint) throw new Error('会话地址与保存的密钥不匹配');
    return credentials.apiKey as string;
  }
  private updateAcpTitle(id: string, session: WorkAcp, title?: string) {
    if (this.closed || this.store.state.settings.acpAutoTitle === false || this.acp.get(id) !== session) return;
    const record = this.store.state.terminals.find(item => item.id === id);
    const change = record && acpTitleChange(record, session, title);
    if (!change) return;
    this.store.mutate(state => {
      Object.assign(state.terminals.find(item => item.id === id)!, change);
    });
  }
  private restoreAcpTitle(record: TerminalRecord) {
    const session = this.acp.get(record.id);
    if (!session || !record.sessionId || this.store.state.settings.acpAutoTitle === false) return;
    Object.assign(record, acpTitleChange(record, session, session.replayedTitle));
  }
  private async connectAcp(record: TerminalRecord, interrupted?: { promptId: string; queuePaused: boolean }, strictOptions = false) {
    if (this.closed) throw new Error('应用正在退出');
    this.assertSessionOwner(record.id, record.sessionId, sessionScope(record));
    const previous = this.acp.get(record.id);
    if (previous?.state.connected) return { sessionId: previous.sessionId!, state: previous.state };
    if (previous) await previous.close();
    const ssh = record.target?.kind === 'ssh'
      ? await sshAcpLaunch(findServer(this.store, record.target.serverId), record) : undefined;
    const local = !ssh && !record.remoteEndpoint;
    const env = local ? await this.tools.inspect() : undefined;
    const dbDir = join(this.store.root, 'terminal-state', record.id);
    mkdirSync(dbDir, { recursive: true });
    if (this.closed) throw new Error('应用正在退出');
    const environment = local ? workRuntimes[record.engine].acpEnvironment(record, this.tools.env(), dbDir) : this.tools.env();
    const log: AcpLog = (event, fields, level = 'error') => {
      const details = { terminalId: record.id, engine: record.engine, remote: !local, ...fields };
      this.logs?.write(level, 'acp.' + event, details);
      if (level === 'error') console.error('[ACP]', event, details);
    };
    log('connect', { resume: !!record.sessionId, reconnect: !!previous }, 'info');
    let remote: RemoteWorkAcp | undefined;
    if (record.remoteEndpoint) {
      const apiKey = await this.remoteApiKey(record);
      remote = new RemoteWorkAcp(record.remoteEndpoint, apiKey, record.workspace, this.runtimeExecutable,
        record.acpModel?.trim() || record.remoteDefaultModel || DEFAULT_REMOTE_ACP_MODEL,
        () => this.store.state.terminals.find(t => t.id === record.id)?.remotePermission ?? record.remotePermission ?? DEFAULT_REMOTE_PERMISSION,
        log, record.acpReasoningEffort);
    }
    let previousTurn = 'idle';
    let connected = false;
    const mcpServers = local ? await this.taskMcp.mount(record.id) : [];
    const session = new WorkAcp(record, env, environment, optionsOnly => {
      if (this.acp.get(record.id) !== session) return;
      if (optionsOnly) {
        const { options, permission } = session.state;
        this.emit('work-update', record.id, { options, permission });
        return;
      }
      if (ssh) {
        if (session.state.connected) this.sshActivity(record.id);
        else this.unwatchSsh(record.id);
      }
      if (connected && !session.state.connected) this.tasks.disconnected(record.id);
      this.tasks.activity(record.id);
      if (previousTurn !== session.turnStatus || connected !== session.state.connected) {
        previousTurn = session.turnStatus;
        connected = session.state.connected;
        this.emit('changed');
      }
      this.emit('work-update', record.id);
      this.finishPendingSwitch(record.id);
    }, remote, remote ? new RemoteAcpHistory(join(dbDir,'history.sqlite')) : undefined, log, mcpServers, {
      started: inputId => {
        this.tasks.started(record.id, inputId);
        this.updateAcpTitle(record.id, session);
      },
      sessionTitle: title => this.updateAcpTitle(record.id, session, title),
      finished: (inputId, result, reply) => {
        if (ssh && this.acp.get(record.id) === session) this.sshActivity(record.id);
        return this.tasks.finished(record.id, inputId, result, reply);
      },
      discarded: inputId => this.tasks.discarded(record.id, inputId),
    }, local ? this.taskMcp.stdio(record.id) : undefined, (model, usage) => {
      void this.usageReporter?.add(model, usage);
    }, ssh);
    this.acp.set(record.id, session);
    try {
      const sessionId = await session.open();
      if (!UUID.test(sessionId) || this.closed) throw new Error('无法获取有效的会话 ID');
      this.assertSessionOwner(record.id, sessionId, sessionScope(record));
      if (!remote) for (const kind of ['model', 'effort'] as const) {
        const codex = record.engine === 'codex';
        const desired = kind === 'model' ? record.acpModel : record.acpReasoningEffort;
        if (!desired || desired === 'default') continue;
        const option = session.state.options?.find(o => o.kind === kind);
        if (option?.value === desired) continue;
        const label = kind === 'model' ? '模型' : '思考等级';
        if (!option && codex) continue;
        try {
          const configId = option?.id ?? (kind === 'model' ? 'model' : 'reasoning_effort');
          if (!await session.tryConfigure(configId, desired)) throw new Error('适配器未确认此值');
        } catch (error) {
          const detail = '无法恢复' + label + ' ' + desired + '：' + acpRequestError(error);
          if (strictOptions) throw new Error(detail);
          session.state.error = [session.state.error, detail].filter(Boolean).join('\n');
          if (kind === 'model') break;
        }
      }
      if (record.engine === 'antigravity' && this.store.state.terminals.some(t => t.id === record.id))
        this.saveSession(record.id, sessionId);
      if (record.sessionId) this.updateAcpTitle(record.id, session, session.replayedTitle);
      log('connected', { sessionId }, 'info');
      if (previous) session.restoreQueue(previous, interrupted);
      if (ssh && session.state.connected) {
        connected = true;
        this.watchSsh(record);
      }
      this.tasks.connected(record.id);
      return { sessionId, state: session.state };
    } catch (error) {
      log('connect_failed', acpErrorFields(error));
      await this.closeAcp(record.id);
      if (previous?.state.queued.length) this.acp.set(record.id, previous);
      const details = (error as { data?: { details?: unknown } })?.data?.details;
      if (typeof details === 'string') throw new Error(workEngines[record.engine].name + ' ACP：' + details.slice(0, 1600));
      throw error;
    }
  }
  private async closeAcp(id: string, preserveQueue = false) {
    const session = this.acp.get(id);
    if (!session) return;
    this.unwatchSsh(id);
    try {
      await session.close();
    } finally {
      if (this.acp.get(id) === session) {
        if (!preserveQueue || !session.state.queued.length) this.acp.delete(id);
        this.tasks.disconnected(id);
        this.emit('work-update', id);
        this.emit('changed');
      }
    }
  }
  private async stopForWorktreeDeletion(id: string) {
    const live = this.live.get(id);
    this.stop(id);
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all([this.closeAcp(id), live?.exited]),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error(translate('app.worktree.busy'))), 15000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }
  private async removeSessionStorage(record: TerminalRecord) {
    this.pendingModes.delete(record.id);
    this.processErrors.delete(record.id);
    await this.closeAcp(record.id);
    const live = this.live.get(record.id);
    if (live) {
      this.stop(record.id);
      await live.exited;
      this.live.delete(record.id);
    }
    await this.removeSessionIndex(record.id);
  }
  private async removeSessionIndex(recordId: string) {
    const base = resolve(this.store.root, 'terminal-state');
    const dir = resolve(base, recordId);
    if (dirname(dir) !== base) throw new Error('会话存储路径无效');
    if (!existsSync(dir)) return;
    const expected = join(realpathSync(this.store.root), 'terminal-state', recordId);
    if (realpathSync(dir) !== expected || this.store.state.terminalProjects.some(project => {
      const path = relative(dir, project.workspace);
      return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
    })) throw new Error('会话存储目录与工作目录重叠或已被重定向，无法删除');
    // This directory can still contain Codex indexes from older YiSpace versions.
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && (/\.sqlite(?:-wal|-shm|-journal)?$/i.test(entry.name) ||
        entry.name === 'agy-terminal.log' || entry.name === 'remote-key.bin' || entry.name === 'remote-key-alt.bin' || entry.name === 'history.sqlite-journal' || /^claude-(?:hooks|signal-[\da-f-]{36})\.json$/i.test(entry.name)))
        await rm(join(dir, entry.name), { force: true });
    }
    if (!(await readdir(dir)).length) await rmdir(dir);
  }
  private async saveRecord(raw: unknown, openProjectId?: string,
    remote?: {endpoint:string; apiKey?:string; useYiKey?:boolean; modelId:string},
    preferences?: Pick<TerminalRecord, 'acpModel' | 'acpModelExplicit' | 'acpReasoningEffort' | 'acpReasoningEffortExplicit' | 'acpPermission' | 'remotePermission'>,
    options: { delegated?: { branch?: string }; preferredName?: string; target?: TerminalRecord['target'] } = {}) {
    const p = z
      .object({
        id: ID.optional(),
        name: z.string().trim().min(1).max(80),
        mode: z.enum(['terminal','acp']).optional(),
        engine: z.enum(engineIds),
        workspace: z.string().max(4000),
        extraArgs: z
          .string()
          .trim()
          .max(8000)
          .refine((value) => !value.includes('\0'))
          .optional(),
        sessionId: z.string().trim().regex(UUID, '会话 ID 格式无效，请填写会话的 UUID').optional(),
        resumePicker: z.boolean().optional(),
        yolo: z.boolean().optional(),
        noDaemon: z.boolean().optional(),
      })
      .strict()
      .parse(raw);
    const workspace = directory(p.workspace);
    const old = p.id ? this.record(p.id) : undefined;
    if (old?.target) throw new Error('此会话只支持重命名，请新建会话更换目标');
    if (old && p.engine !== old.engine) throw new Error('已有会话不能更换工具，请新建会话');
    if (p.engine !== 'codex' && p.resumePicker)
      throw new Error('请在「旧会话恢复」中填写 ' + workEngines[p.engine].name + ' 会话 ID');
    if (p.engine !== 'codex' && old && p.sessionId && p.sessionId.toLowerCase() !== old.sessionId?.toLowerCase())
      throw new Error('请通过「旧会话恢复」打开其他 ' + workEngines[p.engine].name + ' 会话');
    const projectId = openProjectId ?? old?.projectId ?? this.store.state.terminalProjects.find(
      project => relative(project.workspace, workspace) === '',
    )?.id;
    if (projectId && this.deletingProjects.has(projectId)) throw new Error('项目正在删除');
    const extraArgs = p.extraArgs ?? old?.extraArgs ?? '';
    parseTerminalArguments(extraArgs);
    if (old && old.workspace !== workspace) throw new Error('已有终端的工作区不能修改，请新增终端');
    if (
      old &&
      (this.live.get(old.id)?.status === 'running' || this.acp.has(old.id)) &&
      p.sessionId !== undefined &&
      p.sessionId.toLowerCase() !== old.sessionId?.toLowerCase()
    )
      throw new Error('请先停止终端再更换会话编号');
    if (old && p.mode && (old.mode ?? 'terminal') !== p.mode) throw new Error('请通过模式切换操作修改');
    const key = old?.id ?? id();
    const mode: WorkMode = old?.mode ?? p.mode ?? 'terminal';
    const sessionSettings = {
      ...(options.target && { target: options.target }),
      ...(!old && !p.sessionId && mode === 'acp' && !remote && {
        acpModel: this.store.state.settings.desktopAcpDefaults?.[p.engine]?.model ?? 'default',
        acpModelExplicit: false,
        acpReasoningEffort: this.store.state.settings.desktopAcpDefaults?.[p.engine]?.reasoningEffort ?? 'default',
        acpReasoningEffortExplicit: false,
      }),
      ...(remote && { remoteEndpoint: remote.endpoint, remoteDefaultModel: remote.modelId, acpModel: remote.modelId,
        remoteUseYiKey: remote.useYiKey || undefined, remotePermission: DEFAULT_REMOTE_PERMISSION }),
      ...preferences,
    };
    let sessionId = (p.sessionId ?? old?.sessionId)?.toLowerCase();
    this.assertSessionOwner(key, sessionId);
    try {
      if (remote) {
        if (p.engine !== 'antigravity' || mode !== 'acp' || old) throw new Error('远程桌面端仅支持新建 Antigravity ACP 会话');
        if (!remote.useYiKey) {
          if (!remote.apiKey) throw new Error('请填写 API Key 或选择使用意心 Ai 密钥');
          if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据存储不可用');
          const dir = join(this.store.root, 'terminal-state', key);
          mkdirSync(dir, { recursive:true });
          await writeFile(join(dir, 'remote-key.bin'), safeStorage.encryptString(JSON.stringify({ endpoint: remote.endpoint, apiKey: remote.apiKey })), {flag:'wx',mode:0o600});
        }
      }
      // A fresh project tab opens its adapter from the workspace after the tab is visible.
      if (mode === 'acp' && !old && (!openProjectId || sessionId || (remote && !options.delegated?.branch))) {
        if (sessionId) this.openingSessions.set(sessionId, key);
        if (!remote && !options.target) await this.requireAcp(p.engine);
        const pending = { ...p, ...sessionSettings, sessionId, id: key, mode, workspace, createdAt: Date.now(), updatedAt: Date.now() };
        const opened = await this.connectAcp(pending);
        if (remote) {
          sessionSettings.acpModel = opened.state.options?.find(option => option.kind === 'model')?.value || sessionSettings.acpModel;
          sessionSettings.acpReasoningEffort = opened.state.options?.find(option => option.kind === 'effort')?.value || undefined;
        }
        if (p.engine === 'antigravity') sessionId = opened.sessionId;
      }
      const updated = this.store.mutate((s) => {
        const project = projectId ? s.terminalProjects.find(p => p.id === projectId) : terminalProjectFor(s, workspace);
        if (!project || this.deletingProjects.has(project.id)) throw new Error('项目已删除或正在删除');
        const siblings = s.terminals.filter(t => t.projectId === project.id);
        let name = p.name;
        if (options.delegated?.branch) {
          name = options.delegated.branch;
        } else if (openProjectId) {
          const preferred = options.preferredName?.trim().slice(0, 80);
          if (preferred) {
            if (!siblings.some(t => t.name === preferred)) {
              name = preferred;
            } else {
              let number = 2;
              const prefix = preferred.slice(0, 74) + ' ';
              while (siblings.some(t => t.name === prefix + number)) number++;
              name = prefix + number;
            }
          } else {
            let number = 1;
            const prefix = workEngines[p.engine].name + ' ';
            while (siblings.some(t => t.name === prefix + number)) number++;
            name = prefix + number;
          }
        }
        const record: TerminalRecord = {
          ...old,
          ...p,
          ...sessionSettings,
          id: key, mode, name, projectId: project.id,
          acpTitleSource: openProjectId ? 'default' : old?.name === name ? old.acpTitleSource : undefined,
          listOrder: old?.pinned ? old.listOrder : old?.listOrder ?? Math.max(-1, ...siblings.map(t => t.listOrder ?? -1)) + 1,
          workspace,
          extraArgs,
          sessionId,
          createdAt: old?.createdAt ?? Date.now(),
          updatedAt: Date.now(),
        };
        if (options.delegated) delete record.acpTitleSource;
        delete record.startupCommand;
        delete record.legacyCommandNeedsReview;
        if (!old) this.restoreAcpTitle(record);
        if (old) s.terminals[s.terminals.findIndex((t) => t.id === old.id)] = record;
        else s.terminals.push(record);
        if (openProjectId) {
          const tabs = s.settings.terminalTabs ??= { ids: [] };
          tabs.ids.push(key);
          if (!options.delegated) tabs.selected = key;
        }
        return record;
      });
      if (old && old.sessionId?.toLowerCase() !== sessionId) this.live.delete(key);
      return updated;
    } catch (error) {
      if (!old) {
        await this.closeAcp(key);
        await this.removeSessionIndex(key);
      }
      throw error;
    } finally {
      if (sessionId && this.openingSessions.get(sessionId) === key) this.openingSessions.delete(sessionId);
    }
  }
  private async dispatch(method: string, raw: unknown, onReply?: (text: string) => void): Promise<unknown> {
    if (method === 'terminal.stop' || method === 'terminal.restart') {
      const id = this.record(raw).id;
      this.pendingModes.delete(id);
      this.processErrors.delete(id);
    }
    switch (method) {
      case 'terminal.acp.open': {
        const record = this.activeRecord(raw);
        if (record.mode !== 'acp') throw new Error('会话已切换到终端');
        if (!record.target && !record.remoteEndpoint && !this.acp.get(record.id)?.state.connected) await this.requireAcp(record.engine);
        const { state } = await this.connectAcp(record);
        this.emit('changed');
        return state;
      }
      case 'terminal.acp.state': {
        const record = this.record(raw);
        const session = this.acp.get(record.id);
        if (session?.state.connected || !record.remoteEndpoint) return session?.state;
        const path = join(this.store.root,'terminal-state',record.id,'history.sqlite');
        if (!existsSync(path)) return session?.state;
        const history = new RemoteAcpHistory(path);
        try { return history.snapshot(); } finally { history.close(); }
      }
      case 'terminal.acp.image': {
        const { id, imageId } = z.object({ id: ID, imageId: ID }).parse(raw);
        const record = this.record(id);
        const session = this.acp.get(record.id);
        if (session?.state.connected || !record.remoteEndpoint) return session?.image(imageId);
        const path = join(this.store.root,'terminal-state',record.id,'history.sqlite');
        if (!existsSync(path)) return;
        const history = new RemoteAcpHistory(path);
        try { return history.image(imageId); } finally { history.close(); }
      }
      case 'terminal.acp.send': {
        const { id, text: original, attachments, mentions, inlineMentions, capabilityIds: ids, inlineCapabilities: rawInlineCapabilities } = z.object({
          capabilityIds,
          inlineCapabilities,
          id: ID, text: z.string().max(128000), attachments: z.array(ID).max(10).default([]),
          mentions: z.array(ID).max(30).default([]),
          inlineMentions: z.array(z.object({ id: ID, start: z.number().int().nonnegative(), label: z.string().startsWith('@').max(160) })).max(120).optional(),
        }).parse(raw);
        const text = inlineMentions?.length || rawInlineCapabilities?.length ? original : original.trim();
        if (!text.trim() && !attachments.length) throw new Error('请输入指令或添加文件');
        const files = attachments.map(key => {
          const file = this.store.state.attachments.find(f => f.id === key);
          if (!file) throw new Error('附件已不存在，请重新添加');
          return file;
        });
        const session = this.acp.get(id);
        if (!session?.state.connected) throw new Error('ACP 尚未就绪');
        if (session.sessionId) this.saveSession(id, session.sessionId);
        const agents = mentions.length || inlineMentions?.length ? this.tasks.agents(id) : [];
        const chats = inlineMentions?.length ? chatDelegationTargets(this.store.state) : [];
        const selectedChats: string[] = [];
        const reference = (key: string) => {
          const chat = chats.find(item => item.key === key);
          if (chat) {
            if (!this.store.state.provider.hasKey) throw new Error('委派给聊天前，请在设置 → 模型供应商配置 API Key');
            selectedChats.push(key);
            return { id: key, name: chat.name, kind: chat.kind };
          }
          const agent = agents.find(agent => agent.id === key);
          if (!agent) throw new Error('委派目标已不可用，请重新选择桌面端、联系人或会话');
          return { id: agent.id, name: agent.name, engine: agent.engine, ...(agent.remote && { remote: true }) };
        };
        const references = inlineMentions?.length ? inlineMentions.map(({ id, start, label }, index) => {
          const end = start + label.length;
          const next = inlineMentions[index + 1]?.start ?? text.length;
          if (end > next || !text.startsWith(label, start)) throw new Error('委派目标与正文位置不符，请重新选择目标');
          return { ...reference(id), label, start, textAfter: text.slice(end, next) };
        }) : [...new Set(mentions)].map(reference);
        const prompt = references.length ? text + '\n\n<yispace_agent_references>\n' + JSON.stringify(references) +
          '\n按用户正文中 @ 的位置和上下文区分每个执行者的工作，本轮调用 yispace 的 delegate_task 时原样使用对应 id 作为 targetId。' + delegationInstructions +
          (selectedChats.length ? 'contact 为联系人私聊，direct 为指定私聊，group 为指定群聊。无需 list_agents 查找聊天目标。prompt 将发到对应聊天中，仅包含委派所需的内容，不要转发无关上下文。' : '') +
          '\n</yispace_agent_references>' : text;
        const inputId = randomUUID();
        const { capabilityNames: names, inlineCapabilities: validatedCapabilities } =
          (await this.capabilities?.authorizeInline({ terminalId: id }, text, ids, rawInlineCapabilities)) ?? {};
        const prepare = ids?.length && this.capabilities ? () => this.capabilities!.resolve({terminalId:id},ids,this.record(id).name,this.record(id).acpModel ?? '') : undefined;
        this.tasks.selectChats(id, inputId, selectedChats);
        try {
          const sync = !onReply ? this.localAcpTurn?.(id, inputId) : undefined;
          await session.send(prompt, files, onReply ?? (sync && (reply => sync('reply', reply))), inputId, prepare, names, validatedCapabilities);
          sync?.('input', `我\n${text}${files.length ? '\n[包含附件，请在 YiSpace 查看]' : ''}`);
        } catch (error) {
          this.tasks.selectChats(id, inputId, []);
          throw error;
        }
        this.moveSession(id, 'activity');
        return true;
      }
      case 'terminal.acp.submitTask': {
        const { id, text, inputId } = z.object({ id: ID, text: z.string(), inputId: ID }).parse(raw);
        if (this.closed || !this.tasks.canSubmit(id, inputId)) return false;
        const session = this.acp.get(id);
        if (!session?.state.connected) throw new Error('ACP 尚未就绪');
        if (!session.hasInput(inputId)) {
          if (session.sessionId) this.saveSession(id, session.sessionId);
          await session.send(text, [], undefined, inputId);
        }
        return true;
      }
      case 'terminal.acp.removeTask': {
        const { id, inputId } = z.object({ id: ID, inputId: ID }).parse(raw);
        await this.acp.get(id)?.removeInput(inputId);
        return true;
      }
      case 'terminal.acp.reorderTask': {
        const { id, inputId, beforeId } = z.object({ id: ID, inputId: ID, beforeId: ID.optional() }).parse(raw);
        this.acp.get(id)?.moveInput(inputId, beforeId);
        return true;
      }
      case 'terminal.acp.permission': {
        const { id, permission } = z.object({ id: ID, permission: z.string().min(1) }).parse(raw);
        const record = this.record(id);
        const session = this.acp.get(id);
        if (session?.state.working || session?.state.queued.length) throw new Error('请在当前执行结束后切换权限');
        if (record.remoteEndpoint) {
          const remotePermission = z.enum(remotePermissions).parse(permission);
          this.store.mutate(s => { s.terminals.find(t => t.id === id)!.remotePermission = remotePermission; });
          return true;
        }
        const current = session?.state.permission;
        if (!session?.state.connected || !current?.choices.some(choice => choice.value === permission))
          throw new Error('请选择当前 ACP 会话提供的审批模式');
        if (record.engine === 'antigravity' && (current.value === agyFullAccess) !== (permission === agyFullAccess)) {
          const resumed = { ...record, sessionId: session.sessionId };
          await this.closeAcp(id);
          try {
            const { state } = await this.connectAcp({ ...resumed, acpPermission: permission });
            if (state.permission?.value !== permission) throw new Error('Antigravity CLI 未接受所选审批模式');
          } catch (error) {
            await this.closeAcp(id);
            await this.connectAcp(resumed);
            throw error;
          }
        } else if (current.value !== permission) {
          await session.setPermission(permission);
        }
        this.store.mutate(s => { s.terminals.find(t => t.id === id)!.acpPermission = permission; });
        return true;
      }
      case 'terminal.acp.approve': {
        const { id, requestId, optionId } = z.object({ id: ID, requestId: ID, optionId: z.string() }).parse(raw);
        const session = this.acp.get(id);
        if (!session?.state.connected) throw new Error('ACP 会话已断开');
        session.approvals.respond(requestId, optionId);
        return true;
      }
      case 'terminal.acp.answer': {
        const { id, requestId, answers } = z.object({
          id: ID, requestId: ID, answers: z.record(z.string(), z.string()).optional(),
        }).parse(raw);
        const session = this.acp.get(id);
        if (!session?.state.connected) throw new Error('ACP 会话已断开');
        session.questions.respond(requestId, answers);
        return true;
      }
      case 'terminal.acp.configure': {
        const p = z.object({id: ID, configId: ID, value: z.string().trim().min(1).max(1024), optionsOnly: z.boolean().optional()}).parse(raw);
        const session = this.acp.get(p.id);
        if (!session?.state.connected || session.state.working || session.state.queued.length)
          throw new Error('请在当前执行结束后切换配置');
        const option = session.state.options?.find(o => o.id === p.configId);
        const kinds = { model: 'model', reasoning_effort: 'effort' } as const;
        const kind = option?.kind ?? (Object.hasOwn(kinds, p.configId) ? kinds[p.configId as keyof typeof kinds] : undefined);
        if (!kind) throw new Error('适配器未提供此选项');
        const record = this.record(p.id);
        const codex = record.engine === 'codex';
        const offered = option?.choices.some(choice => choice.value === p.value);
        const launchEffort = codex && p.value !== 'default';
        if (kind === 'effort' && !offered && !launchEffort && p.value !== 'default')
          throw new Error('当前模型不支持此思考等级');
        const setting: Pick<TerminalRecord, 'acpModel' | 'acpModelExplicit' | 'acpReasoningEffort' | 'acpReasoningEffortExplicit'> = kind === 'model'
          ? { acpModel: p.value, acpModelExplicit: true,
            ...(record.engine === 'claudeCode' && { acpReasoningEffort: undefined, acpReasoningEffortExplicit: false }) }
          : { acpReasoningEffort: p.value, acpReasoningEffortExplicit: true };
        const label = kind === 'model' ? '模型' : '思考等级';
        const canRelaunch = kind === 'model' ? record.engine !== 'antigravity' : codex && (launchEffort || p.value === 'default');
        let applied = false;
        let rejected: unknown;
        if (!(kind === 'effort' && p.value === 'default' && !offered)) {
          try {
            applied = await session.tryConfigure(p.configId, p.value);
          } catch (error) {
            if (!canRelaunch || !(error instanceof RequestError) || ![-32601, -32602].includes(error.code))
              throw new Error('切换' + label + ' ' + p.value + '失败：' + acpRequestError(error));
            rejected = error;
          }
        }
        if (!applied && !canRelaunch) throw new Error('适配器未确认所选' + label + ' ' + p.value);
        if (record.engine === 'antigravity') {
          const model = session.state.options?.find(option => option.kind === 'model');
          const effort = session.state.options?.find(option => option.kind === 'effort');
          if (model?.value) setting.acpModel = model.value;
          setting.acpReasoningEffort = effort?.value || undefined;
          setting.acpReasoningEffortExplicit = kind === 'effort' || !!(effort?.value &&
            record.acpReasoningEffortExplicit && effort.value === record.acpReasoningEffort);
        }
        if (applied && kind === 'model' && codex && record.acpReasoningEffort && record.acpReasoningEffort !== 'default') {
          const effort = session.state.options?.find(o => o.kind === 'effort');
          if (effort?.value !== record.acpReasoningEffort) {
            setting.acpReasoningEffort = undefined;
            setting.acpReasoningEffortExplicit = false;
          }
        }
        if (!applied) {
          const resumed = { ...record, sessionId: record.sessionId };
          await this.closeAcp(record.id);
          try {
            await this.connectAcp({ ...resumed, ...setting }, undefined, !(kind === 'effort' && p.value === 'default'));
          } catch (error) {
            await this.closeAcp(record.id);
            await this.connectAcp(resumed).catch(() => {});
            throw new Error('切换' + label + ' ' + p.value + '失败：' + [...new Set([rejected, error].filter(Boolean).map(acpRequestError))].join('\n'));
          }
        }
        this.store.mutate(s => {
          const entry = s.terminals.find(t => t.id === record.id)!;
          if (entry.remoteEndpoint) entry.remoteDefaultModel ??= entry.acpModel || DEFAULT_REMOTE_ACP_MODEL;
          Object.assign(entry, setting);
        });
        const confirmed = this.acp.get(record.id)!.state;
        return p.optionsOnly ? { options: confirmed.options } : confirmed;
      }
      case 'terminal.session.order': {
        const p = z.object({ id: ID, position: z.enum(['first', 'last', 'pin']) }).parse(raw);
        this.moveSession(p.id, p.position);
        return true;
      }
      case 'terminal.session.rename': {
        const p = z.object({ id: ID, name: z.string().trim().min(1).max(80) }).parse(raw);
        if (this.record(p.id).remoteEndpoint) throw new Error('请使用 ACP api 会话的编辑菜单');
        this.store.mutate(s => {
          const entry = s.terminals.find(t => t.id === p.id)!;
          entry.name = p.name;
          delete entry.acpTitleSource;
        });
        return true;
      }
      case 'terminal.session.edit': {
        const p = z.object({
          id: ID, name: z.string().trim().min(1).max(80), apiKey: z.string().trim().min(1).max(4000).optional(),
          useYiKey: z.boolean().optional(),
          endpoint: z.string().trim().max(4000).transform(remoteEndpoint).optional(),
          modelId: z.string().trim().min(1).max(1024).optional(),
        }).parse(raw);
        const record = this.record(p.id);
        if (!record.remoteEndpoint) throw new Error('请选择 ACP api 会话');
        const endpoint = p.endpoint ?? record.remoteEndpoint;
        const defaultModel = record.remoteDefaultModel ?? record.acpModel ?? DEFAULT_REMOTE_ACP_MODEL;
        const modelChanged = p.modelId !== undefined && p.modelId !== defaultModel;
        const useYiKey = p.useYiKey ?? (!p.apiKey && !!record.remoteUseYiKey);
        const credentialsChanged = endpoint !== record.remoteEndpoint || !!p.apiKey || useYiKey !== !!record.remoteUseYiKey;
        if (credentialsChanged || modelChanged) {
          const session = this.acp.get(p.id);
          if (session?.state.working || session?.state.queued.length) throw new Error('请在当前任务和队列结束后更改连接配置');
        }
        let slot = record.remoteKeySlot;
        const dir = join(this.store.root, 'terminal-state', p.id);
        if (credentialsChanged && useYiKey) {
          this.yiKeyForEndpoint(endpoint);
          slot = undefined;
        } else if (credentialsChanged) {
          if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据存储不可用');
          let apiKey = p.apiKey;
          if (!apiKey) {
            if (record.remoteUseYiKey) throw new Error('请填写 API Key');
            if (new URL(endpoint).origin !== new URL(record.remoteEndpoint).origin)
              throw new Error('更换服务器时，请填写该服务器的 API Key');
            const saved = JSON.parse(safeStorage.decryptString(await readFile(join(dir, remoteKeyFile(slot)))));
            if (saved.endpoint !== record.remoteEndpoint || !saved.apiKey) throw new Error('请重新填写 API Key');
            apiKey = saved.apiKey;
          }
          // Write to the inactive slot first. The DB commit selects the endpoint and its matching key together.
          slot = slot === 'alternate' ? undefined : 'alternate';
          await writeFile(join(dir, remoteKeyFile(slot)), safeStorage.encryptString(JSON.stringify({ endpoint, apiKey })), { mode: 0o600 });
        }
        if (credentialsChanged || modelChanged) await this.closeAcp(p.id);
        this.store.mutate(s => {
          const entry = s.terminals.find(t => t.id === p.id)!;
          if (entry.name !== p.name) delete entry.acpTitleSource;
          entry.name = p.name;
          entry.remoteEndpoint = endpoint;
          entry.remoteDefaultModel = p.modelId ?? defaultModel;
          entry.remoteUseYiKey = useYiKey || undefined;
          entry.remoteKeySlot = slot;
          if (credentialsChanged) entry.remoteCredentialRevision = (entry.remoteCredentialRevision ?? 0) + 1;
          if (modelChanged) entry.acpModel = p.modelId;
        });
        if (credentialsChanged && !record.remoteUseYiKey) await rm(join(dir, remoteKeyFile(record.remoteKeySlot)), { force:true }).catch(() => {});
        return true;
      }
      case 'terminal.acp.sendQueuedNow': {
        const { id, promptId } = z.object({ id: ID, promptId: ID }).parse(raw);
        const record = this.record(id);
        const session = this.acp.get(id);
        if (!session) throw new Error('请先连接 ACP');
        const queuePaused = session.state.queuePaused;
        if (await session.sendQueuedNow(promptId) === 'reconnect') {
          // A stuck adapter can still emit old turn events. Close it before retrying on the same session.
          await session.close();
          await this.connectAcp(record, { promptId, queuePaused });
        }
        return true;
      }
      case 'terminal.acp.resumeQueue': {
        const session = this.acp.get(this.record(raw).id);
        if (!session) throw new Error('请先连接 ACP');
        session.resumeQueue();
        return true;
      }
      case 'terminal.acp.clearQueue': this.acp.get(this.record(raw).id)?.clearQueue(); return true;
      case 'terminal.acp.stopTurns': {
        const id = this.record(raw).id;
        const session = this.acp.get(id);
        if (!session?.state.connected) throw new Error('请先连接 ACP');
        this.tasks.stopWaiting(id);
        session.clearQueue();
        await session.cancel();
        return true;
      }
      case 'terminal.acp.cancel': {
        const id = this.record(raw).id;
        const session = this.acp.get(id);
        if (session?.waitingInputId && !session.state.working) this.tasks.stopWaiting(id, session.waitingInputId);
        await session?.cancel();
        return true;
      }
      case 'terminal.switch': {
        const p = z.object({ id: ID, mode: z.enum(['acp','terminal']) }).strict().parse(raw);
        let record = this.activeRecord(p.id);
        if (record.target) throw new Error('SSH 和 PowerShell 会话不能转换模式');
        if (record.remoteEndpoint) throw new Error('远程 ACP 会话仅支持远程桌面端');
        if (!workEngines[record.engine].switchModes) throw new Error('此工具的终端和桌面端需要分别新建会话');
        this.processErrors.delete(p.id);
        this.pendingModes.delete(p.id);
        if ((record.mode ?? 'terminal') === p.mode) {
          this.emit('changed');
          return record;
        }
        if (this.turnActive(p.id)) {
          this.pendingModes.set(p.id, p.mode);
          this.emit('changed');
          return record;
        }
        if (p.mode === 'acp') {
          await this.requireAcp(record.engine);
          const live = this.live.get(record.id);
          if (live) {
            const activeId = this.captureSession(record, live);
            if (live.error) throw new Error(live.error);
            if (this.turnActive(p.id)) {
              this.pendingModes.set(p.id, p.mode);
              this.emit('changed');
              return record;
            }
            if (!activeId && (live.submitted || (record.sessionId && live.session?.prefix))) {
              if (record.engine !== 'codex')
                throw new Error(workEngines[record.engine].name + ' 尚未保存当前终端的会话记录，请等待本轮结束后再切换。');
              throw new Error('尚未取得当前 Codex 会话编号。请在终端输入 /exit，看到恢复编号后再切换。');
            }
            this.stop(p.id);
            await live.exited;
            record = this.record(p.id);
          }
          if (record.acpModel === undefined || record.acpReasoningEffort === undefined) {
            const defaults = this.store.state.settings.desktopAcpDefaults?.[record.engine];
            record = {
              ...record,
              ...(record.acpModel === undefined && {
                acpModel: defaults?.model ?? 'default', acpModelExplicit: false,
              }),
              ...(record.acpReasoningEffort === undefined && {
                acpReasoningEffort: defaults?.reasoningEffort ?? 'default', acpReasoningEffortExplicit: false,
              }),
            };
          }
          try {
            await this.connectAcp(record);
          } catch (error) {
            if (live) await this.start(record, 100, 30).catch(() => {});
            throw error;
          }
        } else {
          const env = await this.tools.inspect(true);
          const tool = workEngines[record.engine];
          if (!env[tool.cliPath] || !(env.windows ? env.powershell : env.posixShell)) throw new Error('请先安装 ' + tool.name + ' CLI 并重新检测');
          await this.closeAcp(p.id);
          try { await this.start(record, 100, 30); }
          catch (error) {
            await this.connectAcp(record).catch(() => {});
            throw error;
          }
        }
        return this.store.mutate(s => {
          const entry = s.terminals.find(t => t.id === p.id)!;
          entry.mode = p.mode;
          if (p.mode === 'acp') {
            this.restoreAcpTitle(entry);
            if (entry.acpModel === undefined) {
              entry.acpModel = record.acpModel;
              entry.acpModelExplicit = false;
            }
            if (entry.acpReasoningEffort === undefined) {
              entry.acpReasoningEffort = record.acpReasoningEffort;
              entry.acpReasoningEffortExplicit = false;
            }
          }
          entry.updatedAt = Date.now();
          return entry;
        });
      }
      case 'terminal.config.list':
        return this.terminalConfig(raw).list();
      case 'terminal.config.quick': {
        const id = ID.parse(raw);
        const config = this.terminalConfig(id).quick();
        const model = this.acp.get(id)?.state.options?.find(option => option.kind === 'model');
        return { config, models: model?.choices ?? [] };
      }
      case 'terminal.config.quick.save': {
        const { id, ...fields } = z.object({
          id: ID,
          baseUrl: z.string().trim().min(1).max(4096),
          apiKey: z.string().trim().min(1).max(16384),
          modelId: z.string().trim().min(1).max(1024),
          revision: z.string().length(64),
        }).strict().parse(raw);
        this.terminalConfig(id).saveQuick(fields);
        const record = this.record(id);
        if (record.acpModel && record.acpModel !== 'default') {
          this.store.mutate(state => {
            const entry = state.terminals.find(item => item.id === id)!;
            entry.acpModel = 'default';
            entry.acpModelExplicit = false;
          });
        }
        return true;
      }
      case 'terminal.config.read': {
        const { id, name } = z.object({ id: ID, name: z.string() }).strict().parse(raw);
        return this.terminalConfig(id).read(name);
      }
      case 'terminal.config.save': {
        const p = z
          .object({
            id: ID,
            name: z.string(),
            content: z.string().max(1024 * 1024),
            revision: z.string().min(1).max(64),
            create: z.boolean().default(false),
          })
          .strict()
          .parse(raw);
        return this.terminalConfig(p.id).save(p.name, p.content, p.revision, p.create);
      }
      case 'terminal.restart': {
        const record = this.activeRecord(raw);
        if (this.starting.has(record.id)) throw new Error('终端正在启动，请稍后重试');
        if (record.mode === 'acp') {
          if (!record.target && !record.remoteEndpoint) await this.requireAcp(record.engine);
          await this.closeAcp(record.id, record.target?.kind === 'ssh');
          return (await this.connectAcp(record)).state;
        }
        const process = this.live.get(record.id);
        const cols = process?.pty.cols ?? 100;
        const rows = process?.pty.rows ?? 30;
        this.stop(record.id);
        if ((record.target || record.engine !== 'codex') && process) await process.exited;
        return this.start(this.record(record.id), cols, rows);
      }
      case 'terminal.project.create': {
        const p = z
          .object({ name: z.string().trim().min(1).max(80), workspace: z.string().max(4000).optional() })
          .parse(raw);
        const requested = p.workspace?.trim();
        const useDefault = !requested || requested === '~';
        const resolvedInput = useDefault
          ? homedir()
          : requested.startsWith('~/') || requested.startsWith('~\\')
            ? join(homedir(), requested.slice(2))
            : requested;
        const workspace = directory(resolvedInput);
        return this.store.mutate(s => terminalProjectFor(s, workspace, p.name, useDefault));
      }
      case 'terminal.project.rename': {
        const { id, name } = z.object({ id: ID, name: z.string().trim().min(1).max(80) }).strict().parse(raw);
        return this.store.mutate(s => {
          const project = s.terminalProjects.find(p => p.id === id);
          if (!project || this.deletingProjects.has(id)) throw new Error('项目已删除或正在删除');
          project.name = name;
          return project;
        });
      }
      case 'terminal.project.delete': {
        const id = ID.parse(raw);
        if (!this.store.state.terminalProjects.some(p => p.id === id)) throw new Error('项目不存在');
        if (this.deletingProjects.has(id)) throw new Error('项目正在删除');
        this.deletingProjects.add(id);
        try {
          const sessions = () => this.store.state.terminals.filter(t => t.projectId === id);
          await Promise.allSettled(sessions().map(t => this.transitions.get(t.id)));
          for (const record of sessions()) {
            this.taskMcp.revoke(record.id);
            await this.removeSessionStorage(record);
          }
          this.store.mutate(s => {
            const tabs = s.settings.terminalTabs;
            if (tabs) for (const t of s.terminals) if (t.projectId === id) closeTab(tabs, t.id);
            s.terminals = s.terminals.filter(t => t.projectId !== id);
            s.terminalProjects = s.terminalProjects.filter(p => p.id !== id);
            s.acpTasks = s.acpTasks.filter(task => task.projectId !== id);
          });
          return true;
        } finally {
          this.deletingProjects.delete(id);
        }
      }
      case 'terminal.project.reorder': {
        const { id, targetId } = z.object({ id: ID, targetId: ID }).parse(raw);
        this.store.mutate(s => moveListEntry(s.terminalProjects.slice().sort(compareListOrder), id, targetId));
        return true;
      }
      case 'terminal.tabs.close': {
        const { ids, select } = z.object({ ids: z.array(ID), select: ID.optional() }).parse(raw);
        const closed = new Set(ids);
        this.store.mutate(s => {
          const tabs = s.settings.terminalTabs;
          if (!tabs) return;
          const previous = tabs.ids.indexOf(tabs.selected ?? '');
          tabs.ids = tabs.ids.filter(id => !closed.has(id));
          if (select && tabs.ids.includes(select)) tabs.selected = select;
          else if (tabs.selected && closed.has(tabs.selected))
            tabs.selected = tabs.ids[Math.min(previous, tabs.ids.length - 1)];
        });
        return true;
      }
      case 'terminal.tab': {
        const p = z.object({ action: z.enum(['open','close','move']), id: ID, targetId: ID.optional() }).parse(raw);
        if (p.action === 'open') this.activeRecord(p.id);
        else this.record(p.id);
        this.store.mutate(s => {
          const tabs = s.settings.terminalTabs ??= { ids: [] };
          if (p.action === 'open') {
            if (!tabs.ids.includes(p.id)) tabs.ids.push(p.id);
            tabs.selected = p.id;
          } else if (p.action === 'close') {
            closeTab(tabs, p.id);
          } else {
            const items = tabs.ids.map(id => ({ id }));
            moveListEntry(items, p.id, p.targetId ?? '');
            tabs.ids = items.sort(compareListOrder).map(item => item.id);
          }
        });
        return true;
      }
      case 'terminal.session.create': {
        const p = z.object({ projectId: ID, engine: z.enum(engineIds).default('codex'), mode: z.enum(['terminal','acp']), sessionId: z.string().trim().regex(UUID, '会话 ID 格式无效，请填写会话的 UUID').optional(),
          workspace: z.string().min(1).max(4000).optional(),
          target: sessionTarget.optional(),
          remote:z.object({
            endpoint:z.string().trim().max(4000).transform(remoteEndpoint),
            apiKey:z.string().trim().min(1).max(4000).optional(),
            useYiKey:z.boolean().optional(),
            modelId:z.string().trim().min(1, '请输入模型 ID').max(1024).default(DEFAULT_REMOTE_ACP_MODEL),
          }).optional() }).strict().parse(raw);
        if (p.target && (p.remote || p.sessionId)) throw new Error('不能同时选择多个会话目标');
        if (p.target?.kind === 'powershell' && p.mode !== 'terminal') throw new Error('PowerShell 仅支持终端');
        if (p.target?.kind === 'ssh' && p.workspace) throw new Error('SSH 会话不使用本地工作树');
        const project = this.store.state.terminalProjects.find(project => project.id === p.projectId);
        if (!project) throw new Error('项目不存在');
        const targetWorkspace = p.workspace ? directory(p.workspace) : project.workspace;
        const preferredName = p.target?.kind === 'ssh' ? 'SSH · ' + findServer(this.store, p.target.serverId).name
          : p.target ? 'PowerShell' : relative(project.workspace, targetWorkspace) !== '' ? basename(targetWorkspace) : undefined;
        return this.saveRecord(
          { name: workEngines[p.engine].name, engine: p.engine, mode: p.mode, sessionId: p.sessionId, workspace: targetWorkspace },
          project.id, p.remote, undefined, { preferredName, target: p.target },
        );
      }
      case 'terminal.acp.newChat': {
        const source = this.activeRecord(raw);
        if (source.mode !== 'acp' || !source.projectId) throw new Error('请选择项目中的 ACP 会话');
        const project = this.store.state.terminalProjects.find(item => item.id === source.projectId);
        const preferredName = project && relative(project.workspace, source.workspace) !== '' ? basename(source.workspace) : undefined;
        const view = this.acp.get(source.id)?.state;
        const model = source.acpModelExplicit === false ? undefined : source.acpModel;
        const reasoningEffort = source.acpReasoningEffortExplicit === false ? undefined : source.acpReasoningEffort;
        const remote = source.remoteEndpoint ? {
          endpoint: source.remoteEndpoint,
          modelId: source.remoteDefaultModel ?? model ?? DEFAULT_REMOTE_ACP_MODEL,
          useYiKey: source.remoteUseYiKey,
          apiKey: source.remoteUseYiKey ? undefined : await this.remoteApiKey(source),
        } : undefined;
        return this.saveRecord({
          name: workEngines[source.engine].name, engine: source.engine, workspace: source.workspace, mode: 'acp',
        }, source.projectId, remote, {
          ...(model !== undefined || remote ? { acpModel: model ?? remote?.modelId, acpModelExplicit: true } : {}),
          ...(reasoningEffort !== undefined && { acpReasoningEffort: reasoningEffort, acpReasoningEffortExplicit: true }),
          acpPermission: view?.permission?.value ?? source.acpPermission,
          remotePermission: remote ? source.remotePermission ?? DEFAULT_REMOTE_PERMISSION : undefined,
        }, { preferredName: source.target ? source.name : preferredName, target: source.target });
      }
      case 'terminal.acp.exportMarkdown': {
        const { id, markdown } = z.object({ id: ID, markdown: z.string().min(1) }).parse(raw);
        const record = this.record(id);
        if (record.mode !== 'acp') throw new Error('请选择 ACP 会话');
        const base = record.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'ACP';
        const { canceled, filePath } = await dialog.showSaveDialog({
          title: '导出 Markdown', defaultPath: base + ' - 对话.md',
          filters: [{ name: 'Markdown', extensions: ['md'] }],
        });
        if (canceled || !filePath) return false;
        await writeFile(filePath, markdown, 'utf8');
        return true;
      }
      case 'terminal.reorder': {
        const { id, targetId } = z.object({ id: ID, targetId: ID }).strict().parse(raw);
        const { projectId, pinned } = this.activeRecord(id);
        this.store.mutate(state => moveListEntry(state.terminals.filter(t => !t.archivedAt && t.projectId === projectId && !!t.pinned === !!pinned).sort(compareListOrder), id, targetId));
        return true;
      }
      case 'terminal.save': return this.saveRecord(raw);
      case 'terminal.open': {
        const p = z
          .object({
            id: ID,
            cols: z.number().int().min(20).max(500).default(100),
            rows: z.number().int().min(5).max(200).default(30),
          })
          .strict()
          .parse(raw);
        const record = this.activeRecord(p.id);
        if (record.mode === 'acp') throw new Error('会话已切换到桌面端');
        return this.start(record, p.cols, p.rows);
      }
      case 'terminal.buffer':
        return this.buffer(this.record(raw).id);
      case 'terminal.write': {
        const p = z
          .object({ id: ID, data: z.string().max(100000) })
          .strict()
          .parse(raw);
        this.record(p.id);
        const live = this.live.get(p.id);
        if (live?.status !== 'running') throw new Error('终端尚未启动或已停止');
        if (this.transitions.has(p.id)) throw new Error('会话正在切换');
        if (/[\r\n]/.test(p.data)) live.submitted = true;
        live.pty.write(p.data);
        if (p.data) this.sshActivity(p.id);
        return true;
      }
      case 'terminal.resize': {
        const p = z
          .object({ id: ID, cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) })
          .strict()
          .parse(raw);
        const live = this.live.get(this.record(p.id).id);
        if (live?.status === 'running') live.pty.resize(p.cols, p.rows);
        return true;
      }
      case 'terminal.stop':
        this.tasks.interruptQueued(this.record(raw).id);
        await this.closeAcp(this.record(raw).id);
        this.stop(this.record(raw).id);
        return true;
      case 'terminal.archive': {
        const ids = new Set<string>(Array.isArray(raw) ? raw : [ID.parse(raw)]);
        const targets = [...ids].map(id => this.activeRecord(id));
        if (targets.some(record => this.starting.has(record.id))) throw new Error('会话正在启动，请稍后重试');
        for (const { id } of targets) {
          this.pendingModes.delete(id);
          this.processErrors.delete(id);
          this.tasks.interruptQueued(id);
          this.taskMcp.revoke(id);
          await this.closeAcp(id);
          this.stop(id);
        }
        return this.store.mutate(state => {
          const archivedAt = Date.now();
          const entries = state.terminals.filter(entry => ids.has(entry.id));
          for (const entry of entries) {
            entry.archivedAt = archivedAt;
            entry.pinned = false;
            if (state.settings.terminalTabs) closeTab(state.settings.terminalTabs, entry.id);
          }
          return Array.isArray(raw) ? true : entries[0];
        });
      }
      case 'terminal.restore': {
        const parsed = z
          .union([
            ID.transform((id) => ({ ids: [id], open: true })),
            z.object({ id: ID, open: z.boolean().default(true) }).strict().transform((p) => ({ ids: [p.id], open: p.open })),
            z.object({ ids: z.array(ID).min(1).max(500), open: z.boolean().default(false) }).strict(),
          ])
          .parse(raw);
        const targets = [...new Set(parsed.ids)].map((id) => this.record(id));
        if (targets.some(record => !record.archivedAt)) throw new Error('仅支持恢复已归档的会话，请刷新后重试');
        const restored = this.store.mutate((s) => {
          const result: TerminalRecord[] = [];
          for (const target of targets) {
            const entry = s.terminals.find((t) => t.id === target.id);
            if (!entry) continue;
            if (!entry.projectId || !s.terminalProjects.some((p) => p.id === entry.projectId))
              entry.projectId = terminalProjectFor(s, entry.workspace).id;
            if (entry.archivedAt) {
              delete entry.archivedAt;
              entry.pinned = false;
              const peers = s.terminals.filter((t) => t.id !== entry.id && !t.archivedAt && t.projectId === entry.projectId && !t.pinned);
              const minOrder = peers.reduce((min, t) => Math.min(min, t.listOrder ?? 0), 0);
              entry.listOrder = minOrder - 1;
              entry.updatedAt = Date.now();
            }
            result.push(entry);
          }
          if (parsed.open && result.length > 0) {
            const tabs = s.settings.terminalTabs ??= { ids: [] };
            for (const entry of result) {
              if (!tabs.ids.includes(entry.id)) tabs.ids.push(entry.id);
            }
            tabs.selected = result[0].id;
          }
          return result;
        });
        this.emit('changed');
        return restored.length === 1 ? restored[0] : restored;
      }
      case 'terminal.deleteArchived':
      case 'terminal.delete': {
        const ids = new Set<string>(method === 'terminal.deleteArchived' ? raw as string[] : [ID.parse(raw)]);
        const targets = [...ids].map(id => this.record(id));
        if (method === 'terminal.deleteArchived' && targets.some(record => !record.archivedAt))
          throw new Error('仅支持删除已归档的会话，请刷新后重试');
        for (const record of targets) {
          this.tasks.interruptQueued(record.id);
          this.taskMcp.revoke(record.id);
          await this.removeSessionStorage(record);
        }
        this.store.mutate(state => {
          const worktree = targets.find(record => record.id === this.deletingWorktree);
          if (worktree) state.repositories = state.repositories.filter(repo => !isWorktreeCache(repo, worktree.id, worktree.workspace));
          state.terminals = state.terminals.filter(entry => !ids.has(entry.id));
          if (state.settings.terminalTabs) for (const id of ids) closeTab(state.settings.terminalTabs, id);
        });
        return method === 'terminal.deleteArchived' ? { deleted: ids.size } : true;
      }
      case 'terminal.paths': {
        const paths = z
          .array(
            z
              .string()
              .min(1)
              .max(4000)
              .refine((p) => !/[\x00-\x1f\x7f]/.test(p)),
          )
          .min(1)
          .max(50)
          .parse(raw);
        if (paths.some((p) => !isAbsolute(p) || !existsSync(p)))
          throw new Error('拖入的文件或文件夹已不存在');
        const quote = process.platform === 'win32' ? psQuote : (path: string) => "'" + path.replaceAll("'", "'\\''") + "'";
        return paths.map(quote).join(' ') + ' ';
      }
      case 'terminal.search': {
        const { id, query } = z.object({ id: ID, query: z.string().trim().min(1).max(255) }).parse(raw);
        const root = directory(this.record(id).workspace);
        const needle = query.toLowerCase();
        const pending = [root];
        const entries: TreeEntry[] = [];
        let visited = 0;
        while (pending.length && visited++ < 5000) {
          const path = pending.shift()!;
          const children = await readdir(path, {withFileTypes:true}).catch(error => {
            if (path === root) throw error;
            return [];
          });
          for (const item of children) {
            const directory = item.isDirectory(), full = join(path, item.name);
            if (directory && ['.git', 'node_modules'].includes(item.name)) continue;
            if (directory && !item.isSymbolicLink()) pending.push(full);
            if (!item.name.toLowerCase().includes(needle)) continue;
            entries.push({ path: full, name: item.name, directory, link: item.isSymbolicLink() });
            if (entries.length >= 200) return { entries, truncated:true };
          }
        }
        return { entries, truncated: !!pending.length };
      }
      case 'terminal.file.create': {
        const { id, parent, name } = z.object({
          id: ID, parent: z.string().min(1).max(4000).optional(), name: z.string().min(1).max(255),
        }).strict().parse(raw);
        const root = this.record(id).workspace;
        return createWorkspaceFile(root, parent ?? root, name);
      }
      case 'terminal.file.delete': {
        const { id, path, confirmed } = z.object({
          id: ID, path: z.string().min(1).max(4000), confirmed: z.boolean().default(false),
        }).strict().parse(raw);
        if (!confirmed) throw new Error('请先确认删除文件');
        return deleteWorkspaceFile(this.record(id).workspace, path);
      }
      case 'terminal.file.preview':
      case 'terminal.file.save': {
        const { id, path } = z.object({ id: ID, path: z.string().min(1).max(4000) }).parse(raw);
        const root = this.record(id).workspace;
        if (method === 'terminal.file.preview') return previewWorkspaceFile(directory(root), path);
        const { content, revision } = z.object({
          content: z.string().max(1024 * 1024),
          revision: z.string().regex(/^[a-f0-9]{64}$/),
        }).parse(raw);
        return saveWorkspaceFile(root, path, content, revision);
      }
      case 'terminal.tree': {
        const p = z
          .object({ id: ID, path: z.string().max(4000).optional() })
          .strict()
          .parse(raw);
        const root = directory(this.record(p.id).workspace);
        const path = directory(p.path ?? root);
        const rel = relative(root, path);
        if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('文件树只能浏览此终端的工作区');
        const entries = readdirSync(path, { withFileTypes: true }).sort(
          (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
        );
        return {
          entries: entries.slice(0, 2000).map(
            (e) =>
              ({
                name: e.name,
                path: join(path, e.name),
                directory: e.isDirectory(),
                link: e.isSymbolicLink(),
              }) satisfies TreeEntry,
          ),
          truncated: entries.length > 2000,
        };
      }
      case 'terminal.reveal': {
        const p = z
          .object({ id: ID, path: z.string().min(1).max(4000).optional() })
          .strict()
          .parse(raw);
        const root = directory(this.record(p.id).workspace);
        const path = resolve(p.path ?? root);
        const within = (candidate: string) => {
          const rel = relative(root, candidate);
          return (
            rel !== '..' &&
            !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) &&
            !isAbsolute(rel)
          );
        };
        if (!within(path)) throw new Error('只能定位此终端工作区内的文件');
        if (!existsSync(path)) throw new Error('文件或文件夹已不存在，请刷新文件树');
        // Reveal a symlink itself, but reject paths reached through an external parent junction.
        if (path !== root && !within(realpathSync(dirname(path))))
          throw new Error('文件路径已指向工作区外部');
        const { shell } = await import('electron');
        if (path === root) {
          const error = await shell.openPath(root);
          if (error) throw new Error(error);
        } else shell.showItemInFolder(path);
        return true;
      }
    }
    throw new Error('未知终端操作');
  }
}
