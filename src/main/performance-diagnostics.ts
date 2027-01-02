import { app } from 'electron';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { cpus, freemem, totalmem } from 'node:os';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { CLIENT_VERSION } from '../shared/client-identity';
import type {
  PerformanceCategoryId,
  PerformanceCategorySummary,
  PerformanceEngineKind,
  PerformanceEngineSummary,
  PerformanceItem,
  PerformanceItemStatus,
  PerformanceProcessNode,
  PerformanceSnapshot,
  PerformanceStopAction,
} from '../shared/performance-diagnostics';
import { workEngines, type WorkEngine } from '../shared/work-engines';

const execFileAsync = promisify(execFile);

const FRAME_START = '---YISPACE_PERF_START---';
const FRAME_END = '---YISPACE_PERF_END---';
const WIN_IDLE_MS = 20_000;
const SAMPLE_TIMEOUT_MS = 6_000;

export interface RawProcessInfo {
  pid: number;
  ppid: number;
  name: string;
  memoryBytes: number;
  privateBytes?: number;
  cpuTimeMs?: number;
  cpuPercent?: number;
}

export interface ElectronProcessMetricInput {
  pid: number;
  type: string;
  name?: string;
  memoryWorkingSetBytes?: number;
  memoryPrivateBytes?: number;
  cpuPercent?: number;
}

export interface TrackedProcessRoot {
  id: string;
  category: 'aiTools' | 'terminals';
  name: string;
  subtitle?: string;
  engine: PerformanceEngineKind;
  status?: PerformanceItemStatus;
  pid: number;
  stopAction?: PerformanceStopAction;
}

export interface CpuTimeSample {
  cpuTimeMs: number;
  at: number;
}

export interface AcpProcessDescriptor {
  id: string;
  name: string;
  engine: WorkEngine;
  workspace: string;
  status: 'working' | 'idle' | 'blocked';
  pid?: number;
  isSsh: boolean;
  isRemote: boolean;
}

export interface TerminalProcessDescriptor {
  id: string;
  name: string;
  command: string;
  workspace: string;
  status: 'running' | 'exited';
  pid: number;
  isSsh: boolean;
}

export interface ChatProcessDescriptor {
  key: string;
  runId: string;
  conversationId: string;
  conversationName: string;
  agentId: string;
  agentName: string;
  model: string;
  status: 'working' | 'blocked' | 'idle';
  pid?: number;
}

export interface PerformanceDiagnosticsDeps {
  getTerminalProcesses: () => {
    acp: AcpProcessDescriptor[];
    terminals: TerminalProcessDescriptor[];
  };
  getChatProcesses: () => ChatProcessDescriptor[];
}

const ENGINE_LABELS: Record<PerformanceEngineKind, string> = {
  codex: workEngines.codex.name,
  claudeCode: workEngines.claudeCode.name,
  antigravity: workEngines.antigravity.name,
  chat: '聊天运行时',
  terminal: '内置终端',
  ssh: 'SSH 会话',
  yispace: 'YiSpace',
  other: '其他子进程',
};

function round1(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 10) / 10;
}

function clampCpu(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(100, round1(value));
}

function safeNonNegativeInt(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function parseWindowsProcessTable(raw: string): RawProcessInfo[] {
  const result: RawProcessInfo[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 7) continue;
    const pid = safeNonNegativeInt(parts[0]);
    if (!pid) continue;
    const ppid = safeNonNegativeInt(parts[1]);
    const name = parts[2]?.trim() || `PID ${pid}`;
    const workingSet = safeNonNegativeInt(parts[3]);
    const privateBytes = safeNonNegativeInt(parts[4]);
    const kernel100ns = safeNonNegativeInt(parts[5]);
    const user100ns = safeNonNegativeInt(parts[6]);
    result.push({
      pid,
      ppid,
      name,
      memoryBytes: workingSet,
      privateBytes: privateBytes || undefined,
      cpuTimeMs: (kernel100ns + user100ns) / 10_000,
    });
  }
  return result;
}

