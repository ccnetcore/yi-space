export type PerformanceCategoryId = 'yispace' | 'aiTools' | 'terminals' | 'other';

export type PerformanceEngineKind =
  | 'codex'
  | 'claudeCode'
  | 'antigravity'
  | 'chat'
  | 'terminal'
  | 'ssh'
  | 'yispace'
  | 'other';

export type PerformanceItemStatus = 'working' | 'idle' | 'blocked' | 'running' | 'exited';

export type PerformanceStopAction =
  | { kind: 'terminal'; id: string }
  | { kind: 'chat'; conversationId: string; agentId?: string };

export interface PerformanceProcessNode {
  pid: number;
  ppid: number;
  name: string;
  memoryBytes: number;
  privateBytes?: number;
  cpuPercent: number;
  role?: string;
}

export interface PerformanceItem {
  id: string;
  category: PerformanceCategoryId;
  name: string;
  subtitle?: string;
  engine: PerformanceEngineKind;
  status?: PerformanceItemStatus;
  pid: number;
  processCount: number;
  memoryBytes: number;
  cpuPercent: number;
  processes: PerformanceProcessNode[];
  stopAction?: PerformanceStopAction;
}

export interface PerformanceCategorySummary {
  id: PerformanceCategoryId;
  memoryBytes: number;
  cpuPercent: number;
  instanceCount: number;
  processCount: number;
  sharePercent: number;
}

export interface PerformanceEngineSummary {
  engine: PerformanceEngineKind;
  label: string;
  instanceCount: number;
  processCount: number;
  memoryBytes: number;
  cpuPercent: number;
}

export interface RendererMemorySnapshot {
  usedJSHeapSize?: number;
  totalJSHeapSize?: number;
  jsHeapSizeLimit?: number;
}

export interface PerformanceSnapshot {
  collectedAt: number;
  sampleDurationMs: number;
  platform: string;
  runtimeMode: 'desktop' | 'headless';
  appVersion: string;
  cpuCores: number;
  systemMemory: {
    totalBytes: number;
    freeBytes: number;
    usedBytes: number;
  };
  nodeMemory: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
    externalBytes: number;
  };
  totalMemoryBytes: number;
  totalCpuPercent: number;
  totalProcessCount: number;
  categories: Record<PerformanceCategoryId, PerformanceCategorySummary>;
  yispaceProcesses: PerformanceProcessNode[];
  items: PerformanceItem[];
  engineBreakdown: PerformanceEngineSummary[];
  warning?: string;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = index >= 3 ? 2 : index === 2 ? (value >= 100 ? 0 : 1) : 0;
  return `${value.toFixed(digits)} ${units[index]}`;
}

export function formatCpuPercent(cpu: number): string {
  if (!Number.isFinite(cpu) || cpu <= 0) return '0.0%';
  return `${cpu >= 10 ? cpu.toFixed(1) : cpu.toFixed(1)}%`;
}

