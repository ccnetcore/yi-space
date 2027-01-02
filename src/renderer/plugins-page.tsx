import { useEffect, useState } from 'react';
import { Check, Circle, ChevronRight, Lock } from 'lucide-react';
import {
  chromeModeLabel,
  defaultChromeSettings,
  defaultGitLabSettings,
  defaultMailSettings,
  gitlabAccessLabel,
  isBuiltinMcp,
  type ChromeSettings,
  type GitLabSettings,
  type Plugin,
} from '../shared/plugins';
import { Modal, type Act } from './ui';
import { PluginLogo } from './plugin-logo';
import { PluginSwitch } from './plugin-switch';
import { InstallProgress, ManualInstall, type Installation } from './cli-install';
import { CopyButton } from './copy-button';
import './plugins.css';
import { NativeManager } from './native-manager';
import type { TerminalProject } from '../shared/workbench';
import { capabilityLabels, type CapabilityKind } from '../shared/capabilities';
import { CapabilityTabIcon } from './capability-picker';

interface PluginDetailData {
  id: string;
  name: string;
  builtin: boolean;
  summary: string;
  protocol: string;
  endpoint?: string;
  scopeNote: string;
  instructions: string;
}

const builtinSummary: Record<string, string> = {
  'qq-mail': '通过 IMAP / SMTP 读取、搜索、发送和处理 QQ 邮箱邮件。',
  tmeet: '通过腾讯会议 CLI 管理会议、录制、参会人与会议纪要。',
  'tencent-docs': '通过腾讯文档官方 MCP 搜索、阅读、创建和编辑在线文档。',
  'github-mcp': 'GitHub 官方远程 MCP，提供仓库、Issue、PR 等全部工具集。',
  'gitlab-mcp': '自托管 GitLab 源码、feature 分支、提交与合并请求，默认只读。',
  'chrome-mcp': 'Google Chrome 官方 DevTools MCP，支持操作网页、截图、Console 与网络调试。',
};

function ChromeSetup({
  plugin,
  busy,
  submit,
}: {
  plugin: Plugin;
  busy: boolean;
  submit: (data: Record<string, unknown>) => Promise<void>;
}) {
  const [settings, setSettings] = useState<ChromeSettings>(plugin.chromeSettings ?? defaultChromeSettings);
  const remoteDebugUrl = 'chrome://inspect/#remote-debugging';
  return (
    <form
      className="plugin-account-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit({ settings });
      }}
    >
      <label>
        连接模式
        <select
          value={settings.mode}
          onChange={(e) =>
            setSettings({
              ...settings,
              mode: e.target.value as ChromeSettings['mode'],
            })
          }
        >
          <option value="managed">独立浏览器（推荐，持久保留登录态）</option>
          <option value="autoConnect">接管本机当前 Chrome（Chrome 144+）</option>
          <option value="browserUrl">自定义 CDP 调试地址</option>
        </select>
      </label>

      {settings.mode === 'managed' && (
        <>
          <p>由 YiSpace 自动拉起独立的本机 Chrome 窗口，登录态持久保存，不打扰你的日常浏览器。</p>
          <label className="plugin-checkbox">
            <input
              type="checkbox"
              checked={settings.headless}
              onChange={(e) => setSettings({ ...settings, headless: e.target.checked })}
            />
            无头后台模式（不显示浏览器窗口）
          </label>
          <details>
            <summary>高级选项</summary>
            <label>
              自定义浏览器路径（Chrome / Edge，留空自动检测）
              <input
                placeholder="例如 C:\Program Files\Google\Chrome\Application\chrome.exe"
                value={settings.executablePath}
                onChange={(e) => setSettings({ ...settings, executablePath: e.target.value.trim() })}
              />
            </label>
          </details>
        </>
      )}

      {settings.mode === 'autoConnect' && (
        <>
          <p>
            直接连接你当前正在使用的 Chrome，复用全部已有登录态。请先在 Chrome 地址栏打开以下页面开启远程调试，首次连接时在 Chrome 弹窗点允许：
          </p>
          <div className="plugin-copy-row">
            <code>{remoteDebugUrl}</code>
            <CopyButton value={remoteDebugUrl} label="复制地址" />
          </div>
        </>
      )}

      {settings.mode === 'browserUrl' && (
        <>
          <p>连接已通过 --remote-debugging-port 启动的 Chrome / Edge 实例。</p>
          <label>
            CDP 调试地址
            <input
              type="url"
              required
              placeholder="http://127.0.0.1:9222"
              value={settings.browserUrl}
              onChange={(e) => setSettings({ ...settings, browserUrl: e.target.value.trim() })}
            />
          </label>
        </>
      )}

      <button
        className="primary"
        disabled={busy || (settings.mode === 'browserUrl' && !settings.browserUrl.trim())}
      >
        {busy ? '正在验证连接…' : '验证并开启'}
      </button>
    </form>
  );
}

