import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Layers,
  Pause,
  Play,
  RefreshCw,
  Square,
  TerminalSquare,
} from 'lucide-react';
import type { Act } from './ui';
import { useI18n } from './i18n';
import type { MessageKey } from '../shared/i18n';
import {
  formatBytes,
  formatCpuPercent,
  formatDiagnosticsReport,
  type PerformanceCategoryId,
  type PerformanceEngineKind,
  type PerformanceItem,
  type PerformanceSnapshot,
  type RendererMemorySnapshot,
} from '../shared/performance-diagnostics';
import './performance-diagnostics.css';

const POLL_INTERVAL_MS = 2500;
const HEAVY_CORE_BYTES = 1024 * 1024 * 1024;

function readRendererMemory(): RendererMemorySnapshot | undefined {
  const perf = performance as Performance & {
    memory?: {
      usedJSHeapSize?: number;
      totalJSHeapSize?: number;
      jsHeapSizeLimit?: number;
    };
  };
  if (!perf.memory) return undefined;
  return {
    usedJSHeapSize: perf.memory.usedJSHeapSize,
    totalJSHeapSize: perf.memory.totalJSHeapSize,
    jsHeapSizeLimit: perf.memory.jsHeapSizeLimit,
  };
}

function engineBadgeText(engine: PerformanceEngineKind): string {
  switch (engine) {
    case 'codex':
      return 'Codex';
    case 'claudeCode':
      return 'Claude Code';
    case 'antigravity':
      return 'Antigravity';
    case 'chat':
      return 'Chat AI';
    case 'ssh':
      return 'SSH';
    case 'terminal':
      return 'Terminal';
    default:
      return engine;
  }
}