export function parseLinuxProcStat(
  pid: number,
  statText: string,
  rssBytes: number,
  clockTicksPerSec = 100,
): RawProcessInfo | null {
  const open = statText.indexOf('(');
  const close = statText.lastIndexOf(')');
  if (open < 0 || close <= open) return null;
  const name = statText.slice(open + 1, close).trim() || `PID ${pid}`;
  const rest = statText.slice(close + 1).trim().split(/\s+/);
  // rest[0] = state, rest[1] = ppid, rest[11] = utime, rest[12] = stime
  if (rest.length < 13) return null;
  const ppid = safeNonNegativeInt(rest[1]);
  const utime = safeNonNegativeInt(rest[11]);
  const stime = safeNonNegativeInt(rest[12]);
  const cpuTimeMs = clockTicksPerSec > 0 ? ((utime + stime) / clockTicksPerSec) * 1000 : 0;
  return {
    pid,
    ppid,
    name,
    memoryBytes: Math.max(0, rssBytes),
    cpuTimeMs,
  };
}

export function parseMacPsOutput(raw: string, cpuCores: number): RawProcessInfo[] {
  const cores = Math.max(1, cpuCores);
  const result: RawProcessInfo[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\d+)\s+(\d+)\s+(\d+)\s+([0-9.]+)\s+(.+)$/.exec(trimmed);
    if (!match) continue;
    const pid = safeNonNegativeInt(match[1]);
    if (!pid) continue;
    const ppid = safeNonNegativeInt(match[2]);
    const rssKb = safeNonNegativeInt(match[3]);
    const rawCpu = Number(match[4]);
    const comm = match[5].trim();
    result.push({
      pid,
      ppid,
      name: basename(comm) || comm || `PID ${pid}`,
      memoryBytes: rssKb * 1024,
      cpuPercent: Number.isFinite(rawCpu) && rawCpu > 0 ? clampCpu(rawCpu / cores) : 0,
    });
  }
  return result;
}

function electronRoleLabel(metric: ElectronProcessMetricInput, mainPid: number): string {
  if (metric.pid === mainPid || metric.type === 'Browser') return 'Main';
  if (metric.type === 'Tab') return 'Renderer';
  if (metric.type === 'GPU') return 'GPU';
  if (metric.type === 'Utility') {
    const service = metric.name?.toLowerCase() ?? '';
    if (service.includes('network')) return 'Network';
    if (service.includes('storage')) return 'Storage';
    if (service.includes('audio')) return 'Audio';
    return 'Utility';
  }
  return metric.type || 'Helper';
}

function folderLabel(workspace: string): string | undefined {
  const trimmed = workspace.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return undefined;
  return basename(trimmed) || trimmed;
}

