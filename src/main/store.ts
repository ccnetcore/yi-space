import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { basename, join, normalize } from 'node:path';
import { EventEmitter } from 'node:events';
import { syncScheduleHistory } from './schedules';
import { syncChatDelegations } from './chat-delegations';
import { migrateTerminalCommand } from '../shared/terminal-command';
import { cleanSshServers } from './ssh';
import { randomUUID } from 'node:crypto';
import { builtinPlugins } from '../shared/plugins';
import type { AppState, Conversation, Message, Task, Trace } from '../shared/types';
import { liveStatuses } from '../shared/types';
import { canDeleteTask, taskTree } from '../shared/task-state';
import { reconcileTaskStates } from './task-state';
import { databasePath } from './data-paths';
import { defaultUserProfile } from '../shared/profile';
import { BUILTIN_DEFAULT_MODEL, BUILTIN_PROVIDER_BASE, BUILTIN_PROVIDER_NAME } from '../shared/provider';
import { repairModelReadiness } from './model-readiness';
import { DEFAULT_REASONING_EFFORT, reasoningEfforts } from '../shared/reasoning';
import { normalizeUpdateSource } from '../shared/update-source';
import { DEFAULT_NOTIFICATION_SETTINGS, normalizeNotificationSettings } from '../shared/learning';
import { DEFAULT_LOCALE, normalizeLocale } from '../shared/i18n';
export const id = () => randomUUID();
const tables = [
  'agents',
  'conversations',
  'attachments',
  'messages',
  'deliveries',
  'tasks',
  'runs',
  'traces',
  'interactions',
  'memories',
  'mappings',
  'queues',
  'handoffs',
  'terminalProjects',
  'terminals',
  'acpTasks',
  'repositories',
  'schedules',
  'plugins',
] as const;
const memoryTables = tables.filter(
  (name): name is Exclude<(typeof tables)[number], 'traces'> => name !== 'traces',
);
export interface TraceTxn {
  listByRun(runId: string): Trace[];
  findByItem(runId: string, itemId: string): Trace | undefined;
  upsert(trace: Trace): void;
  insertMany(rows: readonly Trace[]): void;
  trimRun(runId: string, limit: number): void;
  deleteByIds(ids: Iterable<string>): void;
  deleteByRunIds(runIds: Iterable<string>): void;
  deleteMatching(runIds: Iterable<string>, predicate: (trace: Trace) => boolean): void;
  clearAll(): void;
}
export function emptyState(root: string): AppState {
  return {
    plugins: [],
    provider: {
      name: BUILTIN_PROVIDER_NAME,
      baseUrl: BUILTIN_PROVIDER_BASE,
      protocol: 'responses',
      models: [BUILTIN_DEFAULT_MODEL],
      defaultModel: BUILTIN_DEFAULT_MODEL,
      revision: 1,
      verified: {},
      hasKey: false,
    },
    settings: {
      acpAutoTitle: true,
      desktopAcpDefaults: {
        codex: { model: 'default', reasoningEffort: 'default' },
        claudeCode: { model: 'default', reasoningEffort: 'default' },
        antigravity: { model: 'default', reasoningEffort: 'default' },
      },
      updateSource: 'default',
      onboarded: false,
      workspaceRoot: join(root, 'workspaces'),
      concurrency: 3,
      theme: 'dark',
      locale: DEFAULT_LOCALE,
      fontSize: 15,
      terminalFontSize: 16,
      userProfile: { ...defaultUserProfile },
      notifications: { ...DEFAULT_NOTIFICATION_SETTINGS },
    },
    agents: [],
    conversations: [],
    attachments: [],
    messages: [],
    deliveries: [],
    tasks: [],
    runs: [],
    traces: [],
    interactions: [],
    memories: [],
    mappings: [],
    queues: [],
    handoffs: [],
    terminalProjects: [],
    terminals: [],
    acpTasks: [],
    repositories: [],
    schedules: [],
  };
}
export function terminalProjectFor(state: AppState, workspace: string, name?: string, allowDuplicate = false) {
  const key = (path: string) => normalize(path).replace(/[\\/]+$/, '').toLowerCase();
  if (!allowDuplicate) {
    const existing = state.terminalProjects.find(p => key(p.workspace) === key(workspace));
    if (existing) {
      if (name) throw new Error('此工作目录已有项目「' + existing.name + '」');
      return existing;
    }
  }
  const project = { id: id(), workspace, name: name ?? (basename(workspace) || workspace), listOrder: state.terminalProjects.length };
  state.terminalProjects.push(project);
  return project;
}

