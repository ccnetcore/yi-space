import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { posix } from 'node:path';
import type {
  SshMonitorCpu,
  SshMonitorCpuCore,
  SshMonitorDisk,
  SshMonitorMemory,
  SshMonitorNetwork,
  SshMonitorSnapshot,
  SshMonitorSystem,
} from '../shared/ssh-monitor';
import { findServer, sshFileConnection, sshQuote } from './ssh';
import type { Store } from './store';

const STATIC_START = '---YISPACE_STATIC_START---';
const STATIC_END = '---YISPACE_STATIC_END---';
const FRAME_START = '---YISPACE_FRAME_START---';
const FRAME_END = '---YISPACE_FRAME_END---';
const MAX_BUFFER_BYTES = 512 * 1024;
const KEEP_ALIVE = ['-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3'];

const PSEUDO_FS = new Set([
  'tmpfs',
  'devtmpfs',
  'squashfs',
  'proc',
  'sysfs',
  'cgroup',
  'cgroup2',
  'devpts',
  'mqueue',
  'hugetlbfs',
  'pstore',
  'securityfs',
  'debugfs',
  'tracefs',
  'fusectl',
  'configfs',
  'efivarfs',
  'autofs',
  'nsfs',
  'rpc_pipefs',
  'binfmt_misc',
  'ramfs',
  'iso9660',
  'udf',
]);

const VIRTUAL_NET = /^(lo|veth|docker|br-|virbr|cni|flannel|kube|cali|tunl|dummy)/i;

interface CpuSample {
  total: number;
  busy: number;
  user: number;
  system: number;
  iowait: number;
}

interface NetSample {
  rx: number;
  tx: number;
}

interface DiskIoSample {
  readBytes: number;
  writeBytes: number;
}

interface StaticInfo {
  osName: string;
  osVersion: string;
  osId?: string;
  kernel?: string;
  hostname?: string;
  arch?: string;
}

export function buildMonitorScript(intervalSeconds = 2) {
  const interval = Math.max(1, Math.min(30, Math.round(intervalSeconds)));
  return [
    `printf '%s\\n' '${STATIC_START}' || exit 0`,
    `printf '%s\\n' '===OS==='`,
    `cat /etc/os-release 2>/dev/null || true`,
    `printf '%s\\n' '===UNAME==='`,
    `uname -srm 2>/dev/null || true`,
    `printf '%s\\n' '===HOST==='`,
    `hostname 2>/dev/null || true`,
    `printf '%s\\n' '${STATIC_END}' || exit 0`,
    `first=1`,
    `while :; do`,
    `  printf '%s\\n' '${FRAME_START}' || exit 0`,
    `  printf '%s\\n' '===TIME==='`,
    `  date '+GMT%z %Z' 2>/dev/null || true`,
    `  cat /proc/uptime 2>/dev/null || true`,
    `  cat /proc/loadavg 2>/dev/null || true`,
    `  printf '%s\\n' '===CPU==='`,
    `  grep '^cpu' /proc/stat 2>/dev/null || true`,
    `  printf '%s\\n' '===MEM==='`,
    `  cat /proc/meminfo 2>/dev/null || true`,
    `  printf '%s\\n' '===NET==='`,
    `  cat /proc/net/dev 2>/dev/null || true`,
    `  printf '%s\\n' '===DF==='`,
    `  df -PT -B1 2>/dev/null || df -Pk 2>/dev/null || true`,
    `  printf '%s\\n' '===DISK==='`,
    `  cat /proc/diskstats 2>/dev/null || true`,
    `  printf '%s\\n' '${FRAME_END}' || exit 0`,
    `  if [ "$first" = "1" ]; then`,
    `    first=0`,
    `    sleep 0.5 2>/dev/null || sleep 1`,
    `  else`,
    `    sleep ${interval}`,
    `  fi`,
    `done`,
  ].join('\n');
}

function splitSections(body: string) {
  const sections = new Map<string, string[]>();
  let current = '';
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    const match = /^===([A-Z]+)===/.exec(line);
    if (match) {
      current = match[1];
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    if (current) sections.get(current)!.push(line);
  }
  return sections;
}

function unquote(value: string) {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function formatTimezone(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) return 'UTC';
  const match = /^GMT([+-])(\d{2})(\d{2})(?:\s+(.+))?$/.exec(trimmed);
  if (!match) return trimmed;
  const [, sign, hhRaw, mmRaw, abbr] = match;
  const hh = Number(hhRaw);
  const mm = Number(mmRaw);
  const offset =
    hh === 0 && mm === 0 ? 'GMT+0' : mm === 0 ? `GMT${sign}${hh}` : `GMT${sign}${hh}:${mmRaw}`;
  return abbr ? `${offset} ${abbr.trim()}` : offset;
}