export function buildPerformanceSnapshot(input: {
  osProcesses: RawProcessInfo[];
  electronMetrics: ElectronProcessMetricInput[];
  mainPid: number;
  excludedPids?: Set<number>;
  trackedRoots: TrackedProcessRoot[];
  previousCpuSamples: Map<number, CpuTimeSample>;
  now: number;
  sampleDurationMs: number;
  platform: string;
  runtimeMode: 'desktop' | 'headless';
  appVersion: string;
  cpuCores: number;
  systemMemory: { totalBytes: number; freeBytes: number };
  nodeMemory: { rssBytes: number; heapUsedBytes: number; heapTotalBytes: number; externalBytes: number };
  warning?: string;
}): { snapshot: PerformanceSnapshot; nextCpuSamples: Map<number, CpuTimeSample> } {
  const cores = Math.max(1, input.cpuCores);
  const excluded = new Set(input.excludedPids ?? []);
  const byPid = new Map<number, RawProcessInfo>();
  const childrenByPpid = new Map<number, number[]>();
  const nextCpuSamples = new Map<number, CpuTimeSample>();

  for (const proc of input.osProcesses) {
    if (!proc.pid || excluded.has(proc.pid)) continue;
    byPid.set(proc.pid, proc);
    if (proc.ppid && proc.ppid !== proc.pid && !excluded.has(proc.ppid)) {
      const list = childrenByPpid.get(proc.ppid);
      if (list) list.push(proc.pid);
      else childrenByPpid.set(proc.ppid, [proc.pid]);
    }
    if (typeof proc.cpuTimeMs === 'number' && Number.isFinite(proc.cpuTimeMs)) {
      nextCpuSamples.set(proc.pid, { cpuTimeMs: proc.cpuTimeMs, at: input.now });
    }
  }

  const cpuForPid = (pid: number, fallbackPercent = 0): number => {
    const proc = byPid.get(pid);
    if (proc) {
      if (typeof proc.cpuTimeMs === 'number' && Number.isFinite(proc.cpuTimeMs)) {
        const prev = input.previousCpuSamples.get(pid);
        if (prev && input.now > prev.at) {
          const elapsedMs = input.now - prev.at;
          const deltaCpuMs = Math.max(0, proc.cpuTimeMs - prev.cpuTimeMs);
          return clampCpu((deltaCpuMs / (elapsedMs * cores)) * 100);
        }
        return clampCpu(fallbackPercent);
      }
      if (typeof proc.cpuPercent === 'number') {
        return clampCpu(proc.cpuPercent);
      }
    }
    return clampCpu(fallbackPercent);
  };

  const toNode = (proc: RawProcessInfo, role?: string, fallbackCpu = 0): PerformanceProcessNode => ({
    pid: proc.pid,
    ppid: proc.ppid,
    name: proc.name,
    memoryBytes: Math.max(0, proc.memoryBytes),
    privateBytes: proc.privateBytes,
    cpuPercent: cpuForPid(proc.pid, fallbackCpu),
    ...(role ? { role } : {}),
  });

  // Deduplicate tracked roots by PID (keep first descriptor if duplicates exist)
  const uniqueRoots: TrackedProcessRoot[] = [];
  const trackedRootPids = new Set<number>();
  for (const root of input.trackedRoots) {
    if (!root.pid || excluded.has(root.pid) || trackedRootPids.has(root.pid)) continue;
    trackedRootPids.add(root.pid);
    uniqueRoots.push(root);
  }

  // Core YiSpace processes (Electron processes or headless Node main process)
  const electronByPid = new Map<number, ElectronProcessMetricInput>();
  for (const metric of input.electronMetrics) {
    if (!metric.pid || excluded.has(metric.pid) || trackedRootPids.has(metric.pid)) continue;
    electronByPid.set(metric.pid, metric);
  }
  const corePids = new Set<number>([input.mainPid, ...electronByPid.keys()]);
  const claimedPids = new Set<number>(corePids);

  const yispaceProcesses: PerformanceProcessNode[] = [];
  for (const pid of corePids) {
    const metric = electronByPid.get(pid);
    const osProc = byPid.get(pid);
    const role = metric
      ? electronRoleLabel(metric, input.mainPid)
      : input.runtimeMode === 'headless'
        ? 'Headless'
        : 'Main';
    const memoryBytes =
      osProc?.memoryBytes ??
      metric?.memoryWorkingSetBytes ??
      (pid === input.mainPid ? input.nodeMemory.rssBytes : 0);
    const privateBytes = osProc?.privateBytes ?? metric?.memoryPrivateBytes;
    const fallbackCpu = metric?.cpuPercent ? metric.cpuPercent / cores : 0;
    yispaceProcesses.push({
      pid,
      ppid: osProc?.ppid ?? 0,
      name: osProc?.name ?? (pid === input.mainPid ? 'YiSpace' : metric?.name || role),
      memoryBytes: Math.max(0, memoryBytes),
      ...(privateBytes ? { privateBytes } : {}),
      cpuPercent: cpuForPid(pid, fallbackCpu),
      role,
    });
  }
  yispaceProcesses.sort((a, b) => b.memoryBytes - a.memoryBytes || a.pid - b.pid);

  // Depth of each tracked root relative to other tracked roots so nested roots claim their own subtrees first
  const depthOf = (pid: number): number => {
    let depth = 0;
    let current = byPid.get(pid)?.ppid ?? 0;
    const seen = new Set<number>([pid]);
    while (current && !seen.has(current) && depth < 64) {
      seen.add(current);
      if (trackedRootPids.has(current)) depth += 1;
      current = byPid.get(current)?.ppid ?? 0;
    }
    return depth;
  };

  const orderedRoots = [...uniqueRoots].sort((a, b) => depthOf(b.pid) - depthOf(a.pid));

  const collectSubtree = (rootPid: number, stopAt: Set<number>): PerformanceProcessNode[] => {
    const nodes: PerformanceProcessNode[] = [];
    const queue = [rootPid];
    const visited = new Set<number>();
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current) || excluded.has(current)) continue;
      if (current !== rootPid && stopAt.has(current)) continue;
      visited.add(current);
      claimedPids.add(current);
      const proc = byPid.get(current);
      if (proc) {
        nodes.push(toNode(proc));
      }
      const children = childrenByPpid.get(current);
      if (children) {
        for (const childPid of children) {
          if (!visited.has(childPid) && !stopAt.has(childPid) && !excluded.has(childPid)) {
            queue.push(childPid);
          }
        }
      }
    }
    nodes.sort((a, b) => b.memoryBytes - a.memoryBytes || a.pid - b.pid);
    return nodes;
  };

  const items: PerformanceItem[] = [];
  const hasOsTable = byPid.size > 0;

  for (const root of orderedRoots) {
    const stopSet = new Set<number>(claimedPids);
    for (const otherRoot of trackedRootPids) {
      if (otherRoot !== root.pid) stopSet.add(otherRoot);
    }
    const processes = collectSubtree(root.pid, stopSet);
    // If OS process table succeeded and this PID is already gone, skip stale entry
    if (hasOsTable && processes.length === 0) continue;
    const memoryBytes = processes.reduce((sum, node) => sum + node.memoryBytes, 0);
    const cpuPercent = clampCpu(processes.reduce((sum, node) => sum + node.cpuPercent, 0));
    items.push({
      id: root.id,
      category: root.category,
      name: root.name,
      subtitle: root.subtitle,
      engine: root.engine,
      status: root.status,
      pid: root.pid,
      processCount: processes.length || 1,
      memoryBytes,
      cpuPercent,
      processes,
      stopAction: root.stopAction,
    });
  }

  // Collect unclassified child subtrees spawned under YiSpace core PIDs
  const unclaimedDirectChildren: number[] = [];
  for (const corePid of corePids) {
    for (const childPid of childrenByPpid.get(corePid) ?? []) {
      if (!claimedPids.has(childPid) && !excluded.has(childPid)) {
        unclaimedDirectChildren.push(childPid);
      }
    }
  }

  for (const childPid of unclaimedDirectChildren) {
    if (claimedPids.has(childPid)) continue;
    const processes = collectSubtree(childPid, claimedPids);
    if (processes.length === 0) continue;
    const rootProc = byPid.get(childPid) ?? processes[0];
    const memoryBytes = processes.reduce((sum, node) => sum + node.memoryBytes, 0);
    const cpuPercent = clampCpu(processes.reduce((sum, node) => sum + node.cpuPercent, 0));
    items.push({
      id: `other:${childPid}`,
      category: 'other',
      name: rootProc.name,
      subtitle: `PID ${childPid}`,
      engine: 'other',
      status: 'running',
      pid: childPid,
      processCount: processes.length,
      memoryBytes,
      cpuPercent,
      processes,
    });
  }

  items.sort((a, b) => b.memoryBytes - a.memoryBytes || b.cpuPercent - a.cpuPercent || a.name.localeCompare(b.name));

  // Build category summaries
  const makeCategory = (id: PerformanceCategoryId): PerformanceCategorySummary => ({
    id,
    memoryBytes: 0,
    cpuPercent: 0,
    instanceCount: 0,
    processCount: 0,
    sharePercent: 0,
  });

  const categories: Record<PerformanceCategoryId, PerformanceCategorySummary> = {
    yispace: makeCategory('yispace'),
    aiTools: makeCategory('aiTools'),
    terminals: makeCategory('terminals'),
    other: makeCategory('other'),
  };

  categories.yispace.memoryBytes = yispaceProcesses.reduce((sum, node) => sum + node.memoryBytes, 0);
  categories.yispace.cpuPercent = clampCpu(yispaceProcesses.reduce((sum, node) => sum + node.cpuPercent, 0));
  categories.yispace.instanceCount = yispaceProcesses.length;
  categories.yispace.processCount = yispaceProcesses.length;

  for (const item of items) {
    const cat = categories[item.category];
    cat.memoryBytes += item.memoryBytes;
    cat.cpuPercent = clampCpu(cat.cpuPercent + item.cpuPercent);
    cat.instanceCount += 1;
    cat.processCount += item.processCount;
  }

  const totalMemoryBytes =
    categories.yispace.memoryBytes +
    categories.aiTools.memoryBytes +
    categories.terminals.memoryBytes +
    categories.other.memoryBytes;
  const totalCpuPercent = clampCpu(
    categories.yispace.cpuPercent +
      categories.aiTools.cpuPercent +
      categories.terminals.cpuPercent +
      categories.other.cpuPercent,
  );
  const totalProcessCount =
    categories.yispace.processCount +
    categories.aiTools.processCount +
    categories.terminals.processCount +
    categories.other.processCount;

  if (totalMemoryBytes > 0) {
    for (const cat of Object.values(categories)) {
      cat.sharePercent = round1((cat.memoryBytes / totalMemoryBytes) * 100);
    }
  }

  // Build AI tool engine breakdown
  const engineMap = new Map<PerformanceEngineKind, PerformanceEngineSummary>();
  for (const item of items) {
    if (item.category !== 'aiTools') continue;
    let entry = engineMap.get(item.engine);
    if (!entry) {
      entry = {
        engine: item.engine,
        label: ENGINE_LABELS[item.engine] ?? item.engine,
        instanceCount: 0,
        processCount: 0,
        memoryBytes: 0,
        cpuPercent: 0,
      };
      engineMap.set(item.engine, entry);
    }
    entry.instanceCount += 1;
    entry.processCount += item.processCount;
    entry.memoryBytes += item.memoryBytes;
    entry.cpuPercent = clampCpu(entry.cpuPercent + item.cpuPercent);
  }
  const engineBreakdown = [...engineMap.values()].sort(
    (a, b) => b.memoryBytes - a.memoryBytes || b.instanceCount - a.instanceCount,
  );

  const usedBytes = Math.max(0, input.systemMemory.totalBytes - input.systemMemory.freeBytes);

  return {
    snapshot: {
      collectedAt: input.now,
      sampleDurationMs: Math.max(0, Math.round(input.sampleDurationMs)),
      platform: input.platform,
      runtimeMode: input.runtimeMode,
      appVersion: input.appVersion,
      cpuCores: cores,
      systemMemory: {
        totalBytes: input.systemMemory.totalBytes,
        freeBytes: input.systemMemory.freeBytes,
        usedBytes,
      },
      nodeMemory: input.nodeMemory,
      totalMemoryBytes,
      totalCpuPercent,
      totalProcessCount,
      categories,
      yispaceProcesses,
      items,
      engineBreakdown,
      ...(input.warning ? { warning: input.warning } : {}),
    },
    nextCpuSamples,
  };
}