function GitLabSetup({ settings, update }: { settings: GitLabSettings; update: (value: GitLabSettings) => void }) {
  function changeScope(scope: Partial<GitLabSettings>) {
    update({ ...settings, ...scope, access: 'read', automation: 'off' });
  }
  return (
    <>
      <p>仅授权一个项目。建议使用短期、最小权限的项目访问令牌（只读 read_api，写入 api）。令牌加密保存在本机，重新配置时需重新填写。</p>
      <label>
        GitLab 实例根地址（不含 /api/v4）
        <input type="url" required placeholder="https://gitlab.example.com/gitlab" value={settings.url}
          onChange={event => changeScope({ url: event.target.value.trim(), allowHttp: false })} />
      </label>
      {/^http:/i.test(settings.url) && (
        <label className="gitlab-http-warning">
          <input type="checkbox" required checked={settings.allowHttp}
            onChange={event => update({ ...settings, allowHttp: event.target.checked })} />
          我了解 HTTP 会明文传输令牌和源码，仅在可信内网中使用
        </label>
      )}
      <label>
        项目路径或数字 ID
        <input required placeholder="group/subgroup/project" value={settings.project}
          onChange={event => changeScope({ project: event.target.value.trim(), target: '' })} />
      </label>
      <label>
        目标分支
        <input placeholder="留空使用验证时的默认分支" value={settings.target}
          onChange={event => changeScope({ target: event.target.value.trim() })} />
      </label>
      <label>
        授权范围
        <select value={settings.access} onChange={event => update({ ...settings,
          access: event.target.value as GitLabSettings['access'], automation: 'off' })}>
          <option value="read">只读（默认）</option>
          <option value="write">允许写入 feature/ 分支和创建 MR，禁止合并</option>
          <option value="merge">允许写入和合并 MR 到目标分支</option>
        </select>
      </label>
      {settings.access !== 'read' && (
        <>
          <label>
            自动流程（由助手按任务调用）
            <select value={settings.automation} onChange={event => update({ ...settings,
              automation: event.target.value as GitLabSettings['automation'] })}>
              <option value="off">关闭，仅分步调用</option>
              <option value="commit">自动建 feature 分支并提交</option>
              <option value="mr">自动建分支、提交并创建 MR</option>
              {settings.access === 'merge' && <option value="merge">自动建分支、提交、创建 MR 并尝试合并</option>}
            </select>
          </label>
          <p>选择 $GitLab MCP 后，助手可在上述范围内直接操作远程项目，不会再弹窗确认。请只在可信任务中授权。</p>
        </>
      )}
    </>
  );
}