function round1(value: number) {
  return Math.round(value * 10) / 10;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function parseCpuLine(line: string): CpuSample | undefined {
  const parts = line.trim().split(/\s+/);
  if (parts.length < 5) return undefined;
  const user = Number(parts[1]) || 0;
  const nice = Number(parts[2]) || 0;
  const system = Number(parts[3]) || 0;
  const idle = Number(parts[4]) || 0;
  const iowait = Number(parts[5]) || 0;
  const irq = Number(parts[6]) || 0;
  const softirq = Number(parts[7]) || 0;
  const steal = Number(parts[8]) || 0;
  const total = user + nice + system + idle + iowait + irq + softirq + steal;
  const idleAll = idle + iowait;
  return {
    total,
    busy: Math.max(0, total - idleAll),
    user: user + nice,
    system: system + irq + softirq + steal,
    iowait,
  };
}

function diffCpu(cur: CpuSample, prev?: CpuSample) {
  const dt = prev ? cur.total - prev.total : cur.total;
  if (dt <= 0) return { total: 0, user: 0, system: 0, iowait: 0 };
  const busy = prev ? cur.busy - prev.busy : cur.busy;
  const user = prev ? cur.user - prev.user : cur.user;
  const system = prev ? cur.system - prev.system : cur.system;
  const iowait = prev ? cur.iowait - prev.iowait : cur.iowait;
  const totalPct = clamp(round1((busy / dt) * 100), 0, 100);
  const userPct = clamp(round1((user / dt) * 100), 0, totalPct);
  const sysPct = clamp(round1((system / dt) * 100), 0, Math.max(0, round1(totalPct - userPct)));
  const ioPct = clamp(round1((iowait / dt) * 100), 0, 100);
  return { total: totalPct, user: userPct, system: sysPct, iowait: ioPct };
}

function parseMemory(lines: string[]): SshMonitorMemory | undefined {
  const map = new Map<string, number>();
  for (const line of lines) {
    const match = /^([A-Za-z0-9_()]+):\s+(\d+)/.exec(line);
    if (!match) continue;
    map.set(match[1], Number(match[2]) * 1024);
  }
  const total = map.get('MemTotal');
  if (!total || total <= 0) return undefined;
  const free = map.get('MemFree') ?? 0;
  const buffers = map.get('Buffers') ?? 0;
  const cachedMem = map.get('Cached') ?? 0;
  const reclaimable = map.get('SReclaimable') ?? 0;
  const cached = Math.min(Math.max(0, total - free), buffers + cachedMem + reclaimable);
  const used = Math.max(0, total - free - cached);
  const available = map.get('MemAvailable') ?? Math.min(total, free + cached);
  const swapTotal = map.get('SwapTotal');
  const swapFree = map.get('SwapFree');
  return {
    total,
    used,
    cached,
    free,
    available,
    swapTotal: swapTotal && swapTotal > 0 ? swapTotal : undefined,
    swapUsed: swapTotal && swapTotal > 0 && swapFree !== undefined ? Math.max(0, swapTotal - swapFree) : undefined,
  };
}

function parseNetwork(lines: string[]): { total: NetSample; interfaces: string[] } | undefined {
  const entries: { name: string; rx: number; tx: number }[] = [];
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const name = line.slice(0, colon).trim();
    if (!name || name === 'lo') continue;
    const fields = line.slice(colon + 1).trim().split(/\s+/);
    if (fields.length < 9) continue;
    const rx = Number(fields[0]);
    const tx = Number(fields[8]);
    if (!Number.isFinite(rx) || !Number.isFinite(tx)) continue;
    entries.push({ name, rx, tx });
  }
  if (!entries.length) return undefined;
  const physical = entries.filter((entry) => !VIRTUAL_NET.test(entry.name));
  const active = physical.length ? physical : entries;
  let rx = 0;
  let tx = 0;
  for (const entry of active) {
    rx += entry.rx;
    tx += entry.tx;
  }
  return { total: { rx, tx }, interfaces: active.map((entry) => entry.name) };
}

function parseDiskStats(lines: string[]) {
  const map = new Map<string, DiskIoSample>();
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 10) continue;
    const name = parts[2];
    const readSectors = Number(parts[5]);
    const writeSectors = Number(parts[9]);
    if (!name || !Number.isFinite(readSectors) || !Number.isFinite(writeSectors)) continue;
    map.set(name, {
      readBytes: readSectors * 512,
      writeBytes: writeSectors * 512,
    });
  }
  return map;
}

