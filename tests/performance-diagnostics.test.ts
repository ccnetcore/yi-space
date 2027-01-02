import { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

const mockElectronMetrics: Array<{
  pid: number;
  type: string;
  name?: string;
  serviceName?: string;
  memory?: { workingSetSize?: number; privateBytes?: number };
  cpu?: { percentCPUUsage?: number };
}> = [];

vi.mock('electron', () => {
  const mockApp = {
    getVersion() {
      if (this !== mockApp) throw new TypeError('Illegal invocation');
      return '1.0.1-test';
    },
    getAppMetrics() {
      if (this !== mockApp) throw new TypeError('Illegal invocation');
      return mockElectronMetrics;
    },
  };
  return { app: mockApp };
});

import {
  PerformanceDiagnostics,
  buildPerformanceSnapshot,
  parseLinuxProcStat,
  parseMacPsOutput,
  parseWindowsProcessTable,
  type CpuTimeSample,
  type RawProcessInfo,
} from '../src/main/performance-diagnostics';
import { formatBytes, formatDiagnosticsReport } from '../src/shared/performance-diagnostics';

describe('performance diagnostics parsers', () => {
  it('parses Windows WMI tab-delimited process rows', () => {
    const raw = [
      '100\t4\tYiSpace.exe\t157286400\t120000000\t5000000\t15000000',
      '200\t100\tcodex.exe\t524288000\t480000000\t10000000\t90000000',
      '0\t0\tSystem Idle Process\t8192\t0\t999\t0',
      'bad\tline',
    ].join('\r\n');

    const rows = parseWindowsProcessTable(raw);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      pid: 100,
      ppid: 4,
      name: 'YiSpace.exe',
      memoryBytes: 157286400,
      privateBytes: 120000000,
      cpuTimeMs: 2000,
    });
    expect(rows[1].cpuTimeMs).toBe(10000);
  });

  it('parses Linux /proc/<pid>/stat safely even when process name has spaces and parentheses', () => {
    const stat = '4321 (Web Content (1)) S 1000 4321 1000 0 -1 4194304 100 0 0 0 250 150 0 0 20 0 4 0 12345 0 0';
    const parsed = parseLinuxProcStat(4321, stat, 64 * 1024 * 1024, 100);
    expect(parsed).toEqual({
      pid: 4321,
      ppid: 1000,
      name: 'Web Content (1)',
      memoryBytes: 64 * 1024 * 1024,
      cpuTimeMs: 4000,
    });
  });

  it('parses macOS ps output and normalizes CPU percent by core count', () => {
    const raw = [
      '  100     1  204800  32.0 /Applications/YiSpace.app/Contents/MacOS/YiSpace',
      '  201   100  512000 160.0 /usr/local/bin/codex',
    ].join('\n');
    const rows = parseMacPsOutput(raw, 8);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      pid: 100,
      ppid: 1,
      name: 'YiSpace',
      memoryBytes: 204800 * 1024,
      cpuPercent: 4,
    });
    expect(rows[1].cpuPercent).toBe(20);
  });
});