function AccountSetup({
  plugin,
  busy,
  act,
  submit,
}: {
  plugin: Plugin;
  busy: boolean;
  act: Act;
  submit: (data: Record<string, unknown>) => Promise<void>;
}) {
  const [settings, setSettings] = useState(plugin.mailSettings ?? defaultMailSettings);
  const [gitlab, setGitlab] = useState(plugin.gitlabSettings ?? defaultGitLabSettings);
  const [secret, setSecret] = useState('');
  const email = plugin.id === 'qq-mail';
  const github = plugin.id === 'github-mcp';
  return (
    <form
      className="plugin-account-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (plugin.id === 'gitlab-mcp') void submit({ settings: gitlab, token: secret.trim() });
        else void submit(email ? { account: { ...settings, password: secret.trim() } } : { token: secret.trim() });
      }}
    >
      {email ? (
        <>
          <p>登录 QQ 邮箱网页版，在「设置」的账号安全设置中开启 IMAP/SMTP 服务，生成客户端授权码。</p>
          <button type="button" onClick={() => void act('link.open', 'https://mail.qq.com/')}>
            打开 QQ 邮箱
          </button>
          <label>
            邮箱地址
            <input
              type="email"
              required
              value={settings.address}
              placeholder="你的账号@qq.com"
              onChange={(e) => setSettings({ ...settings, address: e.target.value.trim() })}
            />
          </label>
        </>
      ) : plugin.id === 'gitlab-mcp' ? (
        <GitLabSetup settings={gitlab} update={setGitlab} />
      ) : github ? (
        <>
          <p>创建 GitHub Fine-grained personal access token，选择需要访问的仓库，并按需授予相应权限。Issues 写入需要 Issues 读写权限。Token 会加密保存在本机。</p>
          <p>选择 $GitHub MCP 后，助手可在令牌权限内直接操作仓库。从已绑定的工作区上传 Release 附件时不会再弹窗确认。</p>
          <button type="button" onClick={() => void act('link.open', 'https://github.com/settings/tokens')}>
            创建 GitHub Token
          </button>
        </>
      ) : (
        <>
          <p>登录腾讯文档，在官方页面获取个人 Token，然后粘贴到下方。</p>
          <button
            type="button"
            onClick={() => void act('link.open', 'https://docs.qq.com/open/auth/mcp.html')}
          >
            获取腾讯文档 Token
          </button>
        </>
      )}
      <label>
        {email ? '邮箱授权码' : github ? 'GitHub Token' : plugin.id === 'gitlab-mcp' ? 'GitLab Token' : '腾讯文档个人 Token'}
        <input
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
      </label>
      {email && (
        <details>
          <summary>收发服务器设置</summary>
          {(['imap', 'smtp'] as const).map((protocol) => (
            <fieldset key={protocol}>
              <legend>{protocol === 'imap' ? 'IMAP 收信' : 'SMTP 发信'}</legend>
              <label>
                服务器
                <input
                  required
                  aria-label={protocol.toUpperCase() + ' 服务器'}
                  value={settings[(protocol + 'Host') as 'imapHost' | 'smtpHost']}
                  onChange={(e) => setSettings({ ...settings, [protocol + 'Host']: e.target.value.trim() })}
                />
              </label>
              <label>
                端口
                <input
                  required
                  type="number"
                  min="1"
                  max="65535"
                  aria-label={protocol.toUpperCase() + ' 端口'}
                  value={settings[(protocol + 'Port') as 'imapPort' | 'smtpPort'] || ''}
                  onChange={(e) => setSettings({ ...settings, [protocol + 'Port']: Number(e.target.value) })}
                />
              </label>
              <label>
                加密方式
                <select
                  aria-label={protocol.toUpperCase() + ' 加密方式'}
                  value={settings[(protocol + 'Tls') as 'imapTls' | 'smtpTls']}
                  onChange={(e) => setSettings({ ...settings, [protocol + 'Tls']: e.target.value })}
                >
                  <option value="tls">SSL/TLS</option>
                  <option value="starttls">STARTTLS</option>
                </select>
              </label>
            </fieldset>
          ))}
        </details>
      )}
      <button className="primary" disabled={busy || !secret.trim() || (email && !settings.address)}>
        {busy ? '正在验证连接…' : '验证并开启'}
      </button>
    </form>
  );
}