const WIN_SAMPLER_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  "$q = 'SELECT ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount,KernelModeTime,UserModeTime FROM Win32_Process'",
  '$s = [System.Management.ManagementObjectSearcher]::new($q)',
  '$s.Options.ReturnImmediately = $true',
  '$s.Options.Rewindable = $false',
  'while (($line = [Console]::In.ReadLine()) -ne $null) {',
  "  if ($line -eq 'quit') { break }",
  `  [Console]::Out.WriteLine('${FRAME_START}')`,
  '  try {',
  '    foreach ($p in $s.Get()) {',
  '      [Console]::Out.WriteLine("$($p[\'ProcessId\'])`t$($p[\'ParentProcessId\'])`t$($p[\'Name\'])`t$($p[\'WorkingSetSize\'])`t$($p[\'PrivatePageCount\'])`t$($p[\'KernelModeTime\'])`t$($p[\'UserModeTime\'])")',
  '    }',
  '  } catch {}',
  `  [Console]::Out.WriteLine('${FRAME_END}')`,
  '  [Console]::Out.Flush()',
  '}',
].join('\n');

class WindowsProcessSampler {
  private child?: ChildProcessWithoutNullStreams;
  private idleTimer?: NodeJS.Timeout;
  private activeRequest?: {
    lines: string[];
    capturing: boolean;
    resolve: (rows: RawProcessInfo[]) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  };