function resolveDiskIoKey(device: string, stats: Map<string, DiskIoSample>) {
  if (!device.startsWith('/dev/')) return undefined;
  const base = posix.basename(device);
  if (stats.has(base)) return base;
  // Handle /dev/mapper/... -> dm-0 fallback when only one dm-* exists, or partition prefix strip
  const stripped = base.replace(/p?\d+$/, '');
  if (stripped && stats.has(stripped)) return stripped;
  return undefined;
}

function parseDf(lines: string[]) {
  const nonEmpty = lines.map((line) => line.trim()).filter(Boolean);
  if (nonEmpty.length < 2) return [];
  const header = nonEmpty[0];
  const hasType = /\bType\b/i.test(header);
  const multiplier = /1024-blocks|1K-blocks/i.test(header) ? 1024 : 1;
  const byDevice = new Map<
    string,
    { device: string; fsType: string; total: number; used: number; available: number; mount: string }
  >();
  for (const line of nonEmpty.slice(1)) {
    const parts = line.split(/\s+/);
    const minCols = hasType ? 7 : 6;
    if (parts.length < minCols) continue;
    const device = parts[0];
    const fsType = hasType ? parts[1] : '';
    const totalRaw = Number(parts[hasType ? 2 : 1]);
    const usedRaw = Number(parts[hasType ? 3 : 2]);
    const availRaw = Number(parts[hasType ? 4 : 3]);
    const mount = parts.slice(hasType ? 6 : 5).join(' ');
    if (!Number.isFinite(totalRaw) || totalRaw <= 0) continue;
    if (PSEUDO_FS.has(fsType) && mount !== '/') continue;
    if (fsType === 'overlay' && mount !== '/') continue;
    if (/^\/(snap|boot\/efi|run|sys|proc|dev)(\/|$)/.test(mount)) continue;
    const item = {
      device,
      fsType: fsType || 'disk',
      total: totalRaw * multiplier,
      used: Math.max(0, (Number.isFinite(usedRaw) ? usedRaw : 0) * multiplier),
      available: Math.max(0, (Number.isFinite(availRaw) ? availRaw : 0) * multiplier),
      mount,
    };
    const existing = byDevice.get(device);
    if (!existing || mount === '/' || (existing.mount !== '/' && mount.length < existing.mount.length)) {
      byDevice.set(device, item);
    }
  }
  return [...byDevice.values()].sort((a, b) => {
    if (a.mount === '/') return -1;
    if (b.mount === '/') return 1;
    return a.mount.localeCompare(b.mount);
  });
}

export class SshMonitorParser {
  private staticInfo: StaticInfo = { osName: 'Linux', osVersion: '' };
  private prevTimestamp?: number;
  private prevCpuTotal?: CpuSample;
  private prevCores = new Map<number, CpuSample>();
  private prevNet?: NetSample;
  private prevDiskIo = new Map<string, DiskIoSample>();