export class Store extends EventEmitter {
  private db: DatabaseSync;
  private current: AppState;
  private stateView?: AppState;
  private databaseFile: string;
  private rowJson = new Map<string, Map<string, string>>();
  private activeTraces = new Map<string, Trace>();
  private _tracesRevision = 0;
  constructor(readonly root: string) {
    super();
    for (const dir of ['config', 'attachments', 'memories', 'logs', 'workspaces', 'runtime', 'backups'])
      mkdirSync(join(root, dir), { recursive: true });
    const path = databasePath(root);
    this.databaseFile = path;
    const existed = existsSync(path);
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
    const version = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (version > 3) {
      this.db.close();
      throw new Error('数据库来自较新版本，不能降级打开。请安装新版本；数据未修改。');
    }
    if (version < 3) {
      if (existed) {
        this.db.exec('PRAGMA wal_checkpoint(FULL)');
        copyFileSync(path, join(root, 'backups', `pre-migration-${Date.now()}.sqlite`));
      }
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(
          'CREATE TABLE IF NOT EXISTS metadata (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)));',
        );
        for (const name of tables)
          this.db.exec(
            `CREATE TABLE IF NOT EXISTS ${name} (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)));`,
          );
        this.db.exec(
          "CREATE INDEX IF NOT EXISTS messages_conversation_seq ON messages(json_extract(data,'$.conversationId'), json_extract(data,'$.seq')); CREATE INDEX IF NOT EXISTS deliveries_state ON deliveries(json_extract(data,'$.state')); PRAGMA user_version=3; COMMIT;",
        );
      } catch (e) {
        this.db.exec('ROLLBACK');
        this.db.close();
        throw new Error(`数据库迁移失败，备份位于 ${join(root, 'backups')}：${e}`);
      }
    }
    this.current = emptyState(root);
    this.db.exec('CREATE TABLE IF NOT EXISTS terminalProjects (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)))');
    this.db.exec('CREATE TABLE IF NOT EXISTS plugins (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)))');
    this.db.exec('CREATE TABLE IF NOT EXISTS acpTasks (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)))');
    this.db.exec("CREATE INDEX IF NOT EXISTS traces_run_id ON traces(json_extract(data,'$.runId'))");
    for (const name of memoryTables) {
      const rows = this.db
        .prepare(`SELECT data FROM ${name}`)
        .all()
        .map((r) => JSON.parse(r.data as string));
      (this.current[name] as unknown[]) = rows;
      this.rowJson.set(name, new Map(rows.map((row: any) => [row.id, JSON.stringify(row)])));
    }
    for (const name of ['provider', 'settings'] as const) {
      const row = this.db.prepare('SELECT data FROM metadata WHERE id=?').get(name);
      if (row) (this.current[name] as unknown) = { ...this.current[name], ...JSON.parse(row.data as string) };
    }
    this.mutate((s) => {
      if (s.settings.sshServers) s.settings.sshServers = cleanSshServers(s.settings.sshServers);
      const groups = new Set(s.settings.gitProjectGroups);
      for (const repo of s.repositories) if (repo.project) groups.add(repo.project);
      s.settings.gitProjectGroups = [...groups];
      for (const plugin of builtinPlugins()) if (!s.plugins.some(p => p.id === plugin.id)) s.plugins.push(plugin);
      for (const terminal of s.terminals) {
        migrateTerminalCommand(terminal);
        if (!s.terminalProjects.some(project => project.id === terminal.projectId))
          terminal.projectId = terminalProjectFor(s, terminal.workspace).id;
      }
      // Only fixed official routes are allowed; old editable URLs are discarded.
      const legacySettings = s.settings as typeof s.settings & { updateUrl?: unknown; autoUpdate?: unknown };
      delete legacySettings.updateUrl;
      delete legacySettings.autoUpdate;
      s.settings.updateSource = normalizeUpdateSource(s.settings.updateSource);
      s.settings.notifications = normalizeNotificationSettings(s.settings.notifications);
      s.settings.locale = normalizeLocale(s.settings.locale);
      if (s.provider.name === BUILTIN_PROVIDER_NAME && !s.provider.defaultModel.trim()) {
        s.provider.defaultModel = BUILTIN_DEFAULT_MODEL;
        s.provider.models = [...new Set([BUILTIN_DEFAULT_MODEL, ...s.provider.models])];
        for (const agent of s.agents)
          if (agent.presetId && !agent.model && agent.modelPending) {
            agent.model = BUILTIN_DEFAULT_MODEL;
            agent.modelPending = false;
            agent.revision++;
          }
      }
      for (const agent of s.agents) {
        if (!agent.reasoningEffort || !reasoningEfforts.includes(agent.reasoningEffort))
          agent.reasoningEffort = DEFAULT_REASONING_EFFORT;
        if (agent.permissionMode !== 'full') {
          agent.permissionMode = 'full';
          agent.revision++;
        }
      }
      for (const conversation of s.conversations) delete conversation.commandGrants;
      const recoveredModelQueues = repairModelReadiness(s);
      for (const task of s.tasks)
        if (task.collaboration) {
          task.collaboration.grants = [];
          task.collaboration.confirmed = true;
        }
      for (const run of s.runs)
        if (liveStatuses.includes(run.status)) {
          run.status = 'interrupted';
          run.error = '应用曾异常退出；没有自动重放操作';
          run.updatedAt = Date.now();
          pauseQueue(s, run.conversationId, run.agentId, '恢复后等待用户处理');
        }
      for (const d of s.deliveries) {
        if (d.state === 'sending') {
          d.state = 'uncertain';
          d.error = '崩溃前未收到投递确认';
        }
        if (
          ['queued', 'uncertain', 'failed'].includes(d.state) &&
          !recoveredModelQueues.has(queueId(d.conversationId, d.agentId))
        )
          pauseQueue(s, d.conversationId, d.agentId, '恢复后待处理');
      }
      for (const task of s.tasks)
        if (
          ['running', 'planning', 'waiting_user', 'awaiting_confirmation', 'pending'].includes(task.status) &&
          !s.deliveries.some(
            (d) => d.taskId === task.id && recoveredModelQueues.has(queueId(d.conversationId, d.agentId)),
          )
        )
          task.status = 'interrupted';
      for (const interaction of s.interactions)
        if (interaction.state === 'pending') interaction.state = 'expired';
      pruneIdleQueues(s);
      reconcileTaskStates(s);
    });
  }
  get state(): Readonly<AppState> {
    if (!this.stateView) {
      const view = { ...this.current };
      Object.defineProperty(view, 'traces', {
        enumerable: true,
        configurable: true,
        get: () => this.allTraces(),
      });
      this.stateView = view;
    }
    return this.stateView;
  }
  stateWithoutTraces(): AppState {
    return { ...this.current, traces: [] };
  }
  get tracesRevision(): number {
    return this._tracesRevision;
  }
  queryTracesByRun(runId: string, options?: { excludePermission?: boolean }): Trace[] {
    const rows = this.db
      .prepare("SELECT data FROM traces WHERE json_extract(data,'$.runId') = ? ORDER BY rowid")
      .all(runId)
      .map((r) => JSON.parse(r.data as string) as Trace);
    return options?.excludePermission ? rows.filter((t) => t.kind !== 'permission') : rows;
  }
  queryTracesByRuns(runIds: readonly string[], options?: { excludePermission?: boolean }): Trace[] {
    if (!runIds.length) return [];
    const unique = [...new Set(runIds)];
    if (unique.length === 1) return this.queryTracesByRun(unique[0], options);
    const chunkSize = 400;
    let rows: Trace[];
    if (unique.length <= chunkSize) {
      const placeholders = unique.map(() => '?').join(',');
      rows = this.db
        .prepare(`SELECT data FROM traces WHERE json_extract(data,'$.runId') IN (${placeholders}) ORDER BY rowid`)
        .all(...unique)
        .map((r) => JSON.parse(r.data as string) as Trace);
    } else {
      const entries: { rowid: number; trace: Trace }[] = [];
      for (let i = 0; i < unique.length; i += chunkSize) {
        const slice = unique.slice(i, i + chunkSize);
        const placeholders = slice.map(() => '?').join(',');
        for (const row of this.db
          .prepare(`SELECT rowid, data FROM traces WHERE json_extract(data,'$.runId') IN (${placeholders}) ORDER BY rowid`)
          .all(...slice)) {
          entries.push({ rowid: Number(row.rowid), trace: JSON.parse(row.data as string) as Trace });
        }
      }
      entries.sort((a, b) => a.rowid - b.rowid);
      rows = entries.map((e) => e.trace);
    }
    return options?.excludePermission ? rows.filter((t) => t.kind !== 'permission') : rows;
  }
  allTraces(options?: { excludePermission?: boolean }): Trace[] {
    const rows = this.db
      .prepare('SELECT data FROM traces ORDER BY rowid')
      .all()
      .map((r) => JSON.parse(r.data as string) as Trace);
    return options?.excludePermission ? rows.filter((t) => t.kind !== 'permission') : rows;
  }
  recordContextEstimate(runId: string, used: number, window?: number) {
    const index = this.current.runs.findIndex((run) => run.id === runId);
    const run = this.current.runs[index];
    if (!run || (run.contextEstimate?.used === used && run.contextEstimate.window === window)) return;
    const updated = { ...run, contextEstimate: { used, window, at: Date.now() } };
    const updatedJson = JSON.stringify(updated);
    try {
      this.db.prepare('UPDATE runs SET data=? WHERE id=?').run(updatedJson, runId);
    } catch {
      // A missing display sample must never interrupt a running agent.
      return;
    }
    this.rowJson.get('runs')?.set(runId, updatedJson);
    const runs = this.current.runs.slice();
    runs[index] = updated;
    this.current = { ...this.current, runs };
    this.stateView = undefined;
    this.emit('changed', []);
  }
  // The initial item and its lifecycle changes use mutate(). Subsequent chunks
  // only change its text and timestamps; do not serialize unrelated history.
  appendRunOutput(runId: string, itemId: string, kind: 'text' | 'thinking' | 'tool', delta: string): boolean {
    const s = this.current;
    const runIndex = s.runs.findIndex((run) => run.id === runId);
    const run = s.runs[runIndex];
    if (!run || !liveStatuses.includes(run.status)) return true;
    const outputStatus =
      kind === 'tool' || run.activeTools.length ? 'working' : kind === 'text' ? 'streaming' : 'thinking';
    if (run.status !== outputStatus && run.status !== 'waiting_user' && run.status !== 'stopping')
      return false;
    const now = Date.now();
    const next = { ...s, runs: s.runs.slice() };
    next.runs[runIndex] = { ...run, updatedAt: now };
    const runJson = JSON.stringify(next.runs[runIndex]);
    if (kind === 'text') {
      const index = s.messages.findIndex((m) => m.runId === runId && m.runtimeItemId === itemId);
      if (index < 0) return false;
      next.messages = s.messages.slice();
      const message = s.messages[index];
      next.messages[index] = { ...message, text: message.text + delta };
      const row = next.messages[index];
      const rowJson = JSON.stringify(row);
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.prepare('UPDATE messages SET data=? WHERE id=?').run(rowJson, row.id);
        this.db.prepare('UPDATE runs SET data=? WHERE id=?').run(runJson, runId);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      this.rowJson.get('messages')?.set(row.id, rowJson);
      this.rowJson.get('runs')?.set(runId, runJson);
      this.current = next;
      this.stateView = undefined;
      this.emit('changed', ['messages'], run.conversationId);
      return true;
    }
    const cacheKey = `${runId}\0${itemId}`;
    let trace = this.activeTraces.get(cacheKey);
    if (!trace) {
      trace = this.queryTracesByRun(runId).find((t) => t.itemId === itemId);
      if (!trace) return false;
    }
    const updated: Trace = { ...trace, detail: (trace.detail + delta).slice(-24000), updatedAt: now };
    const rowJson = JSON.stringify(updated);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('UPDATE traces SET data=? WHERE id=?').run(rowJson, updated.id);
      this.db.prepare('UPDATE runs SET data=? WHERE id=?').run(runJson, runId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.activeTraces.set(cacheKey, updated);
    this.rowJson.get('runs')?.set(runId, runJson);
    this._tracesRevision++;
    this.current = next;
    this.stateView = undefined;
    this.emit('changed', ['traces'], run.conversationId);
    return true;
  }
  mutate<T>(fn: (state: AppState, traces: TraceTxn) => T): T {
    // Historical traces stay in SQLite and are never retained in memory or rowJson.
    // Callers should use the scoped TraceTxn argument; direct access to state.traces
    // remains supported as a lazy fallback for legacy callers and tests.
    let tracesTouched = false;
    let legacyRead = false;
    let clonedTraces: AppState['traces'] | undefined;
    let legacyBefore: Map<string, string> | undefined;
    const next = structuredClone({ ...this.current, traces: [] as AppState['traces'] });
    Object.defineProperty(next, 'traces', {
      enumerable: true,
      configurable: true,
      get: () => {
        if (!tracesTouched) {
          tracesTouched = true;
          legacyRead = true;
          const loaded = this.allTraces();
          legacyBefore = new Map(loaded.map((row) => [row.id, JSON.stringify(row)]));
          clonedTraces = loaded;
        }
        return clonedTraces!;
      },
      set: (value: AppState['traces']) => {
        tracesTouched = true;
        clonedTraces = value;
      },
    });

    let txnUsed = false;
    let pendingClearAll = false;
    const pendingDeleteRunIds = new Set<string>();
    const pendingDeletes = new Set<string>();
    const pendingUpserts = new Map<string, Trace>();
    const runCache = new Map<string, Trace[]>();

    const loadRun = (runId: string): Trace[] => {
      let cached = runCache.get(runId);
      if (!cached) {
        if (pendingClearAll || pendingDeleteRunIds.has(runId)) {
          cached = [];
        } else {
          cached = this.queryTracesByRun(runId).filter((t) => !pendingDeletes.has(t.id));
        }
        for (const row of pendingUpserts.values()) {
          if (row.runId !== runId) continue;
          const idx = cached.findIndex((t) => t.id === row.id);
          if (idx >= 0) cached[idx] = { ...row };
          else cached.push({ ...row });
        }
        runCache.set(runId, cached);
      }
      return cached;
    };

    const traceTxn: TraceTxn = {
      listByRun: (runId) => loadRun(runId).map((t) => ({ ...t })),
      findByItem: (runId, itemId) => {
        const hit = loadRun(runId).find((t) => t.itemId === itemId);
        return hit ? { ...hit } : undefined;
      },
      upsert: (trace) => {
        txnUsed = true;
        const copy = { ...trace };
        pendingDeletes.delete(copy.id);
        pendingUpserts.set(copy.id, copy);
        const cached = runCache.get(copy.runId);
        if (cached) {
          const idx = cached.findIndex((t) => t.id === copy.id);
          if (idx >= 0) cached[idx] = copy;
          else cached.push(copy);
        }
      },
      insertMany: (rows) => {
        if (!rows.length) return;
        for (const row of rows) traceTxn.upsert(row);
      },
      trimRun: (runId, limit) => {
        const list = loadRun(runId);
        if (list.length <= limit) return;
        const excess = list.slice(0, list.length - limit).map((t) => t.id);
        traceTxn.deleteByIds(excess);
      },
      deleteByIds: (ids) => {
        const list = [...ids];
        if (!list.length) return;
        txnUsed = true;
        const removed = new Set(list);
        for (const traceId of removed) {
          pendingUpserts.delete(traceId);
          pendingDeletes.add(traceId);
        }
        for (const [rid, cached] of runCache) {
          runCache.set(rid, cached.filter((t) => !removed.has(t.id)));
        }
      },
      deleteByRunIds: (runIds) => {
        const list = [...runIds];
        if (!list.length) return;
        txnUsed = true;
        const removedRuns = new Set(list);
        for (const rid of removedRuns) {
          pendingDeleteRunIds.add(rid);
          runCache.set(rid, []);
        }
        for (const [traceId, row] of pendingUpserts) {
          if (removedRuns.has(row.runId)) pendingUpserts.delete(traceId);
        }
      },
      deleteMatching: (runIds, predicate) => {
        const toDelete: string[] = [];
        for (const runId of new Set(runIds)) {
          for (const trace of loadRun(runId)) {
            if (predicate(trace)) toDelete.push(trace.id);
          }
        }
        if (toDelete.length) traceTxn.deleteByIds(toDelete);
      },
      clearAll: () => {
        txnUsed = true;
        pendingClearAll = true;
        pendingDeleteRunIds.clear();
        pendingDeletes.clear();
        pendingUpserts.clear();
        runCache.clear();
      },
    };

    const result = fn(next, traceTxn);
    syncScheduleHistory(next);
    const chatResultReady = syncChatDelegations(next);
    this.emit('before-mutate', next);
    const changed = new Set<string>();
    const updatedRowJson = new Map<string, Map<string, string>>();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const name of memoryTables) {
        const prevMap = this.rowJson.get(name);
        const before = prevMap
          ? new Map(prevMap)
          : new Map(this.current[name].map((row: any) => [row.id, JSON.stringify(row)]));
        const nextMap = new Map<string, string>();
        const upsert = this.db.prepare(
          `INSERT INTO ${name}(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`,
        );
        for (const row of next[name]) {
          const json = JSON.stringify(row);
          nextMap.set((row as any).id, json);
          if (before.get((row as any).id) !== json) {
            changed.add(name);
            upsert.run((row as any).id, json);
          }
          before.delete((row as any).id);
        }
        if (before.size) changed.add(name);
        const remove = this.db.prepare(`DELETE FROM ${name} WHERE id=?`);
        for (const rowId of before.keys()) remove.run(rowId);
        updatedRowJson.set(name, nextMap);
      }
      if (txnUsed) {
        if (pendingClearAll) {
          const res = this.db.prepare('DELETE FROM traces').run();
          if (Number(res.changes) > 0) changed.add('traces');
        } else if (pendingDeleteRunIds.size) {
          const delByRun = this.db.prepare("DELETE FROM traces WHERE json_extract(data,'$.runId') = ?");
          for (const rid of pendingDeleteRunIds) {
            const res = delByRun.run(rid);
            if (Number(res.changes) > 0) changed.add('traces');
          }
        }
        if (pendingDeletes.size) {
          const delById = this.db.prepare('DELETE FROM traces WHERE id=?');
          for (const traceId of pendingDeletes) {
            const res = delById.run(traceId);
            if (Number(res.changes) > 0) changed.add('traces');
          }
        }
        if (pendingUpserts.size) {
          const upsertTrace = this.db.prepare(
            'INSERT INTO traces(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
          );
          for (const trace of pendingUpserts.values()) {
            upsertTrace.run(trace.id, JSON.stringify(trace));
            changed.add('traces');
          }
        }
      }
      if (tracesTouched) {
        const rows = clonedTraces ?? [];
        const upsertTrace = this.db.prepare(
          'INSERT INTO traces(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
        );
        if (!legacyRead) {
          const res = this.db.prepare('DELETE FROM traces').run();
          if (Number(res.changes) > 0) changed.add('traces');
          for (const row of rows) {
            upsertTrace.run(row.id, JSON.stringify(row));
            changed.add('traces');
          }
        } else {
          const before = legacyBefore!;
          for (const row of rows) {
            const json = JSON.stringify(row);
            if (before.get(row.id) !== json) {
              changed.add('traces');
              upsertTrace.run(row.id, json);
            }
            before.delete(row.id);
          }
          if (before.size) {
            changed.add('traces');
            const remove = this.db.prepare('DELETE FROM traces WHERE id=?');
            for (const rowId of before.keys()) remove.run(rowId);
          }
        }
      }
      for (const name of ['provider', 'settings'] as const) {
        const json = JSON.stringify(next[name]);
        if (json !== JSON.stringify(this.current[name])) changed.add(name);
        this.db
          .prepare(
            'INSERT INTO metadata(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
          )
          .run(name, json);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    Object.defineProperty(next, 'traces', {
      value: [] as AppState['traces'],
      enumerable: true,
      writable: true,
      configurable: true,
    });
    for (const [name, map] of updatedRowJson) this.rowJson.set(name, map);
    if (tracesTouched || pendingClearAll) {
      this.activeTraces.clear();
    } else if (txnUsed) {
      if (pendingDeleteRunIds.size || pendingDeletes.size) {
        for (const [key, trace] of this.activeTraces) {
          if (pendingDeleteRunIds.has(trace.runId) || pendingDeletes.has(trace.id)) {
            this.activeTraces.delete(key);
          }
        }
      }
      for (const trace of pendingUpserts.values()) {
        if (trace.itemId) this.activeTraces.set(`${trace.runId}\0${trace.itemId}`, trace);
      }
    }
    if (this.activeTraces.size) {
      const liveRunIds = new Set(next.runs.filter((r) => liveStatuses.includes(r.status)).map((r) => r.id));
      for (const [key, trace] of this.activeTraces) {
        if (!liveRunIds.has(trace.runId)) this.activeTraces.delete(key);
      }
    }
    if (changed.has('traces')) this._tracesRevision++;
    this.current = next;
    this.stateView = undefined;
    if (chatResultReady) this.emit('chat-task-result');
    this.emit('changed', [...changed]);
    return result;
  }
  backup(destination?: string) {
    const path = destination ?? join(this.root, 'backups', `yispace-${Date.now()}.sqlite`);
    this.db.exec('PRAGMA wal_checkpoint(FULL)');
    copyFileSync(this.databaseFile, path);
    return path;
  }
  close() {
    this.db.close();
  }
}
export const queueId = (conversationId: string, agentId: string) => `${conversationId}:${agentId}`;
export function pauseQueue(s: AppState, conversationId: string, agentId: string, reason: string) {
  const key = queueId(conversationId, agentId);
  let q = s.queues.find((x) => x.id === key);
  if (!q) {
    q = { id: key, paused: true };
    s.queues.push(q);
  }
  q.paused = true;
  q.reason = reason;
}
export function pruneIdleQueues(s: AppState, only?: ReadonlySet<string>) {
  const busy = new Set([
    ...s.deliveries
      .filter((d) => ['queued', 'failed', 'uncertain', 'sending'].includes(d.state))
      .map((d) => queueId(d.conversationId, d.agentId)),
    ...s.runs.filter((r) => liveStatuses.includes(r.status)).map((r) => queueId(r.conversationId, r.agentId)),
  ]);
  s.queues = s.queues.filter((q) => (only && !only.has(q.id)) || busy.has(q.id));
}
export function deleteChatTask(s: AppState, taskId: string) {
  if (s.acpTasks.some(item => item.chat?.taskId === taskId)) throw new Error('请在独立任务中删除对应的桌面端委派');
  const task = s.tasks.find((t) => t.id === taskId);
  if (!task) throw new Error('任务已删除或不存在');
  if (task.parentId) throw new Error('请在任务中心删除整个任务');
  if (!canDeleteTask(s, task)) throw new Error('任务仍在执行或排队，请先停止任务');
  const ids = taskTree(s, task.id);
  s.tasks = s.tasks.filter((t) => !ids.has(t.id));
  s.handoffs = s.handoffs.filter((h) => !ids.has(h.rootTaskId) && !ids.has(h.parentTaskId));
  for (const message of s.messages) if (message.taskId && ids.has(message.taskId)) delete message.taskId;
  for (const run of s.runs) if (run.taskId && ids.has(run.taskId)) delete run.taskId;
  const affectedQueues = new Set<string>();
  for (const delivery of s.deliveries) {
    if (!delivery.taskId || !ids.has(delivery.taskId)) continue;
    affectedQueues.add(queueId(delivery.conversationId, delivery.agentId));
    if (['queued', 'failed', 'uncertain'].includes(delivery.state)) delivery.state = 'discarded';
    delete delivery.taskId;
  }
  pruneIdleQueues(s, affectedQueues);
  return true;
}
export function addMessage(s: AppState, data: Omit<Message, 'id' | 'seq' | 'createdAt'>): Message {
  const conversation = s.conversations.find((x) => x.id === data.conversationId);
  if (!conversation) throw new Error('会话不存在');
  const seq =
    Math.max(0, ...s.messages.filter((x) => x.conversationId === data.conversationId).map((x) => x.seq)) + 1;
  const message = { ...data, id: id(), seq, createdAt: Date.now() };
  s.messages.push(message);
  conversation.updatedAt = Date.now();
  return message;
}
export function systemMessage(
  s: AppState,
  conversationId: string,
  text: string,
  kind: 'system' | 'pat' = 'system',
) {
  return addMessage(s, {
    conversationId,
    sender: 'system',
    senderId: 'system',
    senderName: 'YiSpace',
    avatar: '',
    text,
    kind,
    attachments: [],
    mentions: [],
  });
}
export function newTask(
  s: AppState,
  conversation: Conversation,
  source: Message,
  agentId: string,
  parent?: Task,
): Task {
  const taskId = id();
  const task: Task = {
    id: taskId,
    conversationId: conversation.id,
    sourceMessageId: source.id,
    agentId,
    goal: source.text,
    status: 'pending',
    plan: [],
    changes: [],
    parentId: parent?.id,
    rootId: parent?.rootId ?? taskId,
    chain: parent ? [...parent.chain, agentId] : [agentId].filter(Boolean),
    artifacts: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  s.tasks.push(task);
  return task;
}
