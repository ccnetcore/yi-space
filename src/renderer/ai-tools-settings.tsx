import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
} from 'lucide-react';
import type { Settings } from '../shared/types';
import type { AcpEnvironment } from '../shared/workbench';
import {
  antigravityInstallUrl,
  engineIds,
  MAX_ACP_MODEL_ID_LENGTH,
  workEngines,
  workInstallArgs,
  type WorkEngine,
} from '../shared/work-engines';
import { EngineMark } from './codex-mark';
import { InstallProgress, ManualInstall, type Installation } from './cli-install';
import { ReasoningSelect } from './reasoning-select';
import type { Act } from './ui';
import './ai-tools-settings.css';

type ToolPart = 'cli' | 'adapter';
type ToolAction = 'install' | 'upgrade';

interface ActiveToolJob extends Installation {
  engine: WorkEngine;
  part: ToolPart;
  action: ToolAction;
}

const toolDescriptions: Record<WorkEngine, string> = {
  codex: 'OpenAI 官方命令行编程工具，支持终端与桌面端 ACP 双模式',
  claudeCode: 'Anthropic 官方命令行编程工具，支持终端与桌面端 ACP 双模式',
  antigravity: 'Google Antigravity 命令行工具，内置原生 ACP 协议支持',
};

function formatVersion(version?: string) {
  if (!version) return '';
  return version.startsWith('v') ? version : `v${version}`;
}

function cliLabel(engine: WorkEngine) {
  const name = workEngines[engine].name;
  return name.endsWith('CLI') ? name : `${name} CLI`;
}

type AcpWrite = { value: string | boolean; done: Promise<boolean> };
const pendingWrites = new Map<string, AcpWrite>();

function useAcpField<Value extends string | boolean>(
  key: string,
  saved: Value,
  persist: (value: Value) => Promise<boolean>,
) {
  const [pending, setPending] = useState(() => pendingWrites.get(key));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!pending) return;
    let active = true;
    void pending.done.then((ok) => {
      if (!active) return;
      if (!ok || pending.value === saved) setPending((current) => (current === pending ? undefined : current));
      if (!ok) setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [pending, saved]);

  function update(value: Value) {
    const previous = pendingWrites.get(key);
    const done = previous ? previous.done.then(() => persist(value)) : persist(value);
    const write = { value, done };
    pendingWrites.set(key, write);
    setPending(write);
    setFailed(false);
    void done.then(() => {
      if (pendingWrites.get(key) === write) pendingWrites.delete(key);
    });
  }

  return { value: (pending?.value ?? saved) as Value, update, failed };
}

interface AiToolsProps {
  hostId: string;
  settings: Pick<Settings, 'acpAutoTitle' | 'desktopAcpDefaults'>;
  act: Act;
}

