import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  FolderOpen,
  History,
  KeyRound,
  Loader2,
  Network,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  defaultSshIdleMinutes,
  maxSshIdleMinutes,
  pairingKey,
  sshAddress,
  sshAvatars,
  sshEndpoint,
  type SshDiscovery,
  type SshEndpoint,
  type SshProfile,
  type SshServer,
} from '../shared/ssh';
import { CopyButton } from './copy-button';
import { pairingScript } from './ssh-pairing';
import { SshAvatarIcon, SshMark } from './ssh-ui';
import { IconButton, Modal } from './ui';
import { trackLearning } from './learning-tracker';

type TestStatus =
  | { state: 'testing' }
  | { state: 'ok' }
  | { state: 'error'; message: string };

function PairingGuide({
  profile,
  windows,
  onCopied,
}: {
  profile: SshProfile;
  windows: boolean;
  onCopied: () => void;
}) {
  const script = pairingScript(profile, windows);
  const terminal = windows ? 'PowerShell' : '终端';
  return (
    <div className="ssh-guide">
      <div className="ssh-guide-heading">
        <div className="ssh-guide-title">
          <KeyRound size={14} aria-hidden="true" />
          <strong>新密钥配对</strong>
        </div>
        <CopyButton
          value={script}
          label={'复制' + terminal + '配对脚本'}
          caption={'复制 ' + terminal + ' 脚本'}
          onCopied={onCopied}
        />
      </div>
      {script ? (
        <>
          <p>
            在本机 {terminal} 粘贴运行一次，核对指纹后按提示操作，成功后返回保存。脚本会创建或复用{' '}
            <code>{pairingKey}</code>，仅发送公钥。服务器密码只在终端输入。若设置了密钥口令，请先将私钥加入
            ssh-agent。
          </p>
          <details>
            <summary>查看脚本</summary>
            <pre>{script}</pre>
          </details>
        </>
      ) : (
        <p>填写正确的主机地址、用户名和端口后，即可复制配对脚本。</p>
      )}
    </div>
  );
}