  get pid(): number | undefined {
    return this.child?.pid;
  }

  private ensureStarted() {
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    const child = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WIN_SAMPLER_SCRIPT],
      {
        stdio: 'pipe',
        windowsHide: true,
      },
    );
    this.child = child;
    child.stderr.resume();
    child.stdin.on('error', () => {});
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const req = this.activeRequest;
      if (!req) return;
      if (line === FRAME_START) {
        req.capturing = true;
        req.lines = [];
        return;
      }
      if (line === FRAME_END) {
        if (!req.capturing) return;
        clearTimeout(req.timer);
        this.activeRequest = undefined;
        req.resolve(parseWindowsProcessTable(req.lines.join('\n')));
        return;
      }
      if (req.capturing) {
        req.lines.push(line);
      }
    });
    const failPending = (reason: string) => {
      if (this.child === child) this.child = undefined;
      const req = this.activeRequest;
      if (req) {
        clearTimeout(req.timer);
        this.activeRequest = undefined;
        req.reject(new Error(reason));
      }
    };
    child.on('error', (error) => failPending(error.message));
    child.on('exit', () => failPending('Windows 进程采样器已退出'));
    return child;
  }

  private bumpIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop(), WIN_IDLE_MS);
    this.idleTimer.unref();
  }

  sample(): Promise<RawProcessInfo[]> {
    const child = this.ensureStarted();
    this.bumpIdleTimer();
    return new Promise<RawProcessInfo[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.activeRequest) {
          this.activeRequest = undefined;
        }
        this.stop();
        reject(new Error('采样超时'));
      }, SAMPLE_TIMEOUT_MS);
      timer.unref();
      this.activeRequest = {
        lines: [],
        capturing: false,
        resolve,
        reject,
        timer,
      };
      try {
        child.stdin.write('sample\n');
      } catch (error) {
        clearTimeout(timer);
        this.activeRequest = undefined;
        this.stop();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  stop() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    const req = this.activeRequest;
    if (req) {
      clearTimeout(req.timer);
      this.activeRequest = undefined;
      req.reject(new Error('采样已停止'));
    }
    const child = this.child;
    this.child = undefined;
    if (child && !child.killed && child.exitCode === null) {
      try {
        child.stdin.write('quit\n');
        child.stdin.end();
      } catch {}
      try {
        child.kill();
      } catch {}
    }
  }
}