export function PluginsPage({
  projects,
  plugins,
  autoStart,
  act,
  active,
}: {
  plugins: Plugin[];
  projects: TerminalProject[];
  autoStart: boolean;
  act: Act;
  active: boolean;
}) {
  const [tab, setTab] = useState<Exclude<CapabilityKind, 'ssh'>>('extension');
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [detail, setDetail] = useState<{ plugin: Plugin; data?: PluginDetailData; loading: boolean }>();
  const [wizard, setWizard] = useState<{
    id: string;
    step: 1 | 2 | 3;
    installation?: Installation;
    installFailed?: boolean;
    loginCommand?: string;
  }>();
  const current = plugins.find((p) => p.id === wizard?.id);
  const detailPlugin = detail ? plugins.find((p) => p.id === detail.plugin.id) ?? detail.plugin : undefined;

  async function perform(method: string, id: string, enabled?: boolean, data?: Record<string, unknown>) {
    setBusy((old) => ({ ...old, [id]: method }));
    try {
      return await act('plugin.' + method, { id, enabled, ...data });
    } finally {
      setBusy((old) => ({ ...old, [id]: '' }));
    }
  }

  useEffect(() => {
    if (!active) return;
    if (tab === 'extension') {
      void perform('check', 'qq-mail');
      void perform('check', 'tencent-docs');
      void perform('check', 'tmeet');
    } else if (tab === 'mcp') {
      void perform('check', 'github-mcp');
      void perform('check', 'gitlab-mcp');
      void perform('check', 'chrome-mcp');
    }
  }, [active, act, tab]);

  function openWizard(id: string) {
    setDetail(undefined);
    setWizard({ id, step: 1 });
    void perform('check', id);
  }

  async function openPluginDetail(plugin: Plugin) {
    setDetail({ plugin, loading: true });
    const data = (await act('plugin.detail', { id: plugin.id })) as PluginDetailData | undefined;
    setDetail((currentDetail) =>
      currentDetail && currentDetail.plugin.id === plugin.id
        ? { ...currentDetail, data, loading: false }
        : currentDetail,
    );
  }

  async function installPackage(id: 'tmeet' | 'chrome-mcp') {
    const installation = { startedAt: performance.now(), complete: false };
    setWizard((w) => w && { ...w, installation, installFailed: false });
    const installed = await perform('install', id);
    setWizard((w) =>
      w?.installation !== installation
        ? w
        : installed
          ? { ...w, installation: { ...installation, complete: true }, step: 2 }
          : { ...w, installation: undefined, installFailed: true },
    );
  }

  function closeWizard() {
    if (wizard && busy[wizard.id]) void act('plugin.cancel', { id: wizard.id });
    setWizard(undefined);
  }

  function renderPluginCard(p: Plugin) {
    const operation = busy[p.id];
    const installable = p.id === 'tmeet' || p.id === 'chrome-mcp';
    const setupLabel = p.configured
      ? '重新配置'
      : p.checked && !p.installed && installable
        ? '安装插件'
        : '配置插件';
    return (
      <article
        className="plugin-card is-clickable"
        key={p.id}
        aria-label={p.name}
        onClick={() => void openPluginDetail(p)}
      >
        <div className="plugin-card-top">
          <div className="plugin-title">
            <PluginLogo id={p.id} />
            <div>
              <h2>{p.name}</h2>
              <small>YiSpace 官方内置插件</small>
            </div>
          </div>
          <span className={`plugin-conn-pill${p.connected ? ' connected' : ''}`}>
            <Circle size={7} fill="currentColor" />
            {operation === 'toggle' ? '连接中…' : p.connected ? '已连接' : '未连接'}
          </span>
        </div>
        <p className="plugin-card-summary">
          {builtinSummary[p.id] ?? '点击查看内置插件详情与说明'}
        </p>
        <div className="plugin-state" onClick={(e) => e.stopPropagation()}>
          <PluginSwitch
            label={'开启' + p.name}
            checked={p.enabled}
            disabled={!!operation}
            onChange={(enabled) => {
              if (enabled && !p.configured) openWizard(p.id);
              else void perform('toggle', p.id, enabled);
            }}
          >
            {p.enabled ? '已开启' : '已关闭'}
          </PluginSwitch>
          <button
            type="button"
            className="native-detail-cue"
            onClick={(e) => {
              e.stopPropagation();
              void openPluginDetail(p);
            }}
          >
            查看详情
            <ChevronRight size={13} aria-hidden="true" />
          </button>
        </div>
        <div className="plugin-actions" onClick={(e) => e.stopPropagation()}>
          <small>
            {operation === 'check'
              ? '检测中…'
              : p.id === 'qq-mail'
                ? 'IMAP / SMTP'
                : p.id === 'tencent-docs'
                  ? '官方 MCP'
                  : p.id === 'gitlab-mcp'
                    ? '自托管 · ' + gitlabAccessLabel(p.gitlabSettings)
                    : p.id === 'github-mcp'
                      ? '官方远程 MCP · 全局 $ 调用'
                      : p.id === 'chrome-mcp'
                        ? !p.checked
                          ? '待检测'
                          : !p.installed
                            ? 'MCP 未安装'
                            : p.configured
                              ? chromeModeLabel(p.chromeSettings) + ' · 全局 $ 调用'
                              : 'MCP 已安装 · 待配置'
                        : !p.checked
                          ? '待检测'
                          : p.installed
                            ? 'CLI 已安装'
                            : 'CLI 未安装'}
          </small>
          <button disabled={!!operation} onClick={() => openWizard(p.id)}>
            {setupLabel}
          </button>
        </div>
        {p.error && (
          <p className="plugin-error" role="alert">
            {p.error}
          </p>
        )}
      </article>
    );
  }

  if (!active) return null;

  const extensionPlugins = plugins.filter((item) => item.kind === 'builtin' && !isBuiltinMcp(item.id));
  const builtinMcps = plugins.filter((item) => isBuiltinMcp(item.id));
  const currentInstallable = current?.id === 'tmeet' || current?.id === 'chrome-mcp';

  return (
    <section className="plugins-page" aria-label="插件管理">
      <header>
        <h1>插件</h1>
        <div className="cap-tabs">
          {(['extension', 'skill', 'mcp'] as const).map((key) => (
            <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>
              <CapabilityTabIcon kind={key} size={14} />
              {capabilityLabels[key]}
            </button>
          ))}
        </div>
      </header>

      {tab !== 'extension' && (
        <section className="plugins-section" aria-label={tab === 'skill' ? '原生 Skills' : '引擎原生 MCP'}>
          {tab === 'mcp' && (
            <div className="plugins-section-head">
              <small>内置 MCP 排在前面并标记来源；其余能力来自所选引擎的全局或项目配置</small>
            </div>
          )}
          <NativeManager
            projects={projects}
            kind={tab}
            leadingItems={tab === 'mcp' ? builtinMcps.map(renderPluginCard) : undefined}
          />
        </section>
      )}

      {tab === 'extension' && (
        <label className="plugin-autostart">
          <input
            type="checkbox"
            checked={autoStart}
            onChange={(e) => void act('plugin.autoStart', e.target.checked)}
          />
          启动 YiSpace 时自动开启上次已开启的内置插件
        </label>
      )}

      {tab === 'extension' && <div className="plugin-list">{extensionPlugins.map(renderPluginCard)}</div>}

      {detail && detailPlugin && (
        <Modal
          wide
          title={`${detailPlugin.name} · 详情`}
          onClose={() => setDetail(undefined)}
        >
          <div className="form-content plugin-detail-modal">
            <div className="plugin-detail-header">
              <div className="plugin-title">
                <PluginLogo id={detailPlugin.id} />
                <div>
                  <h2>{detailPlugin.name}</h2>
                  <small>YiSpace 官方内置插件</small>
                </div>
              </div>
              <div className="plugin-detail-tags">
                <span className="native-meta-chip">
                  <Lock size={12} aria-hidden="true" />
                  {detailPlugin.id === 'gitlab-mcp'
                    ? gitlabAccessLabel(detailPlugin.gitlabSettings)
                    : detailPlugin.id === 'chrome-mcp'
                      ? chromeModeLabel(detailPlugin.chromeSettings)
                      : '内置只读'}
                </span>
                <span className={`plugin-conn-pill${detailPlugin.connected ? ' connected' : ''}`}>
                  <Circle size={7} fill="currentColor" />
                  {detailPlugin.connected ? '已连接' : '未连接'}
                </span>
              </div>
            </div>

            {detail.loading ? (
              <p className="native-detail-loading">正在读取详情…</p>
            ) : detail.data ? (
              <>
                <dl className="plugin-detail-meta">
                  <div>
                    <dt>能力简介</dt>
                    <dd>{detail.data.summary}</dd>
                  </div>
                  <div>
                    <dt>接入方式</dt>
                    <dd>{detail.data.protocol}</dd>
                  </div>
                  {detail.data.endpoint && (
                    <div>
                      <dt>{detailPlugin.id === 'chrome-mcp' ? '连接目标' : '服务地址'}</dt>
                      <dd className="mono">{detail.data.endpoint}</dd>
                    </div>
                  )}
                  <div>
                    <dt>生效范围</dt>
                    <dd>{detail.data.scopeNote}</dd>
                  </div>
                </dl>
                {detailPlugin.error && (
                  <p className="plugin-error" role="alert">
                    {detailPlugin.error}
                  </p>
                )}
                <div className="native-detail-body">
                  <div className="native-detail-section-head">
                    <span>使用说明（只读）</span>
                    <small>内置插件不支持修改定义</small>
                  </div>
                  <pre className="native-preview">{detail.data.instructions}</pre>
                </div>
              </>
            ) : null}

            <div className="plugin-wizard-actions">
              <button type="button" onClick={() => setDetail(undefined)}>
                关闭
              </button>
              <button
                type="button"
                className="primary"
                disabled={!!busy[detailPlugin.id]}
                onClick={() => openWizard(detailPlugin.id)}
              >
                {detailPlugin.configured
                  ? '重新配置'
                  : detailPlugin.checked &&
                      !detailPlugin.installed &&
                      (detailPlugin.id === 'tmeet' || detailPlugin.id === 'chrome-mcp')
                    ? '安装插件'
                    : '配置插件'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {wizard && current && (
        <Modal title={current.name + '设置'} onClose={closeWizard}>
          <div className="form-content plugin-wizard">
            <ol>
              {(current.id === 'github-mcp'
                ? ['连接远程服务', '填写 Token', '完成']
                : current.id === 'chrome-mcp'
                  ? ['检测安装', '连接模式', '完成']
                  : ['检测安装', '配置授权', '完成']
              ).map((label, i) => (
                <li key={label} aria-current={wizard.step === i + 1 ? 'step' : undefined}>
                  {wizard.step > i + 1 ? <Check size={14} /> : i + 1} {label}
                </li>
              ))}
            </ol>
            {wizard.installation && wizard.step < 3 && (
              <InstallProgress
                label={current.id === 'chrome-mcp' ? 'Chrome DevTools MCP' : '腾讯会议 CLI'}
                installation={wizard.installation}
              />
            )}
            {wizard.step === 1 && (
              <>
                <p>
                  {busy[current.id]
                    ? busy[current.id] === 'install'
                      ? '正在安装…'
                      : '正在检测…'
                    : (current.detail ?? '请检测插件所需的环境。')}
                </p>
                {currentInstallable && !busy[current.id] && (!current.installed || wizard.installFailed) && (
                  <ManualInstall
                    part={current.id === 'chrome-mcp' ? 'chrome-mcp' : 'tmeet'}
                    failed={wizard.installFailed}
                  />
                )}
                <div className="plugin-wizard-actions">
                  {!busy[current.id] &&
                    (!current.checked || !current.installed || wizard.installFailed) && (
                      <button onClick={() => void perform('check', current.id)}>重新检测</button>
                    )}
                  {currentInstallable && current.installed && (
                    <button
                      disabled={!!busy[current.id]}
                      onClick={() => void installPackage(current.id as 'tmeet' | 'chrome-mcp')}
                    >
                      {current.id === 'chrome-mcp' ? '重新安装 MCP' : '重新安装 CLI'}
                    </button>
                  )}
                  {currentInstallable &&
                    current.checked &&
                    !current.installed &&
                    current.detail?.includes('需要 Node.js') && (
                      <button onClick={() => void act('link.open', 'https://nodejs.org/zh-cn/download')}>
                        Node.js 官网
                      </button>
                    )}
                  <button
                    className="primary"
                    disabled={
                      !!busy[current.id] || !current.checked || (current.id === 'qq-mail' && !current.installed)
                    }
                    onClick={async () => {
                      if (!current.installed && currentInstallable)
                        return installPackage(current.id as 'tmeet' | 'chrome-mcp');
                      if (!current.installed && !(await perform('install', current.id))) return;
                      setWizard((w) => (w && w.id === current.id ? { ...w, step: 2 } : w));
                    }}
                  >
                    {current.installed ? '下一步' : '安装并继续'}
                  </button>
                </div>
              </>
            )}
            {wizard.step === 2 && current.id === 'chrome-mcp' && (
              <ChromeSetup
                key={current.id}
                plugin={current}
                busy={!!busy[current.id]}
                submit={async (data) => {
                  if (await perform('configure', current.id, undefined, data))
                    setWizard((w) => (w?.id === current.id ? { ...w, step: 3 } : w));
                }}
              />
            )}
            {wizard.step === 2 && current.id !== 'tmeet' && current.id !== 'chrome-mcp' && (
              <AccountSetup
                key={current.id}
                plugin={current}
                busy={!!busy[current.id]}
                act={act}
                submit={async (data) => {
                  if (await perform('configure', current.id, undefined, data))
                    setWizard((w) => (w?.id === current.id ? { ...w, step: 3 } : w));
                }}
              />
            )}
            {wizard.step === 2 && current.id === 'tmeet' && (
              <>
                <p>{busy[current.id] ? '正在检查或等待授权…' : '已有有效登录可直接开启。首次登录请在授权页确认。'}</p>
                {wizard.loginCommand && (
                  <div className="cli-login-command">
                    <p>在 PowerShell 执行并打开终端显示的授权链接。完成后点击「配置并授权」。</p>
                    <pre>{wizard.loginCommand}</pre>
                    <CopyButton value={wizard.loginCommand} label="复制授权命令" />
                  </div>
                )}
                <div className="plugin-wizard-actions">
                  <button disabled={!!busy[current.id]} onClick={() => setWizard({ id: current.id, step: 1 })}>
                    返回检测安装
                  </button>
                  {!wizard.loginCommand && (
                    <button
                      disabled={!!busy[current.id]}
                      onClick={async () => {
                        const loginCommand = await act('plugin.meetingLoginCommand', { id: current.id });
                        if (typeof loginCommand === 'string')
                          setWizard((w) => (w?.id === current.id ? { ...w, loginCommand } : w));
                      }}
                    >
                      手动授权命令
                    </button>
                  )}
                  <button
                    className="primary"
                    disabled={!!busy[current.id]}
                    onClick={async () => {
                      if (await perform('configure', current.id))
                        setWizard((w) => (w && w.id === current.id ? { ...w, step: 3 } : w));
                    }}
                  >
                    配置并授权
                  </button>
                </div>
              </>
            )}
            {wizard.step !== 3 && current.error && (
              <p role="alert" className="plugin-error">
                {current.error}
              </p>
            )}
            {wizard.step === 3 && (
              <>
                <p>
                  <Check size={18} /> {current.name}已连接并开启，可在会话中勾选。
                </p>
                <div className="plugin-wizard-actions">
                  <button className="primary" onClick={closeWizard}>
                    完成
                  </button>
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
    </section>
  );
}