export function formatDiagnosticsReport(
  snapshot: PerformanceSnapshot,
  rendererMemory?: RendererMemorySnapshot,
): string {
  const { categories, systemMemory, nodeMemory } = snapshot;
  const sysRatio =
    systemMemory.totalBytes > 0
      ? ((snapshot.totalMemoryBytes / systemMemory.totalBytes) * 100).toFixed(1)
      : '0.0';
  const lines: string[] = [
    `## YiSpace 性能诊断报告`,
    ``,
    `- 版本: YiSpace ${snapshot.appVersion} (${snapshot.runtimeMode} / ${snapshot.platform})`,
    `- 采样时间: ${new Date(snapshot.collectedAt).toISOString()} (耗时 ${snapshot.sampleDurationMs} ms)`,
    `- 系统资源: ${snapshot.cpuCores} 核 CPU · 系统内存 ${formatBytes(systemMemory.usedBytes)} / ${formatBytes(systemMemory.totalBytes)}`,
    `- 总占用: ${formatBytes(snapshot.totalMemoryBytes)} (占系统内存 ${sysRatio}%) · CPU ${formatCpuPercent(snapshot.totalCpuPercent)} · ${snapshot.totalProcessCount} 个进程`,
    ``,
    `### 分类占比`,
    `- YiSpace 本体: ${formatBytes(categories.yispace.memoryBytes)} (${categories.yispace.sharePercent.toFixed(1)}%) · CPU ${formatCpuPercent(categories.yispace.cpuPercent)} · ${categories.yispace.processCount} 个进程`,
    `- AI 工具进程: ${formatBytes(categories.aiTools.memoryBytes)} (${categories.aiTools.sharePercent.toFixed(1)}%) · CPU ${formatCpuPercent(categories.aiTools.cpuPercent)} · ${categories.aiTools.instanceCount} 个实例 / ${categories.aiTools.processCount} 个进程`,
    `- 内置终端进程: ${formatBytes(categories.terminals.memoryBytes)} (${categories.terminals.sharePercent.toFixed(1)}%) · CPU ${formatCpuPercent(categories.terminals.cpuPercent)} · ${categories.terminals.instanceCount} 个终端 / ${categories.terminals.processCount} 个进程`,
  ];

  if (categories.other.processCount > 0) {
    lines.push(
      `- 其他子进程: ${formatBytes(categories.other.memoryBytes)} (${categories.other.sharePercent.toFixed(1)}%) · CPU ${formatCpuPercent(categories.other.cpuPercent)} · ${categories.other.processCount} 个进程`,
    );
  }

  if (snapshot.engineBreakdown.length > 0) {
    lines.push(``, `### AI 工具引擎分布`);
    for (const entry of snapshot.engineBreakdown) {
      lines.push(
        `- ${entry.label}: ${formatBytes(entry.memoryBytes)} · CPU ${formatCpuPercent(entry.cpuPercent)} · ${entry.instanceCount} 个实例 / ${entry.processCount} 个进程`,
      );
    }
  }

  lines.push(
    ``,
    `### YiSpace 自身内存`,
    `- 主进程 Node RSS: ${formatBytes(nodeMemory.rssBytes)} · V8 堆: ${formatBytes(nodeMemory.heapUsedBytes)} / ${formatBytes(nodeMemory.heapTotalBytes)}`,
  );
  if (rendererMemory?.usedJSHeapSize) {
    lines.push(
      `- 渲染进程 JS 堆: ${formatBytes(rendererMemory.usedJSHeapSize)} / ${formatBytes(rendererMemory.totalJSHeapSize ?? 0)}`,
    );
  }
  for (const proc of snapshot.yispaceProcesses) {
    lines.push(
      `  - ${proc.role ?? proc.name} (PID ${proc.pid}): ${formatBytes(proc.memoryBytes)} · CPU ${formatCpuPercent(proc.cpuPercent)}`,
    );
  }

  const aiItems = snapshot.items.filter((item) => item.category === 'aiTools');
  if (aiItems.length > 0) {
    lines.push(``, `### 活跃 AI 工具明细`);
    for (const item of aiItems) {
      const sub = item.subtitle ? ` [${item.subtitle}]` : '';
      lines.push(
        `- ${item.name}${sub}: ${formatBytes(item.memoryBytes)} · CPU ${formatCpuPercent(item.cpuPercent)} · ${item.processCount} 个进程 (状态: ${item.status ?? 'running'})`,
      );
    }
  }

  const termItems = snapshot.items.filter((item) => item.category === 'terminals');
  if (termItems.length > 0) {
    lines.push(``, `### 活跃终端明细`);
    for (const item of termItems) {
      lines.push(
        `- ${item.name}: ${formatBytes(item.memoryBytes)} · CPU ${formatCpuPercent(item.cpuPercent)} · ${item.processCount} 个进程`,
      );
    }
  }

  const otherItems = snapshot.items.filter((item) => item.category === 'other');
  if (otherItems.length > 0) {
    lines.push(``, `### 其他子进程明细`);
    for (const item of otherItems) {
      lines.push(
        `- ${item.name} (PID ${item.pid}): ${formatBytes(item.memoryBytes)} · CPU ${formatCpuPercent(item.cpuPercent)} · ${item.processCount} 个进程`,
      );
    }
  }

  if (snapshot.warning) {
    lines.push(``, `> 提示: ${snapshot.warning}`);
  }

  return lines.join('\n');
}