function EngineDefaults({ hostId, engine, settings, act }: AiToolsProps & { engine: WorkEngine }) {
  const name = workEngines[engine].name;
  const defaults = settings.desktopAcpDefaults?.[engine];
  const model = useAcpField(`${hostId}:${engine}:model`, defaults?.model ?? 'default', (model) =>
    act('settings.acp.update', { engine, model }),
  );
  const effort = useAcpField(
    `${hostId}:${engine}:effort`,
    defaults?.reasoningEffort ?? 'default',
    (reasoningEffort) => act('settings.acp.update', { engine, reasoningEffort }),
  );
  const [draft, setDraft] = useState<string>();
  const timer = useRef<number>(undefined);
  const commit = useRef<() => void>(undefined);
  const invalid = draft !== undefined && draft.trim().length > MAX_ACP_MODEL_ID_LENGTH;

  useEffect(() => () => commit.current?.(), []);

  function editModel(raw: string, composing: boolean) {
    setDraft(raw);
    window.clearTimeout(timer.current);
    const next = raw.trim() || 'default';
    commit.current = () => {
      window.clearTimeout(timer.current);
      commit.current = undefined;
      if (next.length <= MAX_ACP_MODEL_ID_LENGTH && next !== model.value) model.update(next);
    };
    if (!composing) timer.current = window.setTimeout(commit.current, 400);
  }

  return (
    <div className="ai-tool-defaults">
      <div className="ai-tool-defaults-grid">
        <label className="ai-tool-field">
          <span>默认模型 ID</span>
          <input
            aria-label={`${name}默认模型 ID`}
            aria-invalid={invalid}
            value={draft ?? model.value}
            placeholder="default"
            onChange={(event) => editModel(event.target.value, (event.nativeEvent as InputEvent).isComposing)}
            onCompositionStart={() => window.clearTimeout(timer.current)}
            onCompositionEnd={(event) => editModel(event.currentTarget.value, false)}
            onBlur={() => {
              commit.current?.();
              if (!invalid) setDraft(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur();
            }}
          />
          {invalid ? (
            <small className="ai-tool-part-error" role="alert">模型 ID 不能超过 1024 个字符</small>
          ) : model.failed && (
            <small className="ai-tool-part-error" role="alert">保存失败，请重试</small>
          )}
        </label>
        <div className="ai-tool-field">
          <span>默认思考等级</span>
          <ReasoningSelect label={`${name}默认思考等级`} value={effort.value} onChange={effort.update} />
          {effort.failed && <small className="ai-tool-part-error" role="alert">保存失败，请重试</small>}
        </div>
      </div>
    </div>
  );
}

export function AiToolsSettings({ hostId, settings, act }: AiToolsProps) {
  const autoTitle = useAcpField(`${hostId}:autoTitle`, settings.acpAutoTitle ?? true, (acpAutoTitle) =>
    act('settings.acp.update', { acpAutoTitle }),
  );
  const [envs, setEnvs] = useState<Partial<Record<WorkEngine, AcpEnvironment>>>({});
  const [checking, setChecking] = useState(true);
  const [checkError, setCheckError] = useState('');
  const [activeJob, setActiveJob] = useState<ActiveToolJob>();
  const [jobError, setJobError] = useState<{ engine: WorkEngine; part: ToolPart; message: string }>();
  const clearTimer = useRef<number | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (clearTimer.current) window.clearTimeout(clearTimer.current);
    };
  }, []);

  const refreshAll = useCallback(async () => {
    setChecking(true);
    setCheckError('');
    try {
      let result: Record<WorkEngine, AcpEnvironment>;
      try {
        result = await window.yispace.call<Record<WorkEngine, AcpEnvironment>>('terminal.acp.checkAll');
      } catch {
        const entries = await Promise.all(
          engineIds.map(async (engine) => [
            engine,
            await window.yispace.call<AcpEnvironment>('terminal.acp.check', engine),
          ] as const),
        );
        result = Object.fromEntries(entries) as Record<WorkEngine, AcpEnvironment>;
      }
      if (mounted.current) setEnvs(result);
    } catch (error) {
      if (mounted.current) setCheckError(error instanceof Error ? error.message : String(error));
    } finally {
      if (mounted.current) setChecking(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const busy = checking || Boolean(activeJob && !activeJob.complete);

  async function runToolAction(engine: WorkEngine, part: ToolPart, action: ToolAction) {
    if (busy) return;
    if (clearTimer.current) {
      window.clearTimeout(clearTimer.current);
      clearTimer.current = undefined;
    }
    setJobError(undefined);
    const startedAt = performance.now();
    setActiveJob({ engine, part, action, startedAt, complete: false });
    try {
      const next = await window.yispace.call<AcpEnvironment>('terminal.acp.install', {
        engine,
        part,
        upgrade: action === 'upgrade',
      });
      if (!mounted.current) return;
      setEnvs((prev) => ({ ...prev, [engine]: next }));
      if (action === 'install' && !next[part]) {
        setActiveJob(undefined);
        setJobError({
          engine,
          part,
          message: '安装已结束，仍未检测到可运行的命令。请检查 PATH 或使用手动命令后重新检测。',
        });
        return;
      }
      setActiveJob({ engine, part, action, startedAt, complete: true });
      clearTimer.current = window.setTimeout(() => {
        if (mounted.current) {
          setActiveJob((curr) =>
            curr && curr.engine === engine && curr.part === part && curr.complete ? undefined : curr,
          );
        }
      }, 3000);
    } catch (error) {
      if (!mounted.current) return;
      setActiveJob(undefined);
      setJobError({
        engine,
        part,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const inspectedCount = engineIds.filter((engine) => envs[engine]).length;
  const readyCount = engineIds.filter((engine) => envs[engine]?.cli && envs[engine]?.adapter).length;
  const npmMissing = inspectedCount > 0 && engineIds.some((engine) => workEngines[engine].cliPackage && envs[engine] && !envs[engine]!.npm);

  return (
    <div className="ai-tools-pane">
      <div className="ai-tools-head">
        <div className="ai-tools-head-copy">
          <h2 className="settings-page-title">AI 工具管理</h2>
          <p className="ai-tools-subtitle">
            查看本机 AI 命令行工具与 ACP 协议插件的安装状态、版本号，一键安装或升级，并配置新建 ACP 会话默认值。
          </p>
        </div>
        <div className="ai-tools-head-actions">
          <span className={`ai-tools-summary-pill ${!checking && readyCount === engineIds.length ? 'all-ready' : ''}`}>
            {checking && inspectedCount === 0 ? '正在检测…' : `${readyCount} / ${engineIds.length} 已就绪`}
          </span>
          <button
            type="button"
            className="settings-subtle-btn"
            disabled={busy}
            onClick={() => void refreshAll()}
          >
            <RefreshCw size={14} className={checking ? 'ai-tools-spin' : ''} aria-hidden="true" />
            {checking ? '检测中…' : '重新检测'}
          </button>
        </div>
      </div>

      <div className="settings-row">
        <div className="settings-row-info">
          <div className="settings-row-label" id="acp-auto-title-label">自动命名 ACP 会话</div>
          <p className="settings-row-desc" id="acp-auto-title-desc">
            先用首条消息的前 20 个字命名，收到工具生成的标题后自动更新。手动改名后不再覆盖。
          </p>
          {autoTitle.failed && <small className="ai-tool-part-error" role="alert">保存失败，请重试</small>}
        </div>
        <button
          type="button"
          role="switch"
          aria-labelledby="acp-auto-title-label"
          aria-describedby="acp-auto-title-desc"
          aria-checked={autoTitle.value}
          className={`wechat-switch ${autoTitle.value ? 'on' : ''}`}
          onClick={() => autoTitle.update(!autoTitle.value)}
        >
          <span className="wechat-switch-thumb" />
        </button>
      </div>

      {checkError && (
        <div className="ai-tools-banner error" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>环境检测失败：{checkError}</span>
        </div>
      )}

      {npmMissing && (
        <div className="ai-tools-banner warn" role="status">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>未检测到 npm，Codex 与 Claude Code 的自动安装和升级需要 Node.js LTS（包含 npm）。</span>
          <button
            type="button"
            className="settings-subtle-btn ai-tools-banner-btn"
            onClick={() => void act('link.open', 'https://nodejs.org/en/download')}
          >
            <ExternalLink size={13} aria-hidden="true" />
            下载 Node.js
          </button>
        </div>
      )}

      <div className="ai-tools-list">
        {engineIds.map((engine) => {
          const tool = workEngines[engine];
          const env = envs[engine];
          const isNative = tool.protocol === 'native';
          const isDetectingCard = checking && !env;
          const overallState = isDetectingCard
            ? 'checking'
            : env?.cli && env?.adapter
              ? 'ready'
              : env?.cli || env?.adapter
                ? 'partial'
                : 'missing';

          const cliJob = activeJob?.engine === engine && activeJob.part === 'cli' ? activeJob : undefined;
          const adapterJob = activeJob?.engine === engine && activeJob.part === 'adapter' ? activeJob : undefined;
          const cliError = jobError?.engine === engine && jobError.part === 'cli' ? jobError.message : '';
          const adapterError = jobError?.engine === engine && jobError.part === 'adapter' ? jobError.message : '';

          const cliInstallArgs = workInstallArgs(engine, 'cli', Boolean(env?.cli));
          const adapterInstallArgs = workInstallArgs(engine, 'adapter', Boolean(env?.adapter));

          return (
            <section className={`ai-tool-card state-${overallState}`} key={engine} aria-label={tool.name}>
              <header className="ai-tool-card-head">
                <div className="ai-tool-identity">
                  <div className={`ai-tool-logo engine-${engine}`} aria-hidden="true">
                    <EngineMark engine={engine} size={22} />
                  </div>
                  <div className="ai-tool-title-group">
                    <div className="ai-tool-title-row">
                      <h3>{tool.name}</h3>
                      <code className="ai-tool-cmd">{tool.command}</code>
                    </div>
                    <p className="ai-tool-desc">{toolDescriptions[engine]}</p>
                  </div>
                </div>
                <span className={`ai-tool-overall-pill ${overallState}`}>
                  {overallState === 'checking' ? (
                    <>
                      <LoaderCircle size={12} className="ai-tools-spin" aria-hidden="true" />
                      检测中
                    </>
                  ) : overallState === 'ready' ? (
                    <>
                      <span className="ai-tool-dot" aria-hidden="true" />
                      已就绪
                    </>
                  ) : overallState === 'partial' ? (
                    <>
                      <span className="ai-tool-dot" aria-hidden="true" />
                      待完善
                    </>
                  ) : (
                    <>
                      <span className="ai-tool-dot" aria-hidden="true" />
                      未安装
                    </>
                  )}
                </span>
              </header>

              <div className="ai-tool-parts">
                {/* CLI row */}
                <div className="ai-tool-part">
                  <div className="ai-tool-part-main">
                    <div className="ai-tool-part-info">
                      <div className="ai-tool-part-title">
                        <strong>{cliLabel(engine)}</strong>
                        <span className="ai-tool-part-tag">命令行工具</span>
                        {tool.cliPackage && <code className="ai-tool-pkg">{tool.cliPackage}</code>}
                      </div>
                      <div className="ai-tool-part-status">
                        {isDetectingCard ? (
                          <span className="ai-tool-status-badge checking">检测中…</span>
                        ) : env?.cli ? (
                          <>
                            <span className="ai-tool-status-badge installed">
                              <CheckCircle2 size={12} aria-hidden="true" />
                              已安装
                            </span>
                            {env.cliVersion && (
                              <code className="ai-tool-version" title={env.cliPath || `${tool.command} ${tool.cliVersionArgs.join(' ')}`}>
                                {formatVersion(env.cliVersion)}
                              </code>
                            )}
                          </>
                        ) : (
                          <span className="ai-tool-status-badge missing">未安装</span>
                        )}
                      </div>
                    </div>

                    <div className="ai-tool-part-actions">
                      {isNative ? (
                        env?.cli ? (
                          <>
                            <button
                              type="button"
                              className="settings-subtle-btn ai-tool-action-btn"
                              disabled={busy}
                              onClick={() => void runToolAction(engine, 'cli', 'upgrade')}
                            >
                              <ArrowUpCircle size={14} aria-hidden="true" />
                              {cliJob && !cliJob.complete ? '升级中…' : '升级'}
                            </button>
                            <button
                              type="button"
                              className="settings-subtle-btn ai-tool-link-btn"
                              title="打开 Antigravity CLI 官方文档"
                              onClick={() => void act('link.open', antigravityInstallUrl)}
                            >
                              <ExternalLink size={13} aria-hidden="true" />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="host-accent-btn ai-tool-action-btn"
                            disabled={isDetectingCard}
                            onClick={() => void act('link.open', antigravityInstallUrl)}
                          >
                            <ExternalLink size={14} aria-hidden="true" />
                            安装指南
                          </button>
                        )
                      ) : env?.cli ? (
                        <button
                          type="button"
                          className="settings-subtle-btn ai-tool-action-btn"
                          disabled={busy || !env.npm}
                          onClick={() => void runToolAction(engine, 'cli', 'upgrade')}
                        >
                          <ArrowUpCircle size={14} aria-hidden="true" />
                          {cliJob && !cliJob.complete ? '升级中…' : '升级'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="host-accent-btn ai-tool-action-btn"
                          disabled={busy || !env?.npm}
                          onClick={() => void runToolAction(engine, 'cli', 'install')}
                        >
                          <Download size={14} aria-hidden="true" />
                          {cliJob && !cliJob.complete ? '安装中…' : '安装'}
                        </button>
                      )}
                    </div>
                  </div>

                  {cliJob && (
                    <div className="ai-tool-progress-wrap">
                      <InstallProgress
                        installation={cliJob}
                        label={`${cliLabel(engine)} `}
                        action={cliJob.action}
                      />
                    </div>
                  )}

                  {cliError && (
                    <p className="ai-tool-part-error" role="alert">
                      {cliError}
                    </p>
                  )}

                  {!isNative && env && (!env.cli || cliError) && cliInstallArgs && (!cliJob || cliJob.complete) && (
                    <div className="ai-tool-manual-wrap">
                      <ManualInstall
                        args={cliInstallArgs}
                        failed={Boolean(cliError)}
                        title={env.cli ? '手动升级命令' : '手动安装命令'}
                      />
                    </div>
                  )}
                </div>

                {/* ACP adapter row */}
                <div className="ai-tool-part">
                  <div className="ai-tool-part-main">
                    <div className="ai-tool-part-info">
                      <div className="ai-tool-part-title">
                        <strong>{isNative ? '内置 ACP 支持' : tool.adapter}</strong>
                        <span className="ai-tool-part-tag">ACP 插件</span>
                        {tool.adapterPackage ? (
                          <code className="ai-tool-pkg">{tool.adapterPackage}</code>
                        ) : (
                          <code className="ai-tool-pkg">agy acp</code>
                        )}
                      </div>
                      <div className="ai-tool-part-status">
                        {isDetectingCard ? (
                          <span className="ai-tool-status-badge checking">检测中…</span>
                        ) : env?.adapter ? (
                          <>
                            <span className="ai-tool-status-badge installed">
                              <CheckCircle2 size={12} aria-hidden="true" />
                              {isNative ? '已内置' : '已安装'}
                            </span>
                            {env.adapterVersion && (
                              <code
                                className="ai-tool-version"
                                title={env.adapterPath || `${tool.adapter} --version`}
                              >
                                {formatVersion(env.adapterVersion)}
                              </code>
                            )}
                          </>
                        ) : isNative ? (
                          <span className={`ai-tool-status-badge ${env?.cli ? 'warn' : 'missing'}`}>
                            {env?.cli ? '当前版本不支持 ACP，请升级 agy' : '随 Antigravity CLI 一同提供'}
                          </span>
                        ) : (
                          <span className="ai-tool-status-badge missing">未安装 · 桌面端 ACP 模式所需</span>
                        )}
                      </div>
                    </div>

                    <div className="ai-tool-part-actions">
                      {isNative ? (
                        <span className="ai-tool-builtin-note">
                          {env?.adapter ? '无需单独安装' : env?.cli ? '通过 CLI 升级' : '原生内置'}
                        </span>
                      ) : env?.adapter ? (
                        <button
                          type="button"
                          className="settings-subtle-btn ai-tool-action-btn"
                          disabled={busy || !env.npm}
                          onClick={() => void runToolAction(engine, 'adapter', 'upgrade')}
                        >
                          <ArrowUpCircle size={14} aria-hidden="true" />
                          {adapterJob && !adapterJob.complete ? '升级中…' : '升级'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="host-accent-btn ai-tool-action-btn"
                          disabled={busy || !env?.npm}
                          onClick={() => void runToolAction(engine, 'adapter', 'install')}
                        >
                          <Download size={14} aria-hidden="true" />
                          {adapterJob && !adapterJob.complete ? '安装中…' : '安装'}
                        </button>
                      )}
                    </div>
                  </div>

                  {adapterJob && (
                    <div className="ai-tool-progress-wrap">
                      <InstallProgress
                        installation={adapterJob}
                        label={`${tool.adapter} `}
                        action={adapterJob.action}
                      />
                    </div>
                  )}

                  {adapterError && (
                    <p className="ai-tool-part-error" role="alert">
                      {adapterError}
                    </p>
                  )}

                  {!isNative && env && (!env.adapter || adapterError) && adapterInstallArgs && (!adapterJob || adapterJob.complete) && (
                    <div className="ai-tool-manual-wrap">
                      <ManualInstall
                        args={adapterInstallArgs}
                        failed={Boolean(adapterError)}
                        title={env.adapter ? '手动升级命令' : '手动安装命令'}
                      />
                    </div>
                  )}
                </div>
              </div>

              <EngineDefaults hostId={hostId} engine={engine} settings={settings} act={act} />
            </section>
          );
        })}
      </div>

      <span className="settings-hint-text">
        默认配置自动保存，仅用于新建的 ACP 会话。模型 ID 留空或填写 default 表示跟随工具自身默认值。
      </span>
    </div>
  );
}