async function sampleLinuxProc(): Promise<RawProcessInfo[]> {
  const entries = await readdir('/proc');
  const pids = entries.filter((name) => /^\d+$/.test(name)).map(Number);
  const pageSize = 4096;
  const rows: RawProcessInfo[] = [];
  const batchSize = 64;
  for (let i = 0; i < pids.length; i += batchSize) {
    const batch = pids.slice(i, i + batchSize);
    const settled = await Promise.all(
      batch.map(async (pid) => {
        try {
          const [statText, statmText] = await Promise.all([
            readFile(`/proc/${pid}/stat`, 'utf8'),
            readFile(`/proc/${pid}/statm`, 'utf8'),
          ]);
          const residentPages = safeNonNegativeInt(statmText.trim().split(/\s+/)[1]);
          return parseLinuxProcStat(pid, statText, residentPages * pageSize);
        } catch {
          return null;
        }
      }),
    );
    for (const item of settled) {
      if (item) rows.push(item);
    }
  }
  return rows;
}

async function sampleMacProcesses(cpuCores: number): Promise<RawProcessInfo[]> {
  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,rss=,%cpu=,comm='], {
    timeout: SAMPLE_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
  });
  return parseMacPsOutput(stdout, cpuCores);
}

function readElectronMetrics(): ElectronProcessMetricInput[] {
  const electronApp = app as typeof app & { getAppMetrics?: () => Electron.ProcessMetric[] };
  if (typeof electronApp?.getAppMetrics !== 'function') return [];
  try {
    // Must invoke as a method on `app` — detaching Electron's native binding throws Illegal invocation.
    return electronApp.getAppMetrics().map((metric) => ({
      pid: metric.pid,
      type: metric.type,
      name: metric.name || metric.serviceName,
      memoryWorkingSetBytes:
        typeof metric.memory?.workingSetSize === 'number' ? metric.memory.workingSetSize * 1024 : undefined,
      memoryPrivateBytes:
        typeof metric.memory?.privateBytes === 'number' ? metric.memory.privateBytes * 1024 : undefined,
      cpuPercent: metric.cpu?.percentCPUUsage ?? 0,
    }));
  } catch {
    return [];
  }
}

export class PerformanceDiagnostics {
  private winSampler?: WindowsProcessSampler;
  private previousCpuSamples = new Map<number, CpuTimeSample>();
  private inFlight?: Promise<PerformanceSnapshot>;