  pushStatic(body: string) {
    const sections = splitSections(body);
    const osLines = sections.get('OS') ?? [];
    const osMap = new Map<string, string>();
    for (const line of osLines) {
      const idx = line.indexOf('=');
      if (idx <= 0) continue;
      osMap.set(line.slice(0, idx).trim(), unquote(line.slice(idx + 1)));
    }
    const unameParts = (sections.get('UNAME')?.[0] ?? '').trim().split(/\s+/);
    const hostname = (sections.get('HOST')?.[0] ?? '').trim() || undefined;
    const osName = osMap.get('NAME') || unameParts[0] || 'Linux';
    const rawVersion = osMap.get('VERSION') || osMap.get('VERSION_ID') || '';
    const cleanVersion = rawVersion.replace(/\s*\([^)]*\)\s*/g, '').trim() || osMap.get('VERSION_ID') || '';
    this.staticInfo = {
      osName,
      osVersion: cleanVersion,
      osId: osMap.get('ID')?.toLowerCase() || undefined,
      kernel: unameParts[1] || undefined,
      arch: unameParts[2] || undefined,
      hostname,
    };
  }

  parseFrame(terminalId: string, body: string, timestamp = Date.now()): SshMonitorSnapshot {
    const sections = splitSections(body);
    const elapsedSec = this.prevTimestamp ? Math.max(0.1, (timestamp - this.prevTimestamp) / 1000) : 0;

    // TIME
    const timeLines = sections.get('TIME') ?? [];
    const timezone = formatTimezone(timeLines[0] ?? '');
    const uptimeRaw = Number((timeLines[1] ?? '').trim().split(/\s+/)[0]);
    const uptimeSeconds = Number.isFinite(uptimeRaw) && uptimeRaw >= 0 ? Math.floor(uptimeRaw) : 0;
    const loadParts = (timeLines[2] ?? '').trim().split(/\s+/).slice(0, 3).map(Number);
    const loadAvg: [number, number, number] | undefined =
      loadParts.length === 3 && loadParts.every((n) => Number.isFinite(n))
        ? [loadParts[0], loadParts[1], loadParts[2]]
        : undefined;

    const system: SshMonitorSystem = {
      ...this.staticInfo,
      timezone,
      uptimeSeconds,
    };

    // CPU
    let cpu: SshMonitorCpu | undefined;
    const cpuLines = sections.get('CPU') ?? [];
    let curTotal: CpuSample | undefined;
    const curCores: { id: number; sample: CpuSample }[] = [];
    for (const line of cpuLines) {
      if (/^cpu\s/.test(line)) {
        curTotal = parseCpuLine(line);
      } else {
        const match = /^cpu(\d+)\s/.exec(line);
        if (match) {
          const sample = parseCpuLine(line);
          if (sample) curCores.push({ id: Number(match[1]), sample });
        }
      }
    }
    if (curTotal) {
      const totalDiff = diffCpu(curTotal, this.prevCpuTotal);
      const cores: SshMonitorCpuCore[] = curCores
        .sort((a, b) => a.id - b.id)
        .map(({ id, sample }) => {
          const d = diffCpu(sample, this.prevCores.get(id));
          return { id, ...d };
        });
      cpu = {
        total: totalDiff.total,
        user: totalDiff.user,
        system: totalDiff.system,
        cores,
        loadAvg,
      };
      this.prevCpuTotal = curTotal;
      for (const { id, sample } of curCores) this.prevCores.set(id, sample);
    }

    // MEM
    const memory = parseMemory(sections.get('MEM') ?? []);

    // NET
    let network: SshMonitorNetwork | undefined;
    const parsedNet = parseNetwork(sections.get('NET') ?? []);
    if (parsedNet) {
      let rxRate = 0;
      let txRate = 0;
      if (this.prevNet && elapsedSec > 0) {
        rxRate = Math.max(0, Math.round((parsedNet.total.rx - this.prevNet.rx) / elapsedSec));
        txRate = Math.max(0, Math.round((parsedNet.total.tx - this.prevNet.tx) / elapsedSec));
      }
      network = {
        rxRate,
        txRate,
        rxTotal: parsedNet.total.rx,
        txTotal: parsedNet.total.tx,
        interfaces: parsedNet.interfaces,
      };
      this.prevNet = parsedNet.total;
    }

    // DF + DISK
    const dfEntries = parseDf(sections.get('DF') ?? []);
    const diskIo = parseDiskStats(sections.get('DISK') ?? []);
    const disks: SshMonitorDisk[] = dfEntries.map((entry) => {
      const ioKey = resolveDiskIoKey(entry.device, diskIo);
      let readRate = 0;
      let writeRate = 0;
      if (ioKey && elapsedSec > 0) {
        const cur = diskIo.get(ioKey)!;
        const prev = this.prevDiskIo.get(ioKey);
        if (prev) {
          readRate = Math.max(0, Math.round((cur.readBytes - prev.readBytes) / elapsedSec));
          writeRate = Math.max(0, Math.round((cur.writeBytes - prev.writeBytes) / elapsedSec));
        }
      }
      const usePercent = entry.total > 0 ? clamp(round1((entry.used / entry.total) * 100), 0, 100) : 0;
      return {
        ...entry,
        usePercent,
        readRate,
        writeRate,
      };
    });
    this.prevDiskIo = diskIo;
    this.prevTimestamp = timestamp;

    return {
      terminalId,
      timestamp,
      status: 'connected',
      system,
      cpu,
      memory,
      network,
      disks,
    };
  }
}

function friendlySshError(stderr: string, exitCode: number | null) {
  if (/host key verification failed|host identification has changed/i.test(stderr)) {
    return '主机指纹未确认或已变更，请先在本机终端核对指纹';
  }
  if (/permission denied/i.test(stderr)) {
    return '公钥认证失败，请检查服务器授权公钥与私钥配置';
  }
  if (/timed out|connection refused|no route|could not resolve/i.test(stderr)) {
    return 'SSH 监控连接失败，请检查网络或服务器地址';
  }
  const trimmed = stderr.trim();
  if (trimmed) return trimmed.slice(-300);
  if (exitCode !== null && exitCode !== 0) return `SSH 监控连接已断开（退出码 ${exitCode}）`;
  return 'SSH 监控连接已断开';
}

