import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Cpu,
  HardDrive,
  LoaderCircle,
  MemoryStick,
  Network,
  RefreshCw,
  Server,
  WifiOff,
} from 'lucide-react';
import type {
  SshMonitorCpu,
  SshMonitorDisk,
  SshMonitorMemory,
  SshMonitorNetwork,
  SshMonitorSnapshot,
  SshMonitorSystem,
} from '../shared/ssh-monitor';
import './ssh-monitor.css';

const HISTORY_LIMIT = 40;
const CORE_COLLAPSE_LIMIT = 8;

function formatBytes(bytes: number, decimals = 1) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** idx;
  const fixed = idx === 0 ? 0 : value >= 100 ? 0 : decimals;
  return `${value.toFixed(fixed)} ${units[idx]}`;
}

function formatRate(bytesPerSec: number) {
  return `${formatBytes(bytesPerSec)}/s`;
}

function formatUptime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}天`);
  if (hours > 0 || days > 0) parts.push(`${hours}小时`);
  parts.push(`${mins}分钟`);
  return parts.join(' ');
}

function osAccent(osId?: string) {
  switch (osId) {
    case 'ubuntu':
      return '#e95420';
    case 'debian':
      return '#d70a53';
    case 'centos':
    case 'rocky':
    case 'almalinux':
    case 'rhel':
      return '#10b981';
    case 'alpine':
      return '#0d597f';
    case 'arch':
    case 'fedora':
      return '#3b82f6';
    default:
      return '#38bdf8';
  }
}

function buildPolyline(points: number[], width: number, height: number, maxVal: number) {
  const padY = 3;
  const innerH = Math.max(1, height - padY * 2);
  const count = points.length;
  if (!count) return '';
  const step = count > 1 ? width / (HISTORY_LIMIT - 1) : 0;
  const startX = width - (count - 1) * step;
  return points
    .map((val, i) => {
      const x = count === 1 ? width : startX + i * step;
      const ratio = maxVal > 0 ? Math.max(0, Math.min(1, val / maxVal)) : 0;
      const y = padY + innerH * (1 - ratio);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

function SparkArea({
  values,
  max = 100,
  color = 'var(--mon-green)',
  height = 36,
}: {
  values: number[];
  max?: number;
  color?: string;
  height?: number;
}) {
  const gradId = useId();
  const width = 116;
  const line = buildPolyline(values, width, height, max);
  const firstX = values.length > 1 ? width - (values.length - 1) * (width / (HISTORY_LIMIT - 1)) : width;
  const area = line ? `${firstX.toFixed(1)},${height} ${line} ${width},${height}` : '';

  return (
    <svg
      className="ssh-mon-spark"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.32" />
          <stop offset="100%" stopColor={color} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {area && <polygon points={area} fill={`url(#${gradId})`} />}
      {line && (
        <polyline
          points={line}
          fill="none"
          stroke={color}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function DualSpark({
  up,
  down,
  height = 38,
}: {
  up: number[];
  down: number[];
  height?: number;
}) {
  const width = 120;
  const peak = Math.max(1024, ...up, ...down);
  const upLine = buildPolyline(up, width, height, peak);
  const downLine = buildPolyline(down, width, height, peak);

  return (
    <svg
      className="ssh-mon-spark"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {downLine && (
        <polyline
          points={downLine}
          fill="none"
          stroke="var(--mon-blue)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {upLine && (
        <polyline
          points={upLine}
          fill="none"
          stroke="var(--mon-green)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function SystemCard({ system }: { system: SshMonitorSystem }) {
  const subtitle = [system.hostname, system.kernel, system.arch].filter(Boolean).join(' · ');
  return (
    <section className="ssh-mon-card" aria-label="系统信息">
      <div className="ssh-mon-card-head">
        <span className="ssh-mon-title">
          <Server size={13} />
          系统
        </span>
        <span className="ssh-mon-os-pill" title={subtitle || undefined}>
          <i className="ssh-mon-os-dot" style={{ background: osAccent(system.osId) }} />
          <span>{system.osName}</span>
          {system.osVersion && <em>{system.osVersion}</em>}
        </span>
      </div>
      <div className="ssh-mon-kv-list">
        <div className="ssh-mon-kv">
          <span>系统时区</span>
          <strong className="mono">{system.timezone}</strong>
        </div>
        <div className="ssh-mon-kv">
          <span>运行时间</span>
          <strong className="mono">{formatUptime(system.uptimeSeconds)}</strong>
        </div>
      </div>
    </section>
  );
}

function CpuCard({ cpu, history }: { cpu: SshMonitorCpu; history: number[] }) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = cpu.cores.length > CORE_COLLAPSE_LIMIT;
  const visibleCores = collapsible && !expanded ? cpu.cores.slice(0, CORE_COLLAPSE_LIMIT) : cpu.cores;

  return (
    <section className="ssh-mon-card" aria-label="CPU 监控">
      <div className="ssh-mon-card-head ssh-mon-head-tall">
        <div className="ssh-mon-title-stack">
          <span className="ssh-mon-title">
            <Cpu size={13} />
            CPU
          </span>
          <div className="ssh-mon-big-row">
            <strong className="ssh-mon-big mono">{cpu.total.toFixed(1)}%</strong>
            {cpu.loadAvg && (
              <small className="mono" title={`1/5/15 分钟负载：${cpu.loadAvg.join(' / ')}`}>
                负载 {cpu.loadAvg[0].toFixed(2)}
              </small>
            )}
          </div>
        </div>
        <SparkArea values={history} max={100} color="var(--mon-green)" />
      </div>

      {visibleCores.length > 0 && (
        <div className="ssh-mon-cores">
          {visibleCores.map((core) => (
            <div
              className="ssh-mon-core-row"
              key={core.id}
              title={`CPU ${core.id} · 用户 ${core.user.toFixed(1)}% · 系统 ${core.system.toFixed(1)}% · 空闲 ${Math.max(0, 100 - core.total).toFixed(1)}%`}
            >
              <span className="ssh-mon-core-label mono">CPU {core.id}</span>
              <div className="ssh-mon-seg-track">
                <div className="ssh-mon-seg-user" style={{ width: `${Math.min(100, core.user)}%` }} />
                <div
                  className="ssh-mon-seg-sys"
                  style={{ width: `${Math.min(Math.max(0, 100 - core.user), core.system)}%` }}
                />
                <div className="ssh-mon-seg-ticks" aria-hidden="true" />
              </div>
              <span className="ssh-mon-core-pct mono">{Math.round(core.total)}%</span>
            </div>
          ))}
        </div>
      )}

      <div className="ssh-mon-card-foot">
        <div className="ssh-mon-legend-inline">
          <span>
            <i className="dot user" />
            用户 {cpu.user.toFixed(1)}%
          </span>
          <span>
            <i className="dot sys" />
            系统 {cpu.system.toFixed(1)}%
          </span>
        </div>
        {collapsible && (
          <button
            type="button"
            className="ssh-mon-toggle-cores"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? (
              <>
                收起 <ChevronUp size={12} />
              </>
            ) : (
              <>
                全部 {cpu.cores.length} 核 <ChevronDown size={12} />
              </>
            )}
          </button>
        )}
      </div>
    </section>
  );
}

function MemoryCard({ memory }: { memory: SshMonitorMemory }) {
  const usedRatio = memory.total > 0 ? memory.used / memory.total : 0;
  const cachedRatio = memory.total > 0 ? memory.cached / memory.total : 0;
  const usedPct = Math.round(usedRatio * 100);
  const radius = 30;
  const circumference = 2 * Math.PI * radius;
  const usedLen = circumference * usedRatio;
  const cachedLen = circumference * cachedRatio;

  return (
    <section className="ssh-mon-card" aria-label="内存监控">
      <div className="ssh-mon-card-head">
        <span className="ssh-mon-title">
          <MemoryStick size={13} />
          内存
        </span>
        <span className="ssh-mon-pill mono">{formatBytes(memory.total)}</span>
      </div>

      <div className="ssh-mon-mem-body">
        <div className="ssh-mon-mem-legend">
          <div className="ssh-mon-mem-item">
            <span>
              <i className="dot user" />
              已使用
            </span>
            <strong className="mono">{formatBytes(memory.used)}</strong>
          </div>
          <div className="ssh-mon-mem-item">
            <span>
              <i className="dot cache" />
              缓存
            </span>
            <strong className="mono">{formatBytes(memory.cached)}</strong>
          </div>
          <div className="ssh-mon-mem-item">
            <span>
              <i className="dot free" />
              空闲
            </span>
            <strong className="mono">{formatBytes(memory.free)}</strong>
          </div>
          {memory.swapTotal !== undefined && memory.swapTotal > 0 && (
            <div className="ssh-mon-mem-swap">
              <span>Swap</span>
              <small className="mono">
                {formatBytes(memory.swapUsed ?? 0)} / {formatBytes(memory.swapTotal)}
              </small>
            </div>
          )}
        </div>

        <div className="ssh-mon-donut" aria-label={`内存已使用 ${usedPct}%`}>
          <svg viewBox="0 0 76 76">
            <circle className="track" cx="38" cy="38" r={radius} />
            {cachedLen > 0 && (
              <circle
                className="seg-cache"
                cx="38"
                cy="38"
                r={radius}
                strokeDasharray={`${cachedLen} ${circumference}`}
                strokeDashoffset={-usedLen}
              />
            )}
            {usedLen > 0 && (
              <circle
                className="seg-used"
                cx="38"
                cy="38"
                r={radius}
                strokeDasharray={`${usedLen} ${circumference}`}
                strokeDashoffset={0}
              />
            )}
          </svg>
          <span className="mono">{usedPct}%</span>
        </div>
      </div>
    </section>
  );
}

function NetworkCard({
  network,
  upHistory,
  downHistory,
}: {
  network: SshMonitorNetwork;
  upHistory: number[];
  downHistory: number[];
}) {
  return (
    <section className="ssh-mon-card" aria-label="网络监控">
      <div className="ssh-mon-card-head ssh-mon-head-tall">
        <div className="ssh-mon-title-stack">
          <span className="ssh-mon-title">
            <Network size={13} />
            网络
          </span>
          {network.interfaces.length > 0 && (
            <small className="ssh-mon-sub mono" title={network.interfaces.join(', ')}>
              {network.interfaces.slice(0, 2).join(', ')}
              {network.interfaces.length > 2 ? ` +${network.interfaces.length - 2}` : ''}
            </small>
          )}
        </div>
        <DualSpark up={upHistory} down={downHistory} />
      </div>

      <div className="ssh-mon-net-table">
        <div className="ssh-mon-net-head">
          <span>方向</span>
          <span>实时速度</span>
          <span>累计流量</span>
        </div>
        <div className="ssh-mon-net-row">
          <span className="ssh-mon-net-dir up">
            <ArrowUp size={12} />
            上传
          </span>
          <strong className="mono">{formatRate(network.txRate)}</strong>
          <span className="mono muted">{formatBytes(network.txTotal)}</span>
        </div>
        <div className="ssh-mon-net-row">
          <span className="ssh-mon-net-dir down">
            <ArrowDown size={12} />
            下载
          </span>
          <strong className="mono">{formatRate(network.rxRate)}</strong>
          <span className="mono muted">{formatBytes(network.rxTotal)}</span>
        </div>
      </div>
    </section>
  );
}

function DiskCard({ disks }: { disks: SshMonitorDisk[] }) {
  const summary = useMemo(() => {
    let used = 0;
    let total = 0;
    for (const disk of disks) {
      used += disk.used;
      total += disk.total;
    }
    return { used, total };
  }, [disks]);

  return (
    <section className="ssh-mon-card" aria-label="硬盘监控">
      <div className="ssh-mon-card-head">
        <span className="ssh-mon-title">
          <HardDrive size={13} />
          硬盘
        </span>
        {summary.total > 0 && (
          <span className="ssh-mon-pill mono">
            {formatBytes(summary.used)} / {formatBytes(summary.total)}
          </span>
        )}
      </div>

      <div className="ssh-mon-disks">
        {disks.map((disk) => {
          const level = disk.usePercent >= 90 ? 'danger' : disk.usePercent >= 75 ? 'warn' : 'ok';
          return (
            <div className="ssh-mon-disk-item" key={disk.mount + ':' + disk.device}>
              <div className="ssh-mon-disk-info">
                <div className="ssh-mon-disk-top">
                  <strong className="mono" title={`${disk.mount} (${disk.device})`}>
                    {disk.mount}
                  </strong>
                  <span className="ssh-mon-fs-tag mono">{disk.fsType}</span>
                </div>
                <small className="ssh-mon-disk-dev mono" title={disk.device}>
                  {disk.device}
                </small>
                <div className="ssh-mon-disk-meta mono">
                  <span>
                    {formatBytes(disk.used)} / {formatBytes(disk.total)}
                  </span>
                </div>
                <div className="ssh-mon-disk-io mono">
                  <span>读 {formatRate(disk.readRate)}</span>
                  <span>写 {formatRate(disk.writeRate)}</span>
                </div>
              </div>

              <div
                className={`ssh-mon-disk-bar ${level}`}
                title={`已使用 ${disk.usePercent.toFixed(1)}%`}
              >
                <div className="ssh-mon-disk-bar-track">
                  <div
                    className="ssh-mon-disk-bar-fill"
                    style={{ height: `${Math.max(4, Math.min(100, disk.usePercent))}%` }}
                  />
                </div>
                <span className="mono">{Math.round(disk.usePercent)}%</span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function SshMonitor({
  id,
  offline,
  refreshToken = 0,
}: {
  id: string;
  offline: boolean;
  refreshToken?: number;
}) {
  const [snapshot, setSnapshot] = useState<SshMonitorSnapshot>({
    terminalId: id,
    timestamp: Date.now(),
    status: offline ? 'offline' : 'connecting',
  });
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [upHistory, setUpHistory] = useState<number[]>([]);
  const [downHistory, setDownHistory] = useState<number[]>([]);
  const lastRefresh = useRef(refreshToken);

  const pushSample = (next: SshMonitorSnapshot) => {
    setSnapshot(next);
    if (next.cpu) {
      setCpuHistory((prev) => [...prev.slice(-(HISTORY_LIMIT - 1)), next.cpu!.total]);
    }
    if (next.network) {
      setUpHistory((prev) => [...prev.slice(-(HISTORY_LIMIT - 1)), next.network!.txRate]);
      setDownHistory((prev) => [...prev.slice(-(HISTORY_LIMIT - 1)), next.network!.rxRate]);
    }
  };

  useEffect(() => {
    setCpuHistory([]);
    setUpHistory([]);
    setDownHistory([]);

    if (offline) {
      setSnapshot({ terminalId: id, timestamp: Date.now(), status: 'offline' });
      void window.yispace.call('ssh.monitor.stop', { id }).catch(() => {});
      return;
    }

    let alive = true;
    setSnapshot({ terminalId: id, timestamp: Date.now(), status: 'connecting' });
    const unsubscribe = window.yispace.onSshMonitor((incoming) => {
      if (!alive || incoming.terminalId !== id) return;
      pushSample(incoming);
    });

    void window.yispace
      .call<SshMonitorSnapshot>('ssh.monitor.start', { id })
      .then((initial) => {
        if (!alive || !initial) return;
        pushSample(initial);
      })
      .catch((reason) => {
        if (!alive) return;
        setSnapshot({
          terminalId: id,
          timestamp: Date.now(),
          status: 'error',
          error: reason instanceof Error ? reason.message : String(reason),
        });
      });

    return () => {
      alive = false;
      unsubscribe();
      void window.yispace.call('ssh.monitor.stop', { id }).catch(() => {});
    };
  }, [id, offline]);

  useEffect(() => {
    if (refreshToken === lastRefresh.current) return;
    lastRefresh.current = refreshToken;
    if (offline) return;
    void retry();
  }, [refreshToken, offline]);

  async function retry() {
    setCpuHistory([]);
    setUpHistory([]);
    setDownHistory([]);
    setSnapshot({ terminalId: id, timestamp: Date.now(), status: 'connecting' });
    try {
      const next = await window.yispace.call<SshMonitorSnapshot>('ssh.monitor.refresh', { id });
      if (next) pushSample(next);
    } catch (reason) {
      setSnapshot({
        terminalId: id,
        timestamp: Date.now(),
        status: 'error',
        error: reason instanceof Error ? reason.message : String(reason),
      });
    }
  }

  const hasData = Boolean(
    snapshot.system || snapshot.cpu || snapshot.memory || snapshot.network || snapshot.disks?.length,
  );

  return (
    <div className="ssh-monitor" aria-label="服务器监控">
      <div className="ssh-monitor-scroll">
        {snapshot.status === 'offline' ? (
          <div className="ssh-mon-state">
            <WifiOff size={22} />
            <strong>SSH 会话已断开</strong>
            <p>重新连接终端后可自动恢复服务器监控。</p>
          </div>
        ) : snapshot.status === 'error' && !hasData ? (
          <div className="ssh-mon-state is-error" role="alert">
            <AlertCircle size={22} />
            <strong>监控采集失败</strong>
            <p>{snapshot.error || '无法从服务器读取监控信息'}</p>
            <button type="button" onClick={() => void retry()}>
              <RefreshCw size={13} />
              重试
            </button>
          </div>
        ) : !hasData ? (
          <div className="ssh-mon-state">
            <LoaderCircle className="spin" size={20} />
            <strong>正在连接服务器监控…</strong>
            <p>通过单条 SSH 通道实时采集系统指标</p>
          </div>
        ) : (
          <>
            {snapshot.status === 'error' && (
              <div className="ssh-mon-banner" role="alert">
                <span>{snapshot.error || '监控连接中断'}</span>
                <button type="button" onClick={() => void retry()}>
                  重试
                </button>
              </div>
            )}
            {snapshot.system && <SystemCard system={snapshot.system} />}
            {snapshot.cpu && <CpuCard cpu={snapshot.cpu} history={cpuHistory} />}
            {snapshot.memory && <MemoryCard memory={snapshot.memory} />}
            {snapshot.network && (
              <NetworkCard network={snapshot.network} upHistory={upHistory} downHistory={downHistory} />
            )}
            {snapshot.disks && snapshot.disks.length > 0 && <DiskCard disks={snapshot.disks} />}
          </>
        )}
      </div>

      <div className="ssh-file-status ssh-mon-status" role="status">
        {snapshot.status === 'connecting' ? (
          <LoaderCircle className="spin" size={12} />
        ) : snapshot.status === 'connected' ? (
          <i className="ssh-mon-live-dot" />
        ) : (
          <Activity size={12} />
        )}
        <span>
          {snapshot.status === 'connected'
            ? `实时监控 · ${new Date(snapshot.timestamp).toLocaleTimeString()}`
            : snapshot.status === 'connecting'
              ? '正在连接监控…'
              : snapshot.status === 'offline'
                ? '会话已离线'
                : '监控连接已中断'}
        </span>
      </div>
    </div>
  );
}