export function PerformanceDiagnosticsPanel({ act }: { act: Act }) {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<PerformanceSnapshot | null>(null);
  const [rendererMem, setRendererMem] = useState<RendererMemorySnapshot | undefined>(() => readRendererMemory());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [stoppingIds, setStoppingIds] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);

  const aiSectionRef = useRef<HTMLElement>(null);
  const termSectionRef = useRef<HTMLElement>(null);
  const coreSectionRef = useRef<HTMLElement>(null);
  const otherSectionRef = useRef<HTMLElement>(null);
  const aliveRef = useRef(true);
  const copyTimerRef = useRef<number | undefined>(undefined);

  const fetchSnapshot = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const next = (await window.yispace.call('diagnostics.performance')) as PerformanceSnapshot;
      if (!aliveRef.current) return;
      setSnapshot(next);
      setRendererMem(readRendererMemory());
      setError('');
    } catch (err) {
      if (!aliveRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (aliveRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      void window.yispace.call('diagnostics.performance.stop').catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (paused) {
      void window.yispace.call('diagnostics.performance.stop').catch(() => {});
      return;
    }
    let cancelled = false;
    let timer: number | undefined;
    const loop = async () => {
      await fetchSnapshot(false);
      if (!cancelled) {
        timer = window.setTimeout(() => void loop(), POLL_INTERVAL_MS);
      }
    };
    void loop();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [paused, fetchSnapshot]);

  const toggleExpand = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleStopItem = async (item: PerformanceItem) => {
    if (!item.stopAction || stoppingIds[item.id]) return;
    setStoppingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      if (item.stopAction.kind === 'terminal') {
        await act('terminal.stop', item.stopAction.id);
      } else {
        await act('run.stop', {
          conversationId: item.stopAction.conversationId,
          agentId: item.stopAction.agentId,
        });
      }
      await fetchSnapshot(true);
    } finally {
      if (aliveRef.current) {
        setStoppingIds((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
      }
    }
  };

  const handleCopyReport = async () => {
    if (!snapshot) return;
    const report = formatDiagnosticsReport(snapshot, rendererMem);
    try {
      await navigator.clipboard.writeText(report);
    } catch {
      await act('clipboard.write', report);
    }
    setCopied(true);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
  };

  const scrollToCategory = (cat: PerformanceCategoryId) => {
    const target =
      cat === 'aiTools'
        ? aiSectionRef.current
        : cat === 'terminals'
          ? termSectionRef.current
          : cat === 'yispace'
            ? coreSectionRef.current
            : otherSectionRef.current;
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const aiItems = useMemo(
    () => snapshot?.items.filter((item) => item.category === 'aiTools') ?? [],
    [snapshot],
  );
  const terminalItems = useMemo(
    () => snapshot?.items.filter((item) => item.category === 'terminals') ?? [],
    [snapshot],
  );
  const otherItems = useMemo(
    () => snapshot?.items.filter((item) => item.category === 'other') ?? [],
    [snapshot],
  );

  const verdict = useMemo(() => {
    if (!snapshot) return null;
    const { yispace, aiTools, terminals } = snapshot.categories;
    if (aiTools.instanceCount > 0 && aiTools.sharePercent >= 45) {
      return {
        tone: 'ai' as const,
        text: t('settings.performance.verdict.aiDominant', {
          aiMem: formatBytes(aiTools.memoryBytes),
          share: aiTools.sharePercent.toFixed(0),
          instances: aiTools.instanceCount,
          coreMem: formatBytes(yispace.memoryBytes),
        }),
      };
    }
    if (terminals.instanceCount > 0 && terminals.sharePercent >= 45) {
      return {
        tone: 'term' as const,
        text: t('settings.performance.verdict.terminalDominant', {
          termMem: formatBytes(terminals.memoryBytes),
          share: terminals.sharePercent.toFixed(0),
          instances: terminals.instanceCount,
          coreMem: formatBytes(yispace.memoryBytes),
        }),
      };
    }
    if (yispace.memoryBytes >= HEAVY_CORE_BYTES && yispace.sharePercent >= 60) {
      return {
        tone: 'warn' as const,
        text: t('settings.performance.verdict.yispaceHeavy', {
          coreMem: formatBytes(yispace.memoryBytes),
          share: yispace.sharePercent.toFixed(0),
        }),
      };
    }
    return {
      tone: 'healthy' as const,
      text: t('settings.performance.verdict.healthy', {
        coreMem: formatBytes(yispace.memoryBytes),
        aiMem: formatBytes(aiTools.memoryBytes),
        instances: aiTools.instanceCount,
      }),
    };
  }, [snapshot, t]);

  const roleText = (role?: string, fallback?: string) => {
    if (!role) return fallback ?? '';
    const key = `settings.performance.role.${role}` as MessageKey;
    const translated = t(key);
    return translated === key ? role : translated;
  };

  const statusText = (status?: PerformanceItem['status']) => {
    if (!status) return t('settings.performance.status.running');
    const key = `settings.performance.status.${status}` as MessageKey;
    const translated = t(key);
    return translated === key ? status : translated;
  };

  const renderItemRow = (item: PerformanceItem, totalBytes: number) => {
    const isExpanded = !!expanded[item.id];
    const isStopping = !!stoppingIds[item.id];
    const pct = totalBytes > 0 ? Math.min(100, (item.memoryBytes / totalBytes) * 100) : 0;
    const canExpand = item.processes.length > 0;
    return (
      <div key={item.id} className="perf-row-card">
        <div className="perf-row-main">
          <button
            type="button"
            className="perf-expand-btn"
            disabled={!canExpand}
            aria-label={isExpanded ? t('settings.performance.collapseTree') : t('settings.performance.expandTree')}
            onClick={() => canExpand && toggleExpand(item.id)}
          >
            {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </button>

          <div className="perf-row-info">
            <div className="perf-row-title-line">
              {item.category === 'aiTools' && (
                <span className="perf-badge engine">{engineBadgeText(item.engine)}</span>
              )}
              <span className="perf-row-name" title={item.name}>
                {item.name}
              </span>
              {item.status && (
                <span className={`perf-badge status-${item.status}`}>{statusText(item.status)}</span>
              )}
            </div>
            <div className="perf-row-sub">
              {[
                item.subtitle,
                t('settings.performance.procOnly', { processes: item.processCount }),
                `PID ${item.pid}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>

          <div className="perf-mini-bar-wrap" title={`${pct.toFixed(1)}%`}>
            <div className="perf-mini-bar">
              <div
                className={`perf-mini-bar-fill ${item.category}`}
                style={{ width: `${Math.max(pct, item.memoryBytes > 0 ? 3 : 0)}%` }}
              />
            </div>
            <span className="perf-mini-bar-pct perf-mono">{pct.toFixed(1)}%</span>
          </div>

          <div className="perf-row-metrics">
            <span className="perf-row-mem perf-mono">{formatBytes(item.memoryBytes)}</span>
            <span className="perf-row-cpu perf-mono">CPU {formatCpuPercent(item.cpuPercent)}</span>
          </div>

          {item.stopAction ? (
            <button
              type="button"
              className="perf-stop-btn"
              disabled={isStopping}
              onClick={() => void handleStopItem(item)}
            >
              <Square size={11} />
              <span>{isStopping ? t('settings.performance.stopping') : t('settings.performance.stop')}</span>
            </button>
          ) : (
            <span />
          )}
        </div>

        {isExpanded && item.processes.length > 0 && (
          <div className="perf-tree">
            {item.processes.map((proc) => (
              <div key={proc.pid} className="perf-tree-row">
                <span className="perf-tree-name" title={proc.name}>
                  {proc.name}
                </span>
                <span className="perf-tree-pid perf-mono">PID {proc.pid}</span>
                <span className="perf-tree-mem perf-mono">{formatBytes(proc.memoryBytes)}</span>
                <span className="perf-tree-cpu perf-mono">{formatCpuPercent(proc.cpuPercent)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const categoryCards: PerformanceCategoryId[] = snapshot?.categories.other.processCount
    ? ['yispace', 'aiTools', 'terminals', 'other']
    : ['yispace', 'aiTools', 'terminals'];

  const sysPercent =
    snapshot && snapshot.systemMemory.totalBytes > 0
      ? ((snapshot.totalMemoryBytes / snapshot.systemMemory.totalBytes) * 100).toFixed(1)
      : '0.0';

  return (
    <section className="perf-panel">
      <div className="perf-header">
        <div className="perf-header-title">
          <h2>{t('settings.performance.title')}</h2>
          <p>{t('settings.performance.subtitle')}</p>
        </div>
        <div className="perf-toolbar">
          <span className={`perf-live-pill${paused ? ' paused' : ''}`}>
            <span className="perf-live-dot" aria-hidden="true" />
            {paused ? t('settings.performance.paused') : t('settings.performance.live')}
          </span>
          <button type="button" className="perf-btn" onClick={() => setPaused((p) => !p)}>
            {paused ? <Play size={13} /> : <Pause size={13} />}
            <span>{paused ? t('settings.performance.resume') : t('settings.performance.pause')}</span>
          </button>
          <button
            type="button"
            className="perf-btn"
            disabled={refreshing}
            onClick={() => void fetchSnapshot(true)}
          >
            <RefreshCw size={13} className={refreshing ? 'perf-spin' : undefined} />
            <span>{t('settings.performance.refresh')}</span>
          </button>
          <button
            type="button"
            className={`perf-btn${copied ? ' copied' : ''}`}
            disabled={!snapshot}
            onClick={() => void handleCopyReport()}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? t('settings.performance.copied') : t('settings.performance.copyReport')}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="perf-warning" role="alert">
          {error}
        </div>
      )}

      {loading && !snapshot ? (
        <div className="perf-loading">
          <RefreshCw size={16} className="perf-spin" />
          <span>{t('settings.performance.loading')}</span>
        </div>
      ) : (
        snapshot && (
          <>
            {verdict && (
              <div className={`perf-verdict ${verdict.tone}`}>
                {verdict.tone === 'ai' ? (
                  <Bot size={16} />
                ) : verdict.tone === 'term' ? (
                  <TerminalSquare size={16} />
                ) : verdict.tone === 'warn' ? (
                  <AlertTriangle size={16} />
                ) : (
                  <CheckCircle2 size={16} />
                )}
                <span>{verdict.text}</span>
              </div>
            )}

            {snapshot.warning && <div className="perf-warning">{snapshot.warning}</div>}

            {/* Overview Attribution Card */}
            <div className="perf-overview-card">
              <div className="perf-kpi-row">
                <div className="perf-kpi">
                  <span className="perf-kpi-label">{t('settings.performance.totalMemory')}</span>
                  <span className="perf-kpi-value perf-mono">{formatBytes(snapshot.totalMemoryBytes)}</span>
                  <span className="perf-kpi-sub">
                    {t('settings.performance.systemMemoryOf', {
                      total: formatBytes(snapshot.systemMemory.totalBytes),
                      percent: sysPercent,
                    })}
                  </span>
                </div>
                <div className="perf-kpi">
                  <span className="perf-kpi-label">{t('settings.performance.totalCpu')}</span>
                  <span className="perf-kpi-value perf-mono">{formatCpuPercent(snapshot.totalCpuPercent)}</span>
                  <span className="perf-kpi-sub">
                    {t('settings.performance.coresCount', {
                      cores: snapshot.cpuCores,
                      ms: snapshot.sampleDurationMs,
                    })}
                  </span>
                </div>
                <div className="perf-kpi">
                  <span className="perf-kpi-label">{t('settings.performance.processCount')}</span>
                  <span className="perf-kpi-value perf-mono">{snapshot.totalProcessCount}</span>
                  <span className="perf-kpi-sub">
                    {t('settings.performance.cat.yispace')} {snapshot.categories.yispace.processCount} ·{' '}
                    {t('settings.performance.cat.aiTools')} {snapshot.categories.aiTools.processCount}
                  </span>
                </div>
              </div>

              {/* Stacked Proportion Bar */}
              <div className="perf-stack-bar" role="img" aria-label={t('settings.performance.totalMemory')}>
                {categoryCards.map((catId) => {
                  const cat = snapshot.categories[catId];
                  if (cat.memoryBytes <= 0) return null;
                  return (
                    <div
                      key={catId}
                      className={`perf-stack-seg ${catId}`}
                      style={{ width: `${Math.max(cat.sharePercent, 1.5)}%` }}
                      title={`${t(`settings.performance.cat.${catId}` as MessageKey)}: ${formatBytes(cat.memoryBytes)} (${cat.sharePercent.toFixed(1)}%)`}
                    />
                  );
                })}
              </div>

              {/* Category Breakdown Cards */}
              <div className="perf-cat-grid">
                {categoryCards.map((catId) => {
                  const cat = snapshot.categories[catId];
                  const detailText =
                    catId === 'yispace'
                      ? t('settings.performance.procOnly', { processes: cat.processCount })
                      : t('settings.performance.instanceAndProc', {
                          instances: cat.instanceCount,
                          processes: cat.processCount,
                        });
                  return (
                    <button
                      key={catId}
                      type="button"
                      className="perf-cat-card"
                      onClick={() => scrollToCategory(catId)}
                    >
                      <div className="perf-cat-head">
                        <span className="perf-cat-name">
                          <span className={`perf-cat-dot ${catId}`} aria-hidden="true" />
                          {t(`settings.performance.cat.${catId}` as MessageKey)}
                        </span>
                        <span className="perf-cat-share perf-mono">{cat.sharePercent.toFixed(1)}%</span>
                      </div>
                      <div className="perf-cat-mem perf-mono">{formatBytes(cat.memoryBytes)}</div>
                      <div className="perf-cat-meta">
                        <span>{detailText}</span>
                        <span className="perf-mono">CPU {formatCpuPercent(cat.cpuPercent)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* AI Engine Distribution */}
              {snapshot.engineBreakdown.length > 0 && (
                <div className="perf-engine-box">
                  <span className="perf-engine-label">{t('settings.performance.engineDistribution')}</span>
                  <div className="perf-engine-pills">
                    {snapshot.engineBreakdown.map((entry) => (
                      <div key={entry.engine} className="perf-engine-pill">
                        <strong>{entry.label}</strong>
                        <span className="perf-mono">{formatBytes(entry.memoryBytes)}</span>
                        <span>
                          {t('settings.performance.instanceAndProc', {
                            instances: entry.instanceCount,
                            processes: entry.processCount,
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Active AI Tool Processes */}
            <section ref={aiSectionRef} className="perf-section">
              <div className="perf-section-head">
                <span className="perf-section-title">
                  <span className="perf-cat-dot aiTools" aria-hidden="true" />
                  {t('settings.performance.section.aiTools')}
                </span>
                <div className="perf-section-right">
                  <span className="perf-chip perf-mono">
                    {formatBytes(snapshot.categories.aiTools.memoryBytes)}
                  </span>
                  <span className="perf-chip">
                    {t('settings.performance.instanceAndProc', {
                      instances: snapshot.categories.aiTools.instanceCount,
                      processes: snapshot.categories.aiTools.processCount,
                    })}
                  </span>
                </div>
              </div>
              {aiItems.length > 0 ? (
                <div className="perf-list">
                  {aiItems.map((item) => renderItemRow(item, snapshot.totalMemoryBytes))}
                </div>
              ) : (
                <div className="perf-empty">{t('settings.performance.empty.aiTools')}</div>
              )}
            </section>

            {/* Active Terminal Processes */}
            <section ref={termSectionRef} className="perf-section">
              <div className="perf-section-head">
                <span className="perf-section-title">
                  <span className="perf-cat-dot terminals" aria-hidden="true" />
                  {t('settings.performance.section.terminals')}
                </span>
                <div className="perf-section-right">
                  <span className="perf-chip perf-mono">
                    {formatBytes(snapshot.categories.terminals.memoryBytes)}
                  </span>
                  <span className="perf-chip">
                    {t('settings.performance.instanceAndProc', {
                      instances: snapshot.categories.terminals.instanceCount,
                      processes: snapshot.categories.terminals.processCount,
                    })}
                  </span>
                </div>
              </div>
              {terminalItems.length > 0 ? (
                <div className="perf-list">
                  {terminalItems.map((item) => renderItemRow(item, snapshot.totalMemoryBytes))}
                </div>
              ) : (
                <div className="perf-empty">{t('settings.performance.empty.terminals')}</div>
              )}
            </section>

            {/* YiSpace Core Processes */}
            {(() => {
              const primaryRendererPid = snapshot.yispaceProcesses.find(
                (p) => p.role === 'Renderer',
              )?.pid;
              return (
                <section ref={coreSectionRef} className="perf-section">
                  <div className="perf-section-head">
                    <span className="perf-section-title">
                      <span className="perf-cat-dot yispace" aria-hidden="true" />
                      {t('settings.performance.section.yispace')}
                    </span>
                    <div className="perf-section-right">
                      <span className="perf-chip perf-mono">
                        {formatBytes(snapshot.categories.yispace.memoryBytes)}
                      </span>
                      <span className="perf-chip">
                        {t('settings.performance.procOnly', {
                          processes: snapshot.categories.yispace.processCount,
                        })}
                      </span>
                      {primaryRendererPid === undefined && rendererMem?.usedJSHeapSize ? (
                        <span className="perf-chip perf-mono">
                          {t('settings.performance.rendererHeap', {
                            used: formatBytes(rendererMem.usedJSHeapSize),
                          })}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="perf-list">
                    {snapshot.yispaceProcesses.map((proc) => {
                      const pct =
                        snapshot.totalMemoryBytes > 0
                          ? Math.min(100, (proc.memoryBytes / snapshot.totalMemoryBytes) * 100)
                          : 0;
                      const isMainProcess = proc.role === 'Main' || proc.role === 'Headless';
                      const isPrimaryRenderer =
                        primaryRendererPid !== undefined && proc.pid === primaryRendererPid;
                      let heapBadge: string | null = null;
                      if (isMainProcess) {
                        heapBadge = t('settings.performance.inProcessHeapTotal', {
                          used: formatBytes(snapshot.nodeMemory.heapUsedBytes),
                          total: formatBytes(snapshot.nodeMemory.heapTotalBytes),
                        });
                      } else if (isPrimaryRenderer && rendererMem?.usedJSHeapSize) {
                        heapBadge = rendererMem.totalJSHeapSize
                          ? t('settings.performance.inProcessHeapTotal', {
                              used: formatBytes(rendererMem.usedJSHeapSize),
                              total: formatBytes(rendererMem.totalJSHeapSize),
                            })
                          : t('settings.performance.inProcessHeap', {
                              used: formatBytes(rendererMem.usedJSHeapSize),
                            });
                      }
                      return (
                        <div key={proc.pid} className="perf-core-row">
                          <div className="perf-row-info">
                            <div className="perf-row-title-line">
                              <span className="perf-row-name">{roleText(proc.role, proc.name)}</span>
                              {heapBadge && (
                                <span
                                  className="perf-badge heap perf-mono"
                                  title={t('settings.performance.inProcessHeapHint')}
                                >
                                  {heapBadge}
                                </span>
                              )}
                            </div>
                            <div className="perf-row-sub perf-mono">
                              {proc.name} · PID {proc.pid}
                            </div>
                          </div>
                          <div className="perf-mini-bar-wrap" title={`${pct.toFixed(1)}%`}>
                            <div className="perf-mini-bar">
                              <div
                                className="perf-mini-bar-fill yispace"
                                style={{ width: `${Math.max(pct, proc.memoryBytes > 0 ? 3 : 0)}%` }}
                              />
                            </div>
                            <span className="perf-mini-bar-pct perf-mono">{pct.toFixed(1)}%</span>
                          </div>
                          <div className="perf-row-metrics">
                            <span className="perf-row-mem perf-mono">{formatBytes(proc.memoryBytes)}</span>
                            <span className="perf-row-cpu perf-mono">
                              CPU {formatCpuPercent(proc.cpuPercent)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })()}

            {/* Other Child Processes (only shown if any exist) */}
            {otherItems.length > 0 && (
              <section ref={otherSectionRef} className="perf-section">
                <div className="perf-section-head">
                  <span className="perf-section-title">
                    <Layers size={14} aria-hidden="true" />
                    {t('settings.performance.section.other')}
                  </span>
                  <div className="perf-section-right">
                    <span className="perf-chip perf-mono">
                      {formatBytes(snapshot.categories.other.memoryBytes)}
                    </span>
                    <span className="perf-chip">
                      {t('settings.performance.procOnly', {
                        processes: snapshot.categories.other.processCount,
                      })}
                    </span>
                  </div>
                </div>
                <div className="perf-list">
                  {otherItems.map((item) => renderItemRow(item, snapshot.totalMemoryBytes))}
                </div>
              </section>
            )}

            <p className="perf-footnote">
              <Activity size={12} style={{ verticalAlign: '-2px', marginRight: 5 }} aria-hidden="true" />
              {t('settings.performance.note')}
            </p>
          </>
        )
      )}
    </section>
  );
}