describe('performance snapshot attribution', () => {
  const MB = 1024 * 1024;

  it('separates YiSpace core from Codex ACP trees, Chat ELECTRON_RUN_AS_NODE runtimes, terminals, and other children', () => {
    const osProcesses: RawProcessInfo[] = [
      // YiSpace Electron processes
      { pid: 100, ppid: 1, name: 'YiSpace.exe', memoryBytes: 120 * MB, cpuTimeMs: 2000 },
      { pid: 101, ppid: 100, name: 'YiSpace.exe', memoryBytes: 180 * MB, cpuTimeMs: 4000 },
      { pid: 102, ppid: 100, name: 'YiSpace.exe', memoryBytes: 90 * MB, cpuTimeMs: 1000 },
      // PowerShell sampler helper (must be excluded!)
      { pid: 999, ppid: 100, name: 'powershell.exe', memoryBytes: 70 * MB, cpuTimeMs: 500 },
      { pid: 1000, ppid: 999, name: 'conhost.exe', memoryBytes: 10 * MB, cpuTimeMs: 50 },
      // Work ACP session 1: Codex (node adapter -> codex binary -> mcp server)
      { pid: 200, ppid: 100, name: 'node.exe', memoryBytes: 80 * MB, cpuTimeMs: 1000 },
      { pid: 201, ppid: 200, name: 'codex.exe', memoryBytes: 600 * MB, cpuTimeMs: 12000 },
      { pid: 202, ppid: 201, name: 'mcp-server.exe', memoryBytes: 50 * MB, cpuTimeMs: 400 },
      // Chat ACP runtime spawned via ELECTRON_RUN_AS_NODE (appears as YiSpace.exe in OS!)
      { pid: 300, ppid: 100, name: 'YiSpace.exe', memoryBytes: 70 * MB, cpuTimeMs: 1000 },
      { pid: 301, ppid: 300, name: 'codex.exe', memoryBytes: 330 * MB, cpuTimeMs: 5000 },
      // Terminal PTY + user running vite inside it
      { pid: 400, ppid: 100, name: 'powershell.exe', memoryBytes: 40 * MB, cpuTimeMs: 300 },
      { pid: 401, ppid: 400, name: 'node.exe', memoryBytes: 260 * MB, cpuTimeMs: 3000 },
      // Unclassified child process under main
      { pid: 500, ppid: 100, name: 'ssh.exe', memoryBytes: 20 * MB, cpuTimeMs: 100 },
      // Unrelated system process
      { pid: 800, ppid: 1, name: 'chrome.exe', memoryBytes: 900 * MB, cpuTimeMs: 8000 },
    ];

    const previousCpuSamples = new Map<number, CpuTimeSample>([
      [100, { cpuTimeMs: 1800, at: 1000 }],
      [101, { cpuTimeMs: 3600, at: 1000 }],
      [201, { cpuTimeMs: 10000, at: 1000 }],
    ]);

    const { snapshot, nextCpuSamples } = buildPerformanceSnapshot({
      osProcesses,
      electronMetrics: [
        { pid: 100, type: 'Browser', memoryWorkingSetBytes: 120 * MB, cpuPercent: 0 },
        { pid: 101, type: 'Tab', memoryWorkingSetBytes: 180 * MB, cpuPercent: 0 },
        { pid: 102, type: 'GPU', memoryWorkingSetBytes: 90 * MB, cpuPercent: 0 },
      ],
      mainPid: 100,
      excludedPids: new Set([999]),
      trackedRoots: [
        {
          id: 'acp:t1',
          category: 'aiTools',
          name: 'Backend Refactor',
          subtitle: 'Codex · my-repo',
          engine: 'codex',
          status: 'working',
          pid: 200,
          stopAction: { kind: 'terminal', id: 't1' },
        },
        {
          id: 'chat:c1:a1',
          category: 'aiTools',
          name: '前端助手',
          subtitle: '聊天运行时 · gpt-5',
          engine: 'chat',
          status: 'working',
          pid: 300,
          stopAction: { kind: 'chat', conversationId: 'c1', agentId: 'a1' },
        },
        {
          id: 'terminal:t2',
          category: 'terminals',
          name: 'Dev Server',
          subtitle: 'powershell.exe · my-repo',
          engine: 'terminal',
          status: 'running',
          pid: 400,
          stopAction: { kind: 'terminal', id: 't2' },
        },
      ],
      previousCpuSamples,
      now: 3000, // 2000ms elapsed
      sampleDurationMs: 120,
      platform: 'win32',
      runtimeMode: 'desktop',
      appVersion: '1.0.1',
      cpuCores: 4,
      systemMemory: { totalBytes: 16 * 1024 * MB, freeBytes: 8 * 1024 * MB },
      nodeMemory: { rssBytes: 120 * MB, heapUsedBytes: 40 * MB, heapTotalBytes: 60 * MB, externalBytes: 5 * MB },
    });

    // Excluded sampler & unrelated chrome must not appear
    expect(nextCpuSamples.has(999)).toBe(false);
    expect(snapshot.items.some((item) => item.pid === 999 || item.pid === 800)).toBe(false);

    // YiSpace core: 120 + 180 + 90 = 390 MB (does NOT include Chat's ELECTRON_RUN_AS_NODE pid 300!)
    expect(snapshot.categories.yispace.memoryBytes).toBe(390 * MB);
    expect(snapshot.categories.yispace.processCount).toBe(3);

    // AI Tools: (80+600+50) + (70+330) = 730 + 400 = 1130 MB across 2 instances / 5 processes
    expect(snapshot.categories.aiTools.memoryBytes).toBe(1130 * MB);
    expect(snapshot.categories.aiTools.instanceCount).toBe(2);
    expect(snapshot.categories.aiTools.processCount).toBe(5);

    // Terminals: 40 + 260 = 300 MB across 1 instance / 2 processes
    expect(snapshot.categories.terminals.memoryBytes).toBe(300 * MB);
    expect(snapshot.categories.terminals.instanceCount).toBe(1);
    expect(snapshot.categories.terminals.processCount).toBe(2);

    // Other: ssh.exe 20 MB
    expect(snapshot.categories.other.memoryBytes).toBe(20 * MB);
    expect(snapshot.categories.other.processCount).toBe(1);

    // Total: 390 + 1130 + 300 + 20 = 1840 MB
    expect(snapshot.totalMemoryBytes).toBe(1840 * MB);
    expect(snapshot.totalProcessCount).toBe(11);

    // CPU delta check for pid 201: delta 2000ms over 2000ms * 4 cores = 25.0%
    const codexItem = snapshot.items.find((item) => item.id === 'acp:t1')!;
    expect(codexItem.cpuPercent).toBe(25);
    expect(codexItem.processes.map((p) => p.pid)).toEqual([201, 200, 202]);

    // Engine breakdown
    expect(snapshot.engineBreakdown.map((e) => e.engine)).toEqual(['codex', 'chat']);
    expect(snapshot.engineBreakdown[0].memoryBytes).toBe(730 * MB);
    expect(snapshot.engineBreakdown[1].memoryBytes).toBe(400 * MB);

    // Report formatting
    const report = formatDiagnosticsReport(snapshot, { usedJSHeapSize: 45 * MB, totalJSHeapSize: 80 * MB });
    expect(report).toContain('YiSpace 性能诊断报告');
    expect(report).toContain('Backend Refactor');
    expect(report).toContain('Codex');
    expect(report).toContain('### 其他子进程明细');
    expect(report).toContain('ssh.exe (PID 500)');
    expect(formatBytes(1840 * MB)).toBe('1.80 GB');
  });

  it('invokes Electron app.getAppMetrics with the app receiver and classifies desktop subprocesses under yispace', async () => {
    const rendererChild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const perf = new PerformanceDiagnostics({
      getTerminalProcesses: () => ({ acp: [], terminals: [] }),
      getChatProcesses: () => [],
    });

    try {
      expect(rendererChild.pid).toBeTruthy();
      mockElectronMetrics.splice(
        0,
        mockElectronMetrics.length,
        { pid: process.pid, type: 'Browser', memory: { workingSetSize: 100 * 1024 }, cpu: { percentCPUUsage: 0 } },
        {
          pid: rendererChild.pid!,
          type: 'Tab',
          memory: { workingSetSize: 200 * 1024 },
          cpu: { percentCPUUsage: 0 },
        },
      );
      const snap = await perf.collect();
      expect(snap.runtimeMode).toBe('desktop');
      expect(snap.yispaceProcesses.map((p) => ({ pid: p.pid, role: p.role }))).toEqual(
        expect.arrayContaining([
          { pid: process.pid, role: 'Main' },
          { pid: rendererChild.pid!, role: 'Renderer' },
        ]),
      );
      expect(snap.items.some((item) => item.category === 'other' && item.pid === rendererChild.pid)).toBe(false);
    } finally {
      mockElectronMetrics.length = 0;
      perf.dispose();
      rendererChild.kill();
    }
  }, 15000);

  it('collects real OS process metrics for a live child process and excludes its own sampler', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const perf = new PerformanceDiagnostics({
      getTerminalProcesses: () => ({
        acp: [
          {
            id: 'live-test-1',
            name: 'Live Codex Test',
            engine: 'codex',
            workspace: process.cwd(),
            status: 'working',
            pid: child.pid,
            isSsh: false,
            isRemote: false,
          },
        ],
        terminals: [],
      }),
      getChatProcesses: () => [],
    });

    try {
      expect(child.pid).toBeTruthy();
      const first = await perf.collect();
      const second = await perf.collect();

      expect(first.warning).toBeUndefined();
      expect(second.warning).toBeUndefined();
      expect(second.categories.yispace.memoryBytes).toBeGreaterThan(0);
      expect(second.categories.aiTools.instanceCount).toBe(1);
      expect(second.categories.aiTools.memoryBytes).toBeGreaterThan(0);
      expect(second.engineBreakdown).toHaveLength(1);
      expect(second.engineBreakdown[0].engine).toBe('codex');
      expect(second.items.find((item) => item.id === 'acp:live-test-1')?.pid).toBe(child.pid);
      // Warm second sample should stay responsive
      expect(second.sampleDurationMs).toBeLessThan(4000);
    } finally {
      perf.dispose();
      child.kill();
    }
  }, 15000);
});