interface ActiveMonitor {
  child: ChildProcess;
  parser: SshMonitorParser;
  snapshot: SshMonitorSnapshot;
  buffer: string;
  stderr: string;
  stopped: boolean;
}

export class SshMonitorManager extends EventEmitter {
  private active = new Map<string, ActiveMonitor>();

  constructor(private readonly store: Store) {
    super();
  }

  start(terminalId: string, intervalSeconds = 2): SshMonitorSnapshot {
    const existing = this.active.get(terminalId);
    if (existing && !existing.stopped && existing.child.exitCode === null) {
      return existing.snapshot;
    }
    this.stop(terminalId);

    const record = this.store.state.terminals.find((item) => item.id === terminalId && !item.archivedAt);
    if (record?.target?.kind !== 'ssh') {
      throw new Error('请选择 SSH 会话');
    }
    const server = findServer(this.store, record.target.serverId);
    const connection = sshFileConnection(server);
    const script = buildMonitorScript(intervalSeconds);
    const command = ['sh', '-c', script].map(sshQuote).join(' ');
    const child = spawn(connection.file, ['-n', ...KEEP_ALIVE, ...connection.args, command], {
      windowsHide: true,
    });

    const initial: SshMonitorSnapshot = {
      terminalId,
      timestamp: Date.now(),
      status: 'connecting',
    };
    const state: ActiveMonitor = {
      child,
      parser: new SshMonitorParser(),
      snapshot: initial,
      buffer: '',
      stderr: '',
      stopped: false,
    };
    this.active.set(terminalId, state);

    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      if (state.stderr.length < 2048) state.stderr += chunk;
    });

    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (state.stopped || this.active.get(terminalId) !== state) return;
      state.buffer += chunk;
      if (state.buffer.length > MAX_BUFFER_BYTES) {
        state.buffer = state.buffer.slice(-MAX_BUFFER_BYTES);
      }
      this.drainBuffer(terminalId, state);
    });

    const fail = (message: string) => {
      if (state.stopped || this.active.get(terminalId) !== state) return;
      state.stopped = true;
      this.active.delete(terminalId);
      const snapshot: SshMonitorSnapshot = {
        ...state.snapshot,
        timestamp: Date.now(),
        status: 'error',
        error: message,
      };
      state.snapshot = snapshot;
      this.emit('snapshot', snapshot);
    };

    child.on('error', (error) => fail(error.message));
    child.on('close', (code) => {
      if (state.stopped || this.active.get(terminalId) !== state) return;
      fail(friendlySshError(state.stderr, code));
    });

    return initial;
  }

  refresh(terminalId: string, intervalSeconds = 2) {
    this.stop(terminalId);
    return this.start(terminalId, intervalSeconds);
  }

  stop(terminalId: string) {
    const state = this.active.get(terminalId);
    if (!state) return;
    state.stopped = true;
    this.active.delete(terminalId);
    try {
      state.child.stdin?.end();
      if (state.child.exitCode === null) state.child.kill();
    } catch {}
  }

  markOffline(terminalId: string) {
    const had = this.active.has(terminalId);
    this.stop(terminalId);
    if (!had) return;
    this.emit('snapshot', {
      terminalId,
      timestamp: Date.now(),
      status: 'offline',
    } satisfies SshMonitorSnapshot);
  }

  has(terminalId: string) {
    return this.active.has(terminalId);
  }

  activeIds() {
    return [...this.active.keys()];
  }

  dispose() {
    for (const id of [...this.active.keys()]) this.stop(id);
  }

  private drainBuffer(terminalId: string, state: ActiveMonitor) {
    while (true) {
      const staticEnd = state.buffer.indexOf(STATIC_END);
      if (staticEnd !== -1) {
        const staticStart = state.buffer.indexOf(STATIC_START);
        if (staticStart !== -1 && staticStart < staticEnd) {
          const body = state.buffer.slice(staticStart + STATIC_START.length, staticEnd);
          state.parser.pushStatic(body);
        }
        state.buffer = state.buffer.slice(staticEnd + STATIC_END.length);
        continue;
      }

      const frameEnd = state.buffer.indexOf(FRAME_END);
      if (frameEnd === -1) break;
      const frameStart = state.buffer.indexOf(FRAME_START);
      if (frameStart !== -1 && frameStart < frameEnd) {
        const body = state.buffer.slice(frameStart + FRAME_START.length, frameEnd);
        const snapshot = state.parser.parseFrame(terminalId, body);
        state.snapshot = snapshot;
        this.emit('snapshot', snapshot);
      }
      state.buffer = state.buffer.slice(frameEnd + FRAME_END.length);
    }
  }
}