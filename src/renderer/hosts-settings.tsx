import { useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import {
  ArrowRightLeft,
  Check,
  ClipboardPaste,
  Cloud,
  Copy,
  Globe,
  KeyRound,
  Laptop,
  Link2,
  Monitor,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_HOST_AVATAR,
  HOST_CONNECTION_MODES,
  PAIRING_CODE_LENGTH,
  formatHostAddress,
  formatPairingCode,
  normalizePairingCode,
  parsePairLink,
  type HostConnectionModeMeta,
  type YiSpaceDeepLink,
  type HostMode,
  type HostManagementSnapshot,
  type LocalHostSettings,
  type RemoteHostRecord,
  type RemotePlatform,
} from '../shared/remote-host';
import { HostAvatar, HostAvatarPicker } from './host-avatar';
import { HostModeDiagram } from './host-diagrams';
import { WebHostSettings } from './web-host-settings';
import { Modal } from './ui';
import { trackLearning } from './learning-tracker';

interface PairingResult {
  code: string;
  url: string;
  pairString: string;
  expiresAt: number;
}

function ModeIcon({ type, size = 16 }: { type: HostMode; size?: number }) {
  if (type === 'connect') return <Link2 size={size} aria-hidden="true" />;
  if (type === 'expose') return <Server size={size} aria-hidden="true" />;
  if (type === 'web') return <Globe size={size} aria-hidden="true" />;
  if (type === 'nat') return <Network size={size} aria-hidden="true" />;
  return <Cloud size={size} aria-hidden="true" />;
}

function PlatformIcon({ platform }: { platform: RemotePlatform }) {
  if (platform === 'android' || platform === 'ios') return <Smartphone size={16} aria-hidden="true" />;
  if (platform === 'web') return <Globe size={16} aria-hidden="true" />;
  if (platform === 'cli') return <Terminal size={16} aria-hidden="true" />;
  return <Laptop size={16} aria-hidden="true" />;
}

function platformLabel(platform: RemotePlatform): string {
  if (platform === 'yispace-desktop') return 'YiSpace 桌面端';
  if (platform === 'web') return '网页端';
  if (platform === 'android') return 'Android';
  if (platform === 'ios') return 'iOS';
  if (platform === 'cli') return 'CLI';
  return platform;
}

function hostOsLabel(platform?: string): string {
  if (!platform) return '';
  if (platform === 'win32') return 'Windows';
  if (platform === 'linux') return 'Linux';
  if (platform === 'darwin') return 'macOS';
  return platform;
}

function formatCountdown(expiresAt: number, now: number): string {
  const diff = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const min = Math.floor(diff / 60);
  const sec = diff % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

interface ModeStatusBadge {
  tone: 'connected' | 'connecting' | 'error' | 'idle' | 'soon';
  label: string;
}

const DIRECT_MODE_IDS: readonly HostMode[] = ['connect', 'expose'];
const SERVICE_MODE_IDS: readonly HostMode[] = ['web', 'nat', 'cloud'];

function getModeStatus(mode: HostConnectionModeMeta, data?: HostManagementSnapshot): ModeStatusBadge {
  if (!mode.available) {
    return { tone: 'soon', label: mode.badge };
  }
  if (mode.id === 'connect') {
    const remotes = data?.remotes ?? [];
    if (remotes.some((r) => r.status === 'online')) return { tone: 'connected', label: '已连接' };
    if (remotes.some((r) => r.status === 'connecting' || r.status === 'reconnecting')) {
      return { tone: 'connecting', label: '连接中' };
    }
    return { tone: 'idle', label: '未连接' };
  }
  if (mode.id === 'expose') {
    if (data?.serverStatus === 'online' && (data?.devices ?? []).some((d) => d.online)) {
      return { tone: 'connected', label: '已连接' };
    }
    if (data?.serverStatus === 'online') return { tone: 'connected', label: '已开启' };
    if (data?.serverStatus === 'starting') return { tone: 'connecting', label: '启动中' };
    if (data?.serverStatus === 'error') return { tone: 'error', label: '启动失败' };
    return { tone: 'idle', label: '未开启' };
  }
  if (mode.id === 'web') {
    switch (data?.web.status) {
      case 'online':
        return { tone: 'connected', label: '已连接' };
      case 'connecting':
        return { tone: 'connecting', label: '连接中' };
      case 'reconnecting':
        return { tone: 'connecting', label: '重连中' };
      case 'error':
        return { tone: 'error', label: '连接失败' };
      case 'replaced':
        return { tone: 'error', label: '已被替换' };
      case 'expired':
        return { tone: 'error', label: '授权已到期' };
      case 'disabled':
        return { tone: 'error', label: '授权已禁用' };
      default:
        return { tone: 'idle', label: '未连接' };
    }
  }
  return { tone: 'idle', label: '未连接' };
}

export function HostsSettings({
  autoOpenPair = false,
  deepLink,
}: {
  autoOpenPair?: boolean;
  deepLink?: { id: number; link: YiSpaceDeepLink };
}) {
  const [data, setData] = useState<HostManagementSnapshot>();
  const [activeMode, setActiveMode] = useState<HostMode>('connect');
  const [webDeepLink, setWebDeepLink] = useState<{ id: number; origin?: string; invite: string; raw: string }>();
  const handledDeepLinkId = useRef(0);
  const [pairing, setPairing] = useState<PairingResult>();
  const [now, setNow] = useState(() => Date.now());
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string }>();
  const [busy, setBusy] = useState(false);

  // Local host identity editor modal
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [profileAvatar, setProfileAvatar] = useState(DEFAULT_HOST_AVATAR);

  // Local port/advanced settings foldout
  const [editingPort, setEditingPort] = useState(false);
  const [portDraft, setPortDraft] = useState(17788);
  const [externalUrlDraft, setExternalUrlDraft] = useState('');

  // Add / Re-pair remote host modal
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [pairText, setPairText] = useState('');
  const [pairUrl, setPairUrl] = useState('');
  const [pairCode, setPairCode] = useState('');
  const [pairName, setPairName] = useState('');
  const [pairAvatar, setPairAvatar] = useState('');
  const [replaceId, setReplaceId] = useState('');
  const [pairError, setPairError] = useState('');
  const [parsedHint, setParsedHint] = useState('');

  // Edit existing remote host modal
  const [editingRemote, setEditingRemote] = useState<RemoteHostRecord>();
  const [remoteNameDraft, setRemoteNameDraft] = useState('');
  const [remoteAvatarDraft, setRemoteAvatarDraft] = useState('host:desktop');
  const [remoteUrlDraft, setRemoteUrlDraft] = useState('');
  const [remoteEditError, setRemoteEditError] = useState('');

  // Delete confirmation inline state
  const [confirmDeleteId, setConfirmDeleteId] = useState('');

  const refresh = async () => {
    const snapshot = await window.yispace.call<HostManagementSnapshot>('host.get');
    setData(snapshot);
  };

  useEffect(() => {
    if (!data) return;
    setPortDraft(data.settings.port);
    setExternalUrlDraft(data.settings.externalUrl);
  }, [data?.settings.port, data?.settings.externalUrl]);

  useEffect(() => {
    let disposed = false;
    const update = () => {
      if (!disposed) {
        void refresh().catch((error) =>
          setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) }),
        );
      }
    };
    update();
    const unsubscribe = window.yispace.onHostStatus(update);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (autoOpenPair) {
      setActiveMode('connect');
      openPairModal();
    }
  }, [autoOpenPair]);

  useEffect(() => {
    if (!deepLink || handledDeepLinkId.current === deepLink.id) return;
    handledDeepLinkId.current = deepLink.id;
    if (deepLink.link.kind === 'web') {
      setActiveMode('web');
      setPairModalOpen(false);
      setWebDeepLink({
        id: deepLink.id,
        origin: deepLink.link.origin,
        invite: deepLink.link.invite,
        raw: deepLink.link.raw,
      });
      return;
    }
    if (deepLink.link.kind === 'pair') {
      setActiveMode('connect');
      setReplaceId('');
      setPairError('');
      setPairName('');
      setPairAvatar('');
      setPairText(deepLink.link.raw);
      setPairUrl(deepLink.link.url ? formatHostAddress(deepLink.link.url) : '');
      setPairCode(formatPairingCode(deepLink.link.code));
      setParsedHint(deepLink.link.url ? '已自动识别主机地址与配对码' : '已自动识别配对码，请继续填写主机地址');
      setPairModalOpen(true);
    }
  }, [deepLink]);

  // Countdown tick while pairing code is shown
  useEffect(() => {
    if (!pairing) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= pairing.expiresAt) {
        setPairing(undefined);
        setNotice({ kind: 'info', text: '配对码已过期，如需配对请重新生成。' });
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [pairing]);

  // Clear notice automatically after a few seconds
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  const qrCode = useMemo(() => {
    if (!pairing) return '';
    const qr = qrcode(0, 'M');
    qr.addData(pairing.pairString);
    qr.make();
    return qr.createDataURL(5, 4);
  }, [pairing]);

  const selectedModeMeta = useMemo(
    () => HOST_CONNECTION_MODES.find((m) => m.id === activeMode) ?? HOST_CONNECTION_MODES[0],
    [activeMode],
  );

  const remotes = data?.remotes ?? [];

  async function callHost<T = HostManagementSnapshot>(
    method: string,
    input?: unknown,
    successText?: string,
  ): Promise<T | undefined> {
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await window.yispace.call<T>(method, input);
      if (method === 'host.remote.reconnect') trackLearning('remote_host_connect');
      if (result && typeof result === 'object' && 'settings' in result) {
        const snap = result as unknown as HostManagementSnapshot;
        setData(snap);
        setPortDraft(snap.settings.port);
        setExternalUrlDraft(snap.settings.externalUrl);
      }
      if (successText) setNotice({ kind: 'info', text: successText });
      return result;
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function toggleLocalServer() {
    if (!data || busy) return;
    const nextEnabled = !data.settings.enabled;
    const nextSettings: LocalHostSettings = {
      ...data.settings,
      enabled: nextEnabled,
    };
    const res = await callHost(
      'host.local.save',
      nextSettings,
      nextEnabled ? '已开放当前 YiSpace 主机' : '已关闭当前主机开放服务',
    );
    if (res && !nextEnabled) setPairing(undefined);
  }

  async function generatePairing() {
    const res = await callHost<PairingResult>('host.pair.generate');
    if (res) {
      setPairing({ ...res, code: formatPairingCode(res.code) });
      setNotice({ kind: 'info', text: '配对码已生成，5 分钟内有效，使用一次后自动失效。' });
    }
  }

  function openProfileEditor() {
    if (!data) return;
    setProfileName(data.settings.name);
    setProfileAvatar(data.settings.avatar || DEFAULT_HOST_AVATAR);
    setEditingProfile(true);
  }

  async function saveProfile() {
    if (!data || !profileName.trim()) return;
    const res = await callHost(
      'host.local.save',
      {
        ...data.settings,
        name: profileName.trim(),
        avatar: profileAvatar || DEFAULT_HOST_AVATAR,
      },
      '本机名称与头像已更新',
    );
    if (res) setEditingProfile(false);
  }

  async function savePortSettings() {
    if (!data) return;
    const parsedPort = Number(portDraft);
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      setNotice({ kind: 'error', text: '端口请填写 1024 ~ 65535 之间的整数' });
      return;
    }
    const res = await callHost(
      'host.local.save',
      {
        ...data.settings,
        port: parsedPort,
        externalUrl: externalUrlDraft.trim(),
      },
      '监听端口与访问地址已保存',
    );
    if (res) setEditingPort(false);
  }

  async function pickCustomAvatar(onPicked: (dataUrl: string) => void) {
    try {
      const picked = await window.yispace.call<string | null>('avatar.pick');
      if (picked) onPicked(picked);
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '选择图片失败' });
    }
  }

  async function copyText(value: string, label = '已复制到剪贴板') {
    try {
      await window.yispace.call('clipboard.write', value);
      setNotice({ kind: 'info', text: label });
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '复制失败' });
    }
  }

  function openPairModal(repairHost?: RemoteHostRecord) {
    setPairError('');
    setPairText('');
    setParsedHint('');
    if (repairHost) {
      setReplaceId(repairHost.id);
      setPairUrl(formatHostAddress(repairHost.url));
      setPairCode('');
      setPairName(repairHost.name);
      setPairAvatar(repairHost.avatar || 'host:desktop');
    } else {
      setReplaceId('');
      setPairUrl('');
      setPairCode('');
      setPairName('');
      setPairAvatar('');
    }
    setPairModalOpen(true);
  }

  function applyPairPayload(raw: string, silentIfPlain = false): boolean {
    setPairError('');
    const trimmed = raw.trim();
    if (!trimmed) {
      setParsedHint('');
      return false;
    }
    const parsed = parsePairLink(trimmed);
    if (parsed) {
      if (parsed.url) setPairUrl(formatHostAddress(parsed.url));
      setPairCode(formatPairingCode(parsed.code));
      setParsedHint(parsed.url ? '已自动识别主机地址与配对码' : '已自动识别配对码，请继续填写主机地址');
      return true;
    }
    if (!silentIfPlain && /yispace:\/\/pair/i.test(trimmed)) {
      setPairError('配对口令格式不正确，请重新复制');
    }
    setParsedHint('');
    return false;
  }

  function parsePairInput(value: string) {
    setPairText(value);
    if (!value.trim()) {
      setParsedHint('');
      setPairError('');
      return;
    }
    applyPairPayload(value, false);
  }

  async function pasteFromClipboard() {
    try {
      const text = await window.yispace.call<string>('clipboard.readText');
      if (!text?.trim()) {
        setPairError('剪贴板为空，请先在另一台主机复制配对口令或配对码');
        return;
      }
      setPairText(text.trim());
      if (!applyPairPayload(text, false)) {
        const clean = normalizePairingCode(text);
        if (/^[A-HJ-NP-Z2-9]{8,24}$/.test(clean)) {
          setPairCode(formatPairingCode(clean));
          setParsedHint('已自动识别配对码，请继续填写主机地址');
        }
      }
    } catch {
      setPairError('无法读取剪贴板，请手动粘贴');
    }
  }

  async function submitPair() {
    setPairError('');
    setBusy(true);
    try {
      const input = {
        url: pairUrl.trim(),
        pairingCode: formatPairingCode(pairCode),
        name: pairName.trim(),
        ...(pairAvatar ? { avatar: pairAvatar } : {}),
        connectionType: 'direct' as const,
        ...(replaceId ? { replaceId } : {}),
      };
      const result = await window.yispace.call<HostManagementSnapshot>('host.remote.pair', input);
      trackLearning('remote_host_connect');
      setData(result);
      setPairModalOpen(false);
      setNotice({ kind: 'info', text: replaceId ? '重新配对成功，已恢复连接' : '配对成功，已添加 YiSpace 主机' });
    } catch (error) {
      setPairError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  function openRemoteEditor(host: RemoteHostRecord) {
    setEditingRemote(host);
    setRemoteNameDraft(host.name);
    setRemoteAvatarDraft(host.avatar || 'host:desktop');
    setRemoteUrlDraft(formatHostAddress(host.url));
    setRemoteEditError('');
  }

  async function saveRemoteEdit() {
    if (!editingRemote || !remoteNameDraft.trim() || !remoteUrlDraft.trim()) return;
    setRemoteEditError('');
    setBusy(true);
    try {
      const result = await window.yispace.call<HostManagementSnapshot>('host.remote.update', {
        id: editingRemote.id,
        name: remoteNameDraft.trim(),
        avatar: remoteAvatarDraft,
        url: remoteUrlDraft.trim(),
        connectionType: editingRemote.connectionType ?? 'direct',
      });
      setData(result);
      setEditingRemote(undefined);
      setNotice({ kind: 'info', text: '远程主机信息已更新' });
    } catch (error) {
      setRemoteEditError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const localSettings = data?.settings;
  const localAddressDisplay = data ? `${data.localAddress}:${data.settings.port}` : '';

  return (
    <div className="host-settings-v2">
      {/* Section 1: 本机身份卡片（主机名 + 头像） */}
      <section className="settings-section-block">
        <div className="settings-group-title">本机信息</div>
        <div className="host-profile-card">
          <div className="host-profile-main">
            <HostAvatar value={localSettings?.avatar} size={52} />
            <div className="host-profile-meta">
              <div className="host-profile-name-row">
                <strong>{localSettings?.name || '本机 YiSpace'}</strong>
                <span className="host-tag-local">本机</span>
              </div>
              <span className="host-profile-sub">
                {data?.localAddress ? `本机 IP ${data.localAddress}` : '读取网络信息中…'}
                {data?.serverStatus === 'online'
                  ? ` · 开放端口 ${localSettings?.port} 运行中`
                  : ' · 未开放连接'}
                {data?.web.status === 'online' && ' · Web 在线'}
              </span>
            </div>
          </div>
          <button type="button" className="settings-subtle-btn" disabled={!data || busy} onClick={openProfileEditor}>
            <Pencil size={14} aria-hidden="true" />
            修改信息
          </button>
        </div>
      </section>

      {/* Section 2: 连接方式分组 + 动画拓扑说明 */}
      <section className="settings-section-block">
        <div className="settings-group-title">连接方式</div>
        <div className="host-mode-groups" role="tablist" aria-label="主机连接方式分组">
          {[
            { key: 'direct', title: '直连方式', ids: DIRECT_MODE_IDS, cols: 2 },
            { key: 'service', title: 'YiSpace 服务', ids: SERVICE_MODE_IDS, cols: 3 },
          ].map((group) => (
            <div key={group.key} className="host-mode-group">
              <div className="host-mode-group-label">{group.title}</div>
              <div className={`host-mode-grid ${group.cols === 2 ? 'cols-2' : ''}`}>
                {group.ids
                  .map((id) => HOST_CONNECTION_MODES.find((m) => m.id === id))
                  .filter((mode): mode is HostConnectionModeMeta => Boolean(mode))
                  .map((mode) => {
                    const selected = activeMode === mode.id;
                    const status = getModeStatus(mode, data);
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        className={`host-mode-tab ${selected ? 'selected' : ''} ${mode.available ? 'available' : 'upcoming'}`}
                        onClick={() => setActiveMode(mode.id)}
                      >
                        <span className="host-mode-tab-head">
                          <ModeIcon type={mode.id} size={15} />
                          <strong>{mode.label}</strong>
                        </span>
                        <span className={`host-mode-status ${status.tone}`}>
                          {status.tone !== 'soon' && <span className="host-mode-status-dot" aria-hidden="true" />}
                          {status.label}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}
        </div>

        {/* Mode explanation + animated SVG diagram */}
        <div className={`host-mode-explainer mode-${selectedModeMeta.id}`}>
          <div className="host-mode-diagram-wrap">
            <HostModeDiagram type={selectedModeMeta.id} />
          </div>
          <div className="host-mode-copy">
            <div className="host-mode-copy-head">
              <h4>{selectedModeMeta.headline}</h4>
              <span className={`host-mode-badge ${selectedModeMeta.available ? 'open' : 'soon'}`}>
                {selectedModeMeta.badge}
              </span>
            </div>
            <p>{selectedModeMeta.description}</p>
            <div className="host-mode-chips">
              {selectedModeMeta.highlights.map((item) => (
                <span key={item} className="host-mode-chip">
                  {item}
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Section 3: Mode Content */}
      {activeMode === 'web' ? (
        data && (
          <WebHostSettings
            web={data.web}
            busy={busy}
            callHost={callHost}
            copyText={copyText}
            deepLink={webDeepLink}
          />
        )
      ) : !selectedModeMeta.available ? (
        <section className="host-upcoming-card">
          <div className="host-upcoming-icon" aria-hidden="true">
            <Sparkles size={22} />
          </div>
          <div className="host-upcoming-body">
            <h4>{selectedModeMeta.label}模式即将开放</h4>
            <p>
              当前已开放主机直连和 YiSpace Web。{selectedModeMeta.label} 正在完善与测试中。
            </p>
          </div>
          <button type="button" className="settings-subtle-btn" onClick={() => setActiveMode('connect')}>
            前往连接其他主机
          </button>
        </section>
      ) : activeMode === 'connect' ? (
        /* 连接其他YiSpace主机 */
        <section className="settings-section-block">
          <div className="settings-group-header-row">
            <div className="settings-group-title no-border">
              已配对的 YiSpace 主机
              <span className="host-count-pill">{remotes.length}</span>
            </div>
            <button type="button" className="host-accent-btn" disabled={busy} onClick={() => openPairModal()}>
              <Plus size={15} aria-hidden="true" />
              配对其他YiSpace主机
            </button>
          </div>

          {!remotes.length ? (
            <div className="host-empty-card">
              <div className="host-empty-card-icon" aria-hidden="true">
                <Monitor size={24} />
              </div>
              <strong>还没有配对其他 YiSpace 主机</strong>
              <p>
                在另一台 Windows 设备的「开放当前YiSpace主机」开启服务，或在 Linux 主机生成配对码后，点击下方按钮即可配对连接。
              </p>
              <button type="button" className="host-accent-btn" onClick={() => openPairModal()}>
                <Plus size={15} aria-hidden="true" />
                配对其他YiSpace主机
              </button>
            </div>
          ) : (
            <div className="host-remote-list">
              {remotes.map((host) => {
                const active = data?.context.activeHostId === host.id;
                const confirmingDelete = confirmDeleteId === host.id;
                const osLabel = hostOsLabel(host.platform);
                return (
                  <div className={`host-remote-card ${active ? 'is-active' : ''}`} key={host.id}>
                    <div className="host-remote-card-left">
                      <div className="host-avatar-status-wrap">
                        <HostAvatar value={host.avatar || 'host:desktop'} size={42} />
                        <span className={`host-avatar-dot ${host.status}`} />
                      </div>
                      <div className="host-remote-card-info">
                        <div className="host-remote-card-title">
                          <strong>{host.name}</strong>
                          {active && <span className="host-tag-active">当前所在</span>}
                          <span className={`host-inline-pill ${host.status}`}>
                            {host.status === 'online'
                              ? `在线${host.latencyMs !== undefined ? ` · ${host.latencyMs}ms` : ''}`
                              : host.status === 'connecting'
                                ? '连接中'
                                : host.status === 'reconnecting'
                                  ? '重连中'
                                  : host.status === 'revoked'
                                    ? '需重新配对'
                                    : '离线'}
                          </span>
                        </div>
                        <div className="host-remote-card-sub">
                          <span>{formatHostAddress(host.url)}</span>
                          {osLabel && <span>· {osLabel}</span>}
                          {host.appVersion && <span>· v{host.appVersion}</span>}
                          {host.status !== 'online' && host.error && (
                            <span className="host-remote-err" title={host.error}>
                              · {host.error}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="host-remote-card-actions">
                      {confirmingDelete ? (
                        <div className="host-confirm-delete">
                          <span>确认删除？</span>
                          <button
                            type="button"
                            className="danger host-compact-btn"
                            disabled={busy}
                            onClick={() => {
                              setConfirmDeleteId('');
                              void callHost('host.remote.delete', host.id, `已删除远程主机「${host.name}」`);
                            }}
                          >
                            删除
                          </button>
                          <button
                            type="button"
                            className="settings-subtle-btn host-compact-btn"
                            onClick={() => setConfirmDeleteId('')}
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <>
                          {host.status === 'revoked' ? (
                            <button
                              type="button"
                              className="host-accent-btn host-compact-btn"
                              disabled={busy}
                              onClick={() => openPairModal(host)}
                            >
                              <Link2 size={14} aria-hidden="true" />
                              重新配对
                            </button>
                          ) : (
                            <button
                              type="button"
                              className={`${active ? 'settings-subtle-btn' : 'host-accent-btn'} host-compact-btn`}
                              disabled={busy}
                              onClick={() =>
                                void callHost(
                                  'host.switch',
                                  active ? 'local' : host.id,
                                  active ? '已切回本机空间' : `正在进入「${host.name}」`,
                                )
                              }
                            >
                              <ArrowRightLeft size={14} aria-hidden="true" />
                              {active ? '切回本机' : '进入空间'}
                            </button>
                          )}
                          {host.status !== 'online' && host.status !== 'revoked' && (
                            <button
                              type="button"
                              className="host-icon-action"
                              title="重新连接"
                              disabled={busy}
                              onClick={() => void callHost('host.remote.reconnect', host.id)}
                            >
                              <RefreshCw size={15} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="host-icon-action"
                            title="编辑主机名、头像与地址"
                            disabled={busy}
                            onClick={() => openRemoteEditor(host)}
                          >
                            <Pencil size={15} />
                          </button>
                          <button
                            type="button"
                            className="host-icon-action danger-hover"
                            title="删除此主机"
                            disabled={busy}
                            onClick={() => setConfirmDeleteId(host.id)}
                          >
                            <Trash2 size={15} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        /* 开放当前YiSpace主机 */
        <section className="settings-section-block">
          <div className="settings-group-title">开放当前 YiSpace 主机</div>

          <div className="settings-row">
            <div className="settings-row-info">
              <div className="settings-row-label">
                开放当前 YiSpace 主机
                <span className={`host-inline-pill ${data?.serverStatus ?? 'stopped'}`}>
                  {data?.serverStatus === 'online'
                    ? `运行中 · ${localAddressDisplay}`
                    : data?.serverStatus === 'starting'
                      ? '启动中…'
                      : data?.serverStatus === 'error'
                        ? '启动失败'
                        : '已关闭'}
                </span>
              </div>
              <p className="settings-row-desc">
                开启后，其他 YiSpace 可通过地址与一次性配对码连接并操作当前主机的空间；公网接入建议配合 TLS 反向代理使用 WSS。
              </p>
              {data?.serverStatus === 'error' && data.serverError && (
                <p className="host-inline-error">{data.serverError}</p>
              )}
            </div>
            <button
              type="button"
              role="switch"
              aria-label="开放当前 YiSpace 主机"
              aria-checked={Boolean(localSettings?.enabled)}
              disabled={!data || busy}
              className={`wechat-switch ${localSettings?.enabled ? 'on' : ''}`}
              onClick={() => void toggleLocalServer()}
            >
              <span className="wechat-switch-thumb" />
            </button>
          </div>

          {localSettings?.enabled && data?.serverStatus === 'online' && (
            <div className="settings-row settings-row-stack">
              <div className="settings-row-top">
                <div className="settings-row-info">
                  <div className="settings-row-label">配对新设备</div>
                  <p className="settings-row-desc">
                    生成一次性配对码与配对口令，在另一台 YiSpace 选择「配对其他YiSpace主机」并粘贴即可完成配对。
                  </p>
                </div>
                <button
                  type="button"
                  className="host-accent-btn"
                  disabled={busy}
                  onClick={() => void generatePairing()}
                >
                  <KeyRound size={15} aria-hidden="true" />
                  {pairing ? '重新生成' : '生成配对码'}
                </button>
              </div>

              {pairing && (
                <div className="host-pair-ticket">
                  <div className="host-pair-ticket-qr">
                    <img src={qrCode} alt="YiSpace 主机配对二维码" />
                    <span>扫码或复制口令</span>
                  </div>
                  <div className="host-pair-ticket-info">
                    <div className="host-pair-ticket-top">
                      <span className="host-pair-ticket-label">{PAIRING_CODE_LENGTH} 位一次性配对码</span>
                      <span className="host-pair-countdown">
                        {formatCountdown(pairing.expiresAt, now)} 后过期
                      </span>
                    </div>
                    <div className="host-pair-code-row">
                      <div className="host-pair-code-display">{pairing.code}</div>
                      <button
                        type="button"
                        className="host-mini-icon-btn"
                        title="复制配对码"
                        aria-label="复制配对码"
                        onClick={() => void copyText(pairing.code, '已复制配对码')}
                      >
                        <Copy size={13} />
                      </button>
                    </div>
                    <div className="host-pair-addr-row">
                      <span>访问地址</span>
                      <code>{formatHostAddress(pairing.url)}</code>
                      <button
                        type="button"
                        className="host-mini-icon-btn"
                        title="复制地址"
                        aria-label="复制访问地址"
                        onClick={() => void copyText(formatHostAddress(pairing.url), '已复制访问地址')}
                      >
                        <Copy size={13} />
                      </button>
                    </div>
                    <div className="host-pair-ticket-actions">
                      <button
                        type="button"
                        className="host-accent-btn"
                        onClick={() => void copyText(pairing.pairString, '已复制配对口令，去另一台设备粘贴即可')}
                      >
                        <Copy size={14} aria-hidden="true" />
                        一键复制配对口令
                      </button>
                      <button
                        type="button"
                        className="settings-subtle-btn"
                        onClick={() => setPairing(undefined)}
                      >
                        收起
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Port & External URL row */}
          <div className="settings-row settings-row-stack">
            <div className="settings-row-top">
              <div className="settings-row-info">
                <div className="settings-row-label">监听端口与访问地址</div>
                <p className="settings-row-desc">
                  监听端口 {localSettings?.port ?? 17788}
                  {localSettings?.externalUrl
                    ? ` · 访问地址 ${formatHostAddress(localSettings.externalUrl)}`
                    : ' · 自动使用本机局域网 IP'}
                </p>
              </div>
              <button
                type="button"
                className="settings-subtle-btn"
                onClick={() => setEditingPort((open) => !open)}
              >
                {editingPort ? '收起' : '更改'}
              </button>
            </div>
            {editingPort && (
              <div className="host-port-editor">
                <label>
                  监听端口（1024 - 65535）
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={portDraft}
                    onChange={(e) => setPortDraft(Number(e.target.value))}
                  />
                </label>
                <label>
                  自定义访问地址（选填，支持 IP / 域名 / wss:// 反代）
                  <input
                    placeholder="留空自动识别，例如 192.168.1.20:17788 或 wss://host.example.com"
                    value={externalUrlDraft}
                    onChange={(e) => setExternalUrlDraft(e.target.value)}
                  />
                </label>
                <div className="host-port-editor-actions">
                  <button type="button" className="settings-subtle-btn" onClick={() => setEditingPort(false)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="host-accent-btn"
                    disabled={busy}
                    onClick={() => void savePortSettings()}
                  >
                    保存端口设置
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Authorized devices */}
          <div className="settings-row settings-row-stack">
            <div className="settings-row-top">
              <div className="settings-row-info">
                <div className="settings-row-label">
                  已授权访问本机的设备
                  <span className="host-count-pill">{data?.devices.length ?? 0}</span>
                </div>
                <p className="settings-row-desc">已配对成功的设备会自动保存凭证，可随时移除其访问权限。</p>
              </div>
            </div>
            {!data?.devices.length ? (
              <div className="host-empty-inline">暂无已授权的设备</div>
            ) : (
              <div className="host-sublist">
                {data.devices.map((device) => (
                  <div className="host-device-item" key={device.id}>
                    <span className="host-device-icon">
                      <PlatformIcon platform={device.platform} />
                    </span>
                    <div className="host-device-meta">
                      <strong>{device.name}</strong>
                      <small>
                        {platformLabel(device.platform)} ·{' '}
                        {device.online
                          ? '当前在线'
                          : device.lastSeenAt
                            ? `最近连接 ${new Date(device.lastSeenAt).toLocaleString()}`
                            : '离线'}
                      </small>
                    </div>
                    <span className={`host-status-dot ${device.online ? 'online' : 'offline'}`} />
                    <button
                      type="button"
                      className="host-text-danger-btn"
                      disabled={busy}
                      onClick={() => void callHost('host.device.revoke', device.id, `已移除设备「${device.name}」的授权`)}
                    >
                      移除授权
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Toast / Notice inside hosts settings */}
      {notice && (
        <div className={`host-feedback-bar ${notice.kind}`} role="status">
          {notice.kind === 'error' ? <ShieldAlert size={15} /> : <Check size={15} />}
          <span>{notice.text}</span>
          <button type="button" className="host-mini-icon-btn" aria-label="关闭提示" onClick={() => setNotice(undefined)}>
            <X size={14} />
          </button>
        </div>
      )}

      {/* Sub-modal 1: 修改本机名称与头像 */}
      {editingProfile && (
        <Modal
          title="修改本机信息"
          className="host-submodal"
          onClose={() => {
            if (!busy) setEditingProfile(false);
          }}
        >
          <form
            className="host-modal-form"
            onSubmit={(e) => {
              e.preventDefault();
              void saveProfile();
            }}
          >
            <div className="host-modal-preview">
              <HostAvatar value={profileAvatar} size={56} />
              <div>
                <strong>{profileName.trim() || '本机 YiSpace'}</strong>
                <small>其他设备配对连接你时，将看到这个主机名和头像</small>
              </div>
            </div>

            <label>
              主机名称
              <input
                autoFocus
                required
                maxLength={80}
                placeholder="例如：公司台式机、Linux 开发机"
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
              />
            </label>

            <div className="host-modal-field">
              <span className="host-modal-field-label">主机头像</span>
              <HostAvatarPicker
                value={profileAvatar}
                disabled={busy}
                onChange={setProfileAvatar}
                onUpload={() => pickCustomAvatar(setProfileAvatar)}
              />
            </div>

            <div className="host-modal-footer">
              <button
                type="button"
                className="settings-subtle-btn"
                disabled={busy}
                onClick={() => setEditingProfile(false)}
              >
                取消
              </button>
              <button type="submit" className="host-accent-btn" disabled={busy || !profileName.trim()}>
                {busy ? '保存中…' : '保存修改'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Sub-modal 2: 配对其他YiSpace主机 / 重新配对 */}
      {pairModalOpen && (
        <Modal
          title={replaceId ? '重新配对其他YiSpace主机' : '配对其他YiSpace主机'}
          className="host-submodal"
          onClose={() => {
            if (!busy) setPairModalOpen(false);
          }}
        >
          <form
            className="host-modal-form"
            onSubmit={(e) => {
              e.preventDefault();
              void submitPair();
            }}
          >
            <div className="host-pair-paste-box">
              <div className="host-pair-paste-head">
                <span>快捷配对（推荐）</span>
                <button type="button" className="host-paste-btn" onClick={() => void pasteFromClipboard()}>
                  <ClipboardPaste size={14} aria-hidden="true" />
                  从剪贴板粘贴
                </button>
              </div>
              <input
                placeholder="粘贴配对口令 yispace://pair?... 或 Linux 配对 JSON"
                value={pairText}
                onChange={(e) => parsePairInput(e.target.value)}
              />
              {parsedHint && (
                <div className="host-parsed-ok">
                  <Check size={14} /> {parsedHint}
                </div>
              )}
            </div>

            <label>
              主机地址
              <input
                required
                placeholder="192.168.1.20:17788 或 wss://host.example.com"
                value={pairUrl}
                onChange={(e) => {
                  const value = e.target.value;
                  if (applyPairPayload(value, true)) {
                    setPairText(value.trim());
                    return;
                  }
                  setPairUrl(value);
                }}
              />
              <small className="host-field-hint">支持 Windows / Linux 主机的 IP:端口、ws:// 或 wss:// 反代地址</small>
            </label>

            <label>
              {PAIRING_CODE_LENGTH} 位配对码
              <input
                required
                className="host-code-input"
                placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"
                value={pairCode}
                onChange={(e) => {
                  const value = e.target.value;
                  if (applyPairPayload(value, true)) {
                    setPairText(value.trim());
                    return;
                  }
                  setPairCode(formatPairingCode(value));
                }}
              />
            </label>

            <label>
              备注主机名（选填）
              <input
                maxLength={80}
                placeholder="留空则自动使用对方设置的主机名"
                value={pairName}
                onChange={(e) => setPairName(e.target.value)}
              />
            </label>

            <div className="host-modal-field">
              <span className="host-modal-field-label">主机头像（选填，留默认将优先同步对方头像）</span>
              <HostAvatarPicker
                value={pairAvatar}
                disabled={busy}
                onChange={setPairAvatar}
                onUpload={() => pickCustomAvatar(setPairAvatar)}
              />
            </div>

            {pairError && (
              <div className="host-modal-error" role="alert">
                <ShieldAlert size={15} />
                <span>{pairError}</span>
              </div>
            )}

            <div className="host-modal-footer">
              <button
                type="button"
                className="settings-subtle-btn"
                disabled={busy}
                onClick={() => setPairModalOpen(false)}
              >
                取消
              </button>
              <button
                type="submit"
                className="host-accent-btn"
                disabled={busy || !pairUrl.trim() || !normalizePairingCode(pairCode)}
              >
                <Link2 size={15} aria-hidden="true" />
                {busy ? '正在配对连接…' : '配对并连接'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Sub-modal 3: 编辑远程主机（名称 + 头像 + 地址） */}
      {editingRemote && (
        <Modal
          title="编辑远程主机"
          className="host-submodal"
          onClose={() => {
            if (!busy) setEditingRemote(undefined);
          }}
        >
          <form
            className="host-modal-form"
            onSubmit={(e) => {
              e.preventDefault();
              void saveRemoteEdit();
            }}
          >
            <div className="host-modal-preview">
              <HostAvatar value={remoteAvatarDraft} size={52} />
              <div>
                <strong>{remoteNameDraft.trim() || editingRemote.name}</strong>
                <small>{remoteUrlDraft || formatHostAddress(editingRemote.url)}</small>
              </div>
            </div>

            <label>
              主机名称
              <input
                autoFocus
                required
                maxLength={80}
                value={remoteNameDraft}
                onChange={(e) => setRemoteNameDraft(e.target.value)}
              />
            </label>

            <label>
              主机地址
              <input
                required
                placeholder="192.168.1.20:17788 或 wss://host.example.com"
                value={remoteUrlDraft}
                onChange={(e) => setRemoteUrlDraft(e.target.value)}
              />
              <small className="host-field-hint">修改地址后会断开当前连接，需重新连接；仅修改名称或头像不会断开。</small>
            </label>

            <div className="host-modal-field">
              <span className="host-modal-field-label">主机头像</span>
              <HostAvatarPicker
                value={remoteAvatarDraft}
                disabled={busy}
                onChange={setRemoteAvatarDraft}
                onUpload={() => pickCustomAvatar(setRemoteAvatarDraft)}
              />
            </div>

            {remoteEditError && (
              <div className="host-modal-error" role="alert">
                <ShieldAlert size={15} />
                <span>{remoteEditError}</span>
              </div>
            )}

            <div className="host-modal-footer spread">
              <button
                type="button"
                className="settings-subtle-btn"
                disabled={busy}
                onClick={() => {
                  const target = editingRemote;
                  setEditingRemote(undefined);
                  openPairModal(target);
                }}
              >
                <Link2 size={14} aria-hidden="true" />
                重新配对
              </button>
              <div className="host-modal-footer-right">
                <button
                  type="button"
                  className="settings-subtle-btn"
                  disabled={busy}
                  onClick={() => setEditingRemote(undefined)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="host-accent-btn"
                  disabled={busy || !remoteNameDraft.trim() || !remoteUrlDraft.trim()}
                >
                  {busy ? '保存中…' : '保存修改'}
                </button>
              </div>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