function SshEditor({
  server,
  history,
  discovery,
  refresh,
  close,
  saved,
}: {
  server?: SshServer;
  history?: SshEndpoint;
  discovery: SshDiscovery;
  refresh: () => Promise<SshDiscovery | undefined>;
  close: () => void;
  saved: (server: SshServer) => void;
}) {
  const [draft, setDraft] = useState<SshProfile>(() => ({
    name: server?.name ?? '',
    host: server?.host ?? history?.host ?? '',
    username: server?.username ?? '',
    port: server?.port ?? history?.port ?? 22,
    avatar: server?.avatar ?? 'server',
    directory: server?.directory,
    identity:
      server?.identity ??
      [pairingKey, 'id_ed25519'].find((key) => discovery.keys.includes(key)) ??
      discovery.keys[0] ??
      '',
  }));
  const [busy, setBusy] = useState<'save' | 'test'>();
  const [refreshingKeys, setRefreshingKeys] = useState(false);
  const [error, setError] = useState('');
  const [verified, setVerified] = useState(false);
  const missing = !discovery.keys.includes(draft.identity);
  useEffect(() => {
    if (!missing || draft.identity !== pairingKey) return;
    const scan = () => void refresh();
    window.addEventListener('focus', scan);
    return () => window.removeEventListener('focus', scan);
  }, [missing, draft.identity, refresh]);
  function update(fields: Partial<SshProfile>) {
    setDraft((prev) => ({ ...prev, ...fields }));
    setError('');
    setVerified(false);
  }
  async function submit(action: 'test' | 'save') {
    setBusy(action);
    setError('');
    setVerified(false);
    try {
      const data = {
        ...draft,
        name: draft.name.trim() || (history && draft.port !== 22 ? sshEndpoint(draft) : draft.host.trim()),
        directory: draft.directory?.trim() || undefined,
      };
      if (action === 'test' || (history && !verified)) {
        await window.yispace.call('ssh.test', data);
        setVerified(true);
      }
      if (action === 'save')
        saved(await window.yispace.call<SshServer>('ssh.save', { ...data, id: server?.id }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <Modal
      title={server ? '编辑 SSH 服务器' : '添加 SSH 服务器'}
      className="ssh-editor"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit('save');
        }}
      >
        <fieldset disabled={!!busy}>
          <div className="ssh-editor-section">
            <div className="ssh-avatar-row" role="group" aria-label="选择头像">
              <span>图标</span>
              <div className="ssh-avatar-options">
                {sshAvatars.map((avatar) => (
                  <button
                    type="button"
                    key={avatar}
                    aria-label={'头像 ' + avatar}
                    aria-pressed={avatar === draft.avatar}
                    onClick={() => update({ avatar })}
                  >
                    <SshAvatarIcon avatar={avatar} size={32} />
                  </button>
                ))}
              </div>
            </div>
            <div className="ssh-fields">
              <label>
                名称
                <input
                  maxLength={60}
                  placeholder="默认使用主机地址"
                  value={draft.name}
                  onChange={(event) => update({ name: event.target.value })}
                />
              </label>
              <label>
                用户名
                <input
                  required
                  autoFocus={!!history}
                  autoComplete="off"
                  placeholder="例如 ubuntu"
                  maxLength={64}
                  value={draft.username}
                  onChange={(event) => update({ username: event.target.value })}
                />
              </label>
              <label>
                主机地址
                <input
                  required
                  className="ssh-mono-input"
                  placeholder="IP 地址或域名"
                  maxLength={253}
                  value={draft.host}
                  onChange={(event) => update({ host: event.target.value })}
                />
              </label>
              <label>
                端口
                <input
                  required
                  className="ssh-mono-input"
                  type="number"
                  min="1"
                  max="65535"
                  value={draft.port || ''}
                  onChange={(event) => update({ port: Number(event.target.value) })}
                />
              </label>
            </div>
            <label>
              远程目录（可选）
              <input
                className="ssh-mono-input"
                value={draft.directory ?? ''}
                placeholder="默认使用远程主目录，例如 /home/ubuntu"
                onChange={(event) => update({ directory: event.target.value })}
              />
            </label>
          </div>
          <div className="ssh-editor-section">
            <div className="ssh-key-row">
              <label>
                本机私钥
                <select
                  required
                  value={draft.identity}
                  onChange={(event) => update({ identity: event.target.value })}
                >
                  {missing && (
                    <option value={draft.identity}>
                      {draft.identity === pairingKey
                        ? pairingKey + '（等待配对）'
                        : draft.identity
                          ? draft.identity + '（文件已不存在）'
                          : '未发现私钥，请使用下方配对脚本'}
                    </option>
                  )}
                  {discovery.keys.map((key) => (
                    <option key={key} value={key}>
                      ~/.ssh/{key}
                    </option>
                  ))}
                </select>
              </label>
              <IconButton
                title="刷新私钥"
                disabled={refreshingKeys}
                onClick={async () => {
                  setRefreshingKeys(true);
                  try {
                    const next = await refresh();
                    if (next && !next.keys.includes(draft.identity) && draft.identity !== pairingKey)
                      update({ identity: next.keys.includes(pairingKey) ? pairingKey : (next.keys[0] ?? '') });
                  } finally {
                    setRefreshingKeys(false);
                  }
                }}
              >
                <RefreshCw size={15} className={refreshingKeys ? 'ssh-spin' : undefined} />
              </IconButton>
            </div>
            <PairingGuide
              profile={draft}
              windows={discovery.windows}
              onCopied={() => update({ identity: pairingKey })}
            />
          </div>
        </fieldset>
        {error && (
          <p className="ssh-banner is-error" role="alert">
            {error}
          </p>
        )}
        {verified && (
          <p className="ssh-banner is-success" role="status">
            <CheckCircle2 size={15} aria-hidden="true" />
            已通过公钥认证，连接成功
          </p>
        )}
        <div className="ssh-actions">
          <button
            className="settings-subtle-btn"
            type="button"
            disabled={!!busy || missing}
            onClick={(event) => {
              if (event.currentTarget.form?.reportValidity()) void submit('test');
            }}
          >
            {busy === 'test' ? (
              <>
                <Loader2 size={14} className="ssh-spin" aria-hidden="true" />
                连接中…
              </>
            ) : (
              <>
                <PlugZap size={14} aria-hidden="true" />
                测试连接
              </>
            )}
          </button>
          <button className="settings-subtle-btn" type="button" disabled={!!busy} onClick={close}>
            取消
          </button>
          <button className="host-accent-btn" type="submit" disabled={!!busy || missing}>
            {history && !verified ? '测试并保存' : '保存'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function SshSettings({
  servers = [],
  idleTimeoutMinutes = defaultSshIdleMinutes,
  remote,
}: {
  servers?: SshServer[];
  idleTimeoutMinutes?: number;
  remote: boolean;
}) {
  const [idleDraft, setIdleDraft] = useState<string>();
  const savedIdle = idleTimeoutMinutes === 0 ? 'never' : String(idleTimeoutMinutes);
  const idle = idleDraft ?? savedIdle;
  const [discovery, setDiscovery] = useState<SshDiscovery>();
  const [scanning, setScanning] = useState(false);
  const [editor, setEditor] = useState<SshServer | SshEndpoint | 'new'>();
  const [deleting, setDeleting] = useState<SshServer>();
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [testMap, setTestMap] = useState<Record<string, TestStatus>>({});

  async function refresh() {
    setError('');
    setScanning(true);
    try {
      const data = await window.yispace.call<SshDiscovery>('ssh.discover');
      setDiscovery(data);
      return data;
    } catch (reason) {
      setError(String(reason));
    } finally {
      setScanning(false);
    }
  }
  useEffect(() => {
    if (!remote) void refresh();
  }, [remote]);
  if (remote) return <p className="ssh-remote-note">请在主机本机打开「设置 → SSH 管理」，以管理该用户的密钥和连接。</p>;

  const normalizedQuery = query.trim().toLowerCase();
  const matches = (server: SshProfile) =>
    (server.name + ' ' + sshAddress(server) + ' ' + (server.directory ?? '')).toLowerCase().includes(normalizedQuery);
  const visible = servers.filter(matches);
  const imports = discovery?.profiles.filter(
    (entry) =>
      matches(entry) &&
      !servers.some(
        (server) =>
          server.host === entry.host &&
          server.username === entry.username &&
          server.port === entry.port &&
          server.identity === entry.identity,
      ),
  );
  const savedEndpoints = new Set(servers.map((server) => sshEndpoint(server).toLowerCase()));
  const knownHosts = discovery?.knownHosts.filter((entry) => {
    const endpoint = sshEndpoint(entry).toLowerCase();
    return !savedEndpoints.has(endpoint) && endpoint.includes(normalizedQuery);
  });

  function saved(server: SshServer) {
    trackLearning('ssh_server_create');
    setEditor(undefined);
    setQuery('');
    setNotice('已保存「' + server.name + '」');
    setError('');
    setTestMap((prev) => {
      const next = { ...prev };
      delete next[server.id];
      return next;
    });
  }
  async function change(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  async function testSaved(server: SshServer) {
    setTestMap((prev) => ({ ...prev, [server.id]: { state: 'testing' } }));
    try {
      await window.yispace.call('ssh.test', {
        name: server.name,
        host: server.host,
        username: server.username,
        port: server.port,
        avatar: server.avatar,
        identity: server.identity,
        directory: server.directory,
      });
      setTestMap((prev) => ({ ...prev, [server.id]: { state: 'ok' } }));
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setTestMap((prev) => ({ ...prev, [server.id]: { state: 'error', message } }));
    }
  }

  return (
    <section className="ssh-settings">
      <header className="ssh-head">
        <div className="ssh-head-copy">
          <h2 className="settings-page-title">SSH 管理</h2>
          <p>仅允许私钥登录，YiSpace 不保存密码或私钥内容。配置后可在新建会话连接或输入 $ 供 AI 使用。</p>
        </div>
        <div className="ssh-head-actions">
          <span className={`ssh-summary-pill${servers.length ? ' has-servers' : ''}`}>
            已保存 {servers.length} 台 · {discovery ? `${discovery.keys.length} 个私钥` : '扫描中…'}
          </span>
          <button
            type="button"
            className="host-accent-btn"
            disabled={!discovery || busy}
            onClick={() => setEditor('new')}
          >
            <Plus size={15} />
            添加服务器
          </button>
        </div>
      </header>

      <form
        className="ssh-group ssh-row ssh-idle"
        onSubmit={(event) => {
          event.preventDefault();
          void change(async () => {
            await window.yispace.call('ssh.setIdleTimeout', idle === 'never' ? 0 : Number(idle));
            setIdleDraft(undefined);
            setNotice('已更新所有 SSH 会话的空闲设置');
          });
        }}
      >
        <div className="settings-row-label">自动空闲断开</div>
        <div className="ssh-idle-options">
          <select
            aria-label="空闲连接"
            className="settings-compact-select"
            disabled={busy}
            value={idle === 'never' ? 'never' : 'timeout'}
            onChange={(event) => setIdleDraft(
              event.target.value === 'never' ? 'never' : String(idleTimeoutMinutes || defaultSshIdleMinutes),
            )}
          >
            <option value="timeout">超时自动断开</option>
            <option value="never">永不自动断开</option>
          </select>
          {idle !== 'never' && (
            <label>
              <input
                aria-label="空闲时长（分钟）"
                className="settings-compact-number"
                required
                disabled={busy}
                type="number"
                min={1}
                max={maxSshIdleMinutes}
                value={idle}
                onChange={(event) => setIdleDraft(event.target.value)}
              />
              分钟
            </label>
          )}
          <button type="submit" className="settings-subtle-btn" disabled={busy || idle === savedIdle}>
            应用
          </button>
        </div>
      </form>

      <div className="ssh-toolbar">
        <div className="ssh-search">
          <Search size={15} aria-hidden="true" />
          <input
            aria-label="搜索 SSH 服务器"
            placeholder="搜索名称、主机地址、用户名或目录"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className="ssh-search-clear"
              aria-label="清空搜索"
              onClick={() => setQuery('')}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        <button
          type="button"
          className="settings-subtle-btn ssh-scan-btn"
          title="重新扫描 .ssh"
          aria-label="重新扫描 .ssh"
          disabled={busy || scanning}
          onClick={() => void refresh()}
        >
          <RefreshCw size={14} className={scanning ? 'ssh-spin' : undefined} aria-hidden="true" />
          <span>{scanning ? '扫描中…' : '扫描 .ssh'}</span>
        </button>
      </div>

      {error && (
        <p role="alert" className="ssh-banner is-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="ssh-banner is-success">
          <CheckCircle2 size={15} aria-hidden="true" />
          {notice}
        </p>
      )}

      <div className="ssh-section">
        <div className="ssh-section-head">
          <h3>已保存的服务器</h3>
          <span className="ssh-count-badge">{visible.length}</span>
        </div>
        <div className="ssh-group">
          {visible.map((server) => {
            const testState = testMap[server.id];
            return (
              <div className="ssh-row ssh-saved-row" key={server.id}>
                <SshAvatarIcon avatar={server.avatar} size={36} />
                <div className="ssh-info">
                  <div className="ssh-info-title">
                    <strong>{server.name}</strong>
                    {testState?.state === 'ok' && (
                      <span className="ssh-status-chip is-ok">
                        <CheckCircle2 size={11} aria-hidden="true" />
                        连接正常
                      </span>
                    )}
                    {testState?.state === 'error' && (
                      <span className="ssh-status-chip is-err" title={testState.message}>
                        连接失败
                      </span>
                    )}
                  </div>
                  <div className="ssh-meta-line">
                    <span className="ssh-addr-mono">{sshAddress(server)}</span>
                    <span className="ssh-meta-chip" title={'~/.ssh/' + server.identity}>
                      <KeyRound size={11} aria-hidden="true" />
                      {server.identity}
                    </span>
                    {server.directory && (
                      <span className="ssh-meta-chip" title={server.directory}>
                        <FolderOpen size={11} aria-hidden="true" />
                        {server.directory}
                      </span>
                    )}
                  </div>
                  {testState?.state === 'error' && (
                    <small className="ssh-inline-error">{testState.message}</small>
                  )}
                </div>
                <div className="ssh-row-actions">
                  <button
                    type="button"
                    className="settings-subtle-btn ssh-row-test-btn"
                    disabled={busy || testState?.state === 'testing'}
                    title={'测试连接 ' + server.name}
                    onClick={() => void testSaved(server)}
                  >
                    {testState?.state === 'testing' ? (
                      <Loader2 size={13} className="ssh-spin" aria-hidden="true" />
                    ) : (
                      <PlugZap size={13} aria-hidden="true" />
                    )}
                    <span>{testState?.state === 'testing' ? '测试中' : '测试'}</span>
                  </button>
                  <IconButton title={'编辑 ' + server.name} onClick={() => setEditor(server)}>
                    <Pencil size={15} />
                  </IconButton>
                  <IconButton title={'删除 ' + server.name} onClick={() => setDeleting(server)}>
                    <Trash2 size={15} />
                  </IconButton>
                </div>
              </div>
            );
          })}
          {!visible.length && (
            <div className="ssh-empty">
              <div className="ssh-empty-icon">
                <SshMark size={26} />
              </div>
              <strong>{query ? '没有匹配的已保存服务器' : '尚未添加 SSH 服务器'}</strong>
              <p>
                {query
                  ? '试试其他关键词，或清空搜索条件查看全部服务器。'
                  : '添加后，可在「新建会话 → SSH 服务器」中直连，或输入 $ 让 AI 使用指定主机。'}
              </p>
              {query ? (
                <button type="button" className="settings-subtle-btn" onClick={() => setQuery('')}>
                  清空搜索
                </button>
              ) : (
                <button
                  type="button"
                  className="settings-subtle-btn"
                  disabled={!discovery || busy}
                  onClick={() => setEditor('new')}
                >
                  <Plus size={14} />
                  立即添加
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="ssh-section">
        <div className="ssh-section-head">
          <h3>
            <KeyRound size={14} aria-hidden="true" />
            从 ~/.ssh 导入
          </h3>
          {discovery && <span className="ssh-count-badge">{discovery.keys.length} 个私钥</span>}
        </div>
        <p className="ssh-section-desc">
          {discovery
            ? '已发现 ' +
              discovery.keys.length +
              ' 个候选私钥。' +
              (imports?.length ? '以下直连主机来自 ~/.ssh/config，可直接一键导入。' : '未在 ~/.ssh/config 中发现新的直连主机。')
            : '正在读取本机配置…'}
        </p>
        {!!discovery?.keys.length && (
          <div className="ssh-key-pills" aria-label="已发现的本机私钥">
            {discovery.keys.map((key) => (
              <span className="ssh-key-pill" key={key}>
                <KeyRound size={11} aria-hidden="true" />
                ~/.ssh/{key}
              </span>
            ))}
          </div>
        )}
        {!!imports?.length && (
          <div className="ssh-group">
            {imports.map((entry, index) => (
              <div className="ssh-row" key={index}>
                <SshAvatarIcon avatar={entry.avatar} size={34} />
                <div className="ssh-info">
                  <strong>{entry.name}</strong>
                  <div className="ssh-meta-line">
                    <span className="ssh-addr-mono">{sshAddress(entry)}</span>
                    <span className="ssh-meta-chip">
                      <KeyRound size={11} aria-hidden="true" />
                      {entry.identity}
                    </span>
                  </div>
                </div>
                <button
                  className="settings-subtle-btn"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void change(async () => {
                      saved(await window.yispace.call<SshServer>('ssh.save', entry));
                    })
                  }
                >
                  一键添加
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {!!knownHosts?.length && (
        <div className="ssh-section">
          <div className="ssh-section-head">
            <h3>
              <History size={14} aria-hidden="true" />
              历史连接主机
            </h3>
            <span className="ssh-count-badge">{knownHosts.length}</span>
          </div>
          <p className="ssh-section-desc">
            来自 ~/.ssh/known_hosts，仅包含可识别的地址和端口。请补填用户名并选择私钥。
          </p>
          <div className="ssh-group ssh-history">
            {knownHosts.map((entry) => (
              <div className="ssh-row" key={sshEndpoint(entry)}>
                <span className="ssh-history-icon" aria-hidden="true">
                  <SshMark size={16} />
                </span>
                <div className="ssh-info">
                  <strong className="ssh-addr-mono" title={entry.host}>
                    {entry.host}
                  </strong>
                  <small>端口 {entry.port}</small>
                </div>
                <button
                  className="settings-subtle-btn"
                  type="button"
                  disabled={busy}
                  aria-label={'添加历史主机 ' + sshEndpoint(entry)}
                  onClick={() => setEditor(entry)}
                >
                  填写并添加
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="ssh-network">
        <Network size={16} aria-hidden="true" />
        <p>
          使用 Clash 等 VPN 的 TUN 全局模式时，请在虚拟网卡设置中排除 SSH 服务器 IP
          或自定义网段，让流量直连，否则可能无法连接。
        </p>
      </div>

      {editor && discovery && (
        <SshEditor
          server={editor !== 'new' && 'id' in editor ? editor : undefined}
          history={editor !== 'new' && !('id' in editor) ? editor : undefined}
          discovery={discovery}
          refresh={refresh}
          close={() => setEditor(undefined)}
          saved={saved}
        />
      )}
      {deleting && (
        <Modal title="删除 SSH 服务器" className="ssh-delete" onClose={() => setDeleting(undefined)}>
          <div className="ssh-delete-body">
            <div className="ssh-delete-preview">
              <SshAvatarIcon avatar={deleting.avatar} size={34} />
              <div className="ssh-info">
                <strong>{deleting.name}</strong>
                <small className="ssh-addr-mono">{sshAddress(deleting)}</small>
              </div>
            </div>
            <p>删除「{deleting.name}」？不会删除本机密钥或服务器上的公钥。已有会话断开后将无法重连。</p>
          </div>
          <div className="ssh-actions">
            <button type="button" className="settings-subtle-btn" onClick={() => setDeleting(undefined)}>
              取消
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                void change(async () => {
                  await window.yispace.call('ssh.delete', deleting.id);
                  setDeleting(undefined);
                })
              }
            >
              确认删除
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