  constructor(private deps: PerformanceDiagnosticsDeps) {}

  collect(): Promise<PerformanceSnapshot> {
    if (this.inFlight) return this.inFlight;
    const task = this.collectNow().finally(() => {
      if (this.inFlight === task) this.inFlight = undefined;
    });
    this.inFlight = task;
    return task;
  }

  private async collectNow(): Promise<PerformanceSnapshot> {
    const startedAt = Date.now();
    const cpuCores = Math.max(1, cpus().length);
    const electronMetrics = readElectronMetrics();
    const runtimeMode: 'desktop' | 'headless' = electronMetrics.length > 0 ? 'desktop' : 'headless';

    let osProcesses: RawProcessInfo[] = [];
    let warning: string | undefined;
    const excludedPids = new Set<number>();

    try {
      if (process.platform === 'win32') {
        this.winSampler ??= new WindowsProcessSampler();
        osProcesses = await this.winSampler.sample();
        if (this.winSampler.pid) excludedPids.add(this.winSampler.pid);
      } else if (process.platform === 'linux') {
        osProcesses = await sampleLinuxProc();
      } else if (process.platform === 'darwin') {
        osProcesses = await sampleMacProcesses(cpuCores);
      }
    } catch (error) {
      warning = `无法采集完整子进程树（已回退到核心进程统计）：${error instanceof Error ? error.message : String(error)}`;
    }

    const { acp, terminals } = this.deps.getTerminalProcesses();
    const chats = this.deps.getChatProcesses();
    const trackedRoots: TrackedProcessRoot[] = [];

    for (const session of acp) {
      if (!session.pid || session.isRemote) continue;
      const engineName = workEngines[session.engine]?.name ?? session.engine;
      const folder = folderLabel(session.workspace);
      const subtitleParts = [engineName, session.isSsh ? 'SSH' : undefined, folder].filter(Boolean);
      trackedRoots.push({
        id: `acp:${session.id}`,
        category: 'aiTools',
        name: session.name,
        subtitle: subtitleParts.join(' · '),
        engine: session.engine,
        status: session.status,
        pid: session.pid,
        stopAction: { kind: 'terminal', id: session.id },
      });
    }

    for (const chat of chats) {
      if (!chat.pid) continue;
      const subtitleParts = [ENGINE_LABELS.chat, chat.agentName, chat.model].filter(Boolean);
      trackedRoots.push({
        id: `chat:${chat.key}`,
        category: 'aiTools',
        name: chat.conversationName,
        subtitle: subtitleParts.join(' · '),
        engine: 'chat',
        status: chat.status,
        pid: chat.pid,
        stopAction: { kind: 'chat', conversationId: chat.conversationId, agentId: chat.agentId },
      });
    }

    for (const term of terminals) {
      if (!term.pid) continue;
      const folder = folderLabel(term.workspace);
      const subtitleParts = [term.isSsh ? 'SSH' : term.command || undefined, folder].filter(Boolean);
      trackedRoots.push({
        id: `terminal:${term.id}`,
        category: 'terminals',
        name: term.name,
        subtitle: subtitleParts.join(' · '),
        engine: term.isSsh ? 'ssh' : 'terminal',
        status: term.status,
        pid: term.pid,
        stopAction: { kind: 'terminal', id: term.id },
      });
    }

    const mem = process.memoryUsage();
    const now = Date.now();
    const { snapshot, nextCpuSamples } = buildPerformanceSnapshot({
      osProcesses,
      electronMetrics,
      mainPid: process.pid,
      excludedPids,
      trackedRoots,
      previousCpuSamples: this.previousCpuSamples,
      now,
      sampleDurationMs: now - startedAt,
      platform: process.platform,
      runtimeMode,
      appVersion: typeof app.getVersion === 'function' ? app.getVersion() : CLIENT_VERSION,
      cpuCores,
      systemMemory: {
        totalBytes: totalmem(),
        freeBytes: freemem(),
      },
      nodeMemory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        externalBytes: mem.external,
      },
      warning,
    });

    this.previousCpuSamples = nextCpuSamples;
    return snapshot;
  }

  stop() {
    this.winSampler?.stop();
  }

  dispose() {
    this.winSampler?.stop();
    this.winSampler = undefined;
    this.previousCpuSamples.clear();
  }
}