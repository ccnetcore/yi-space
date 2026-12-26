import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Link2,
  RefreshCw,
} from 'lucide-react';
import qrcode from 'qrcode-generator';
import { WebLicenseInfo } from './web-license-info';
import { trackLearning } from './learning-tracker';
import {
  DEFAULT_WEB_ORIGIN,
  WEB_CONTACT_URL,
  generateWebPassword,
  parseWebInviteLink,
  validateWebPassword,
  type WebHostStatus,
} from '../shared/remote-host';

const labels: Record<WebHostStatus['status'], string> = {
  stopped: '未连接',
  connecting: '连接中',
  online: '已连接',
  reconnecting: '重连中',
  error: '连接失败',
  replaced: '已被替换',
  expired: '授权已到期',
  disabled: '授权已禁用',
};

export interface WebHostDeepLink {
  id: number;
  origin?: string;
  invite: string;
  raw: string;
}

interface Props {
  web: WebHostStatus;
  busy: boolean;
  deepLink?: WebHostDeepLink;
  callHost: (method: string, input?: unknown, successText?: string) => Promise<unknown>;
  copyText: (value: string, label: string) => Promise<void>;
}

export function WebHostSettings({ web, busy, deepLink, callHost, copyText }: Props) {
  const isConfigured = Boolean(web.origin);
  const [editing, setEditing] = useState(false);
  const [forgetting, setForgetting] = useState(false);

  const [showManualPaste, setShowManualPaste] = useState(false);
  const [linkText, setLinkText] = useState('');
  const [parsedOk, setParsedOk] = useState(false);
  const [pasteError, setPasteError] = useState('');

  const [origin, setOrigin] = useState(web.origin || DEFAULT_WEB_ORIGIN);
  const [invite, setInvite] = useState('');
  const [showInvite, setShowInvite] = useState(false);

  const [username, setUsername] = useState(web.username ?? '');
  const [passwordDraft, setPasswordDraft] = useState(() => (web.origin ? '' : generateWebPassword()));
  const [showPassword, setShowPassword] = useState(true);
  const [savedPassword, setSavedPassword] = useState('');
  const handledDeepLinkId = useRef(0);

  const showForm = editing || !isConfigured;
  const isEditingExisting = editing && isConfigured;
  const serviceReady = Boolean(origin.trim()) && (isEditingExisting || Boolean(invite.trim()));

  useEffect(() => {
    if (!deepLink || handledDeepLinkId.current === deepLink.id) return;
    handledDeepLinkId.current = deepLink.id;
    if (isConfigured) {
      setEditing(true);
      setUsername((prev) => prev || web.username || '');
      setPasswordDraft('');
    } else {
      setPasswordDraft((prev) => prev || generateWebPassword());
    }
    setForgetting(false);
    setShowManualPaste(false);
    setLinkText(deepLink.raw);
    if (deepLink.origin) setOrigin(deepLink.origin);
    setInvite(deepLink.invite);
    setParsedOk(true);
    setPasteError('');
  }, [deepLink, isConfigured, web.username]);

  const qr = useMemo(() => {
    if (!web.address) return '';
    try {
      if (['127.0.0.1', 'localhost', '[::1]'].includes(new URL(web.address).hostname)) return '';
    } catch {
      return '';
    }
    const code = qrcode(0, 'M');
    code.addData(web.address);
    code.make();
    return code.createDataURL(4, 12);
  }, [web.address]);

  useEffect(() => {
    if (!savedPassword) return;
    const timer = setTimeout(() => setSavedPassword(''), 60000);
    return () => clearTimeout(timer);
  }, [savedPassword]);

  const passwordValidation = useMemo(() => {
    if (isEditingExisting && !passwordDraft) return null;
    return validateWebPassword(passwordDraft);
  }, [isEditingExisting, passwordDraft]);

  function resetForm() {
    setEditing(false);
    setShowManualPaste(false);
    setLinkText('');
    setParsedOk(false);
    setPasteError('');
    setInvite('');
    setPasswordDraft(isConfigured ? '' : generateWebPassword());
  }

  function applyLink(raw: string, silentIfPlain = false) {
    setPasteError('');
    const parsed = parseWebInviteLink(raw);
    if (!parsed) {
      setParsedOk(false);
      if (!silentIfPlain && raw.trim()) {
        setPasteError('未识别到有效链接，支持粘贴服务端生成的 yispace://web?... 或带授权码的网址');
      }
      return false;
    }
    if (parsed.origin) setOrigin(parsed.origin);
    setInvite(parsed.invite);
    setParsedOk(true);
    return true;
  }

  function handleLinkInput(value: string) {
    setLinkText(value);
    if (!value.trim()) {
      setParsedOk(false);
      setPasteError('');
      return;
    }
    applyLink(value, false);
  }

  async function pasteFromClipboard() {
    setPasteError('');
    try {
      const text = await window.yispace.call<string>('clipboard.readText');
      if (!text?.trim()) {
        setShowManualPaste(true);
        setPasteError('剪贴板为空，请先复制服务端生成的授权链接');
        return;
      }
      setLinkText(text.trim());
      if (applyLink(text, false)) {
        setShowManualPaste(false);
      } else {
        setShowManualPaste(true);
      }
    } catch {
      setShowManualPaste(true);
      setPasteError('无法读取剪贴板，请手动粘贴到下方输入框');
    }
  }

  async function submitConfig() {
    setSavedPassword('');
    const trimmedOrigin = origin.trim() || DEFAULT_WEB_ORIGIN;
    const trimmedInvite = invite.trim();
    const trimmedUsername = username.trim();
    const payload: Record<string, unknown> = {
      origin: trimmedOrigin,
      username: trimmedUsername,
    };
    if (trimmedInvite) payload.invite = trimmedInvite;
    if (isEditingExisting && !passwordDraft) {
      payload.keepPassword = true;
    } else {
      payload.password = passwordDraft;
    }
    const result = (await callHost('host.web.configure', payload, 'YiSpace Web 已连接')) as
      | { password: string }
      | undefined;
    if (!result) return;
    trackLearning('web_paired');
    setEditing(false);
    setShowManualPaste(false);
    setLinkText('');
    setParsedOk(false);
    setPasteError('');
    setInvite('');
    setPasswordDraft('');
    if (result.password) setSavedPassword(result.password);
  }

  async function rotatePassword() {
    setSavedPassword('');
    const result = (await callHost('host.web.password', undefined, '已重新生成登录密码')) as
      | { password: string }
      | undefined;
    if (!result) return;
    if (result.password) setSavedPassword(result.password);
  }

  const canSubmit =
    !busy &&
    serviceReady &&
    Boolean(username.trim()) &&
    (isEditingExisting && !passwordDraft ? true : Boolean(passwordValidation?.ok));

  return (
    <section className="settings-section-block">
      <div className="settings-group-header-row">
        <div className="settings-group-title no-border">
          YiSpace Web 服务
          <span className={`host-inline-pill ${web.status}`}>{labels[web.status]}</span>
        </div>
        {isConfigured && (
          <button
            type="button"
            role="switch"
            aria-checked={web.enabled}
            aria-label="开启 YiSpace Web"
            className={`wechat-switch ${web.enabled ? 'on' : ''}`}
            disabled={busy}
            onClick={() => {
              setSavedPassword('');
              void callHost('host.web.enabled', !web.enabled);
            }}
          >
            <span className="wechat-switch-thumb" />
          </button>
        )}
      </div>

      {web.error && (
        <p className="host-modal-error host-web-error" role="alert">
          {web.error}
        </p>
      )}

      {showForm ? (
        <form
          className="host-web-setup"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit) void submitConfig();
          }}
        >
          {/* Group 1: 服务地址 + Web 服务授权码 */}
          <div className="host-web-group">
            <div className="host-web-group-head">
              <span className="host-web-group-title">服务配置</span>
              <div className="host-web-quick-actions">
                <button
                  type="button"
                  className="host-paste-btn"
                  disabled={busy}
                  onClick={() => void pasteFromClipboard()}
                >
                  <ClipboardPaste size={13} aria-hidden="true" />
                  从剪贴板粘贴链接
                </button>
                <button
                  type="button"
                  className="host-paste-toggle-btn"
                  disabled={busy}
                  aria-expanded={showManualPaste}
                  onClick={() => {
                    setShowManualPaste((open) => !open);
                    setPasteError('');
                  }}
                >
                  <Link2 size={12} aria-hidden="true" />
                  {showManualPaste ? '收起' : '手动粘贴'}
                </button>
              </div>
            </div>

            {showManualPaste && (
              <div className="host-web-paste-row">
                <input
                  type="text"
                  autoFocus
                  aria-label="粘贴授权链接"
                  placeholder="快捷导入：粘贴 yispace://web?... 链接自动填充下方字段"
                  value={linkText}
                  onChange={(event) => handleLinkInput(event.target.value)}
                />
              </div>
            )}

            {parsedOk && (
              <div className="host-parsed-ok">
                <Check size={14} aria-hidden="true" /> 已自动识别服务地址与授权码
              </div>
            )}
            {pasteError && <div className="host-web-field-error">{pasteError}</div>}

            <div className="host-web-grid">
              <label>
                服务地址
                <input
                  required
                  type="text"
                  autoComplete="off"
                  placeholder={DEFAULT_WEB_ORIGIN}
                  value={origin}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (applyLink(value, true)) {
                      setLinkText(value.trim());
                      return;
                    }
                    setOrigin(value);
                  }}
                />
              </label>
              <label>
                Web 服务授权码
                <div className="host-web-input-wrap">
                  <input
                    required={!isEditingExisting}
                    type={showInvite ? 'text' : 'password'}
                    autoComplete="off"
                    maxLength={256}
                    placeholder={isEditingExisting ? '留空保持当前授权码' : '输入 Web 服务授权码'}
                    value={invite}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (applyLink(value, true)) {
                        setLinkText(value.trim());
                        return;
                      }
                      setInvite(value);
                    }}
                  />
                  <button
                    type="button"
                    className="host-web-input-btn"
                    title={showInvite ? '隐藏授权码' : '显示授权码'}
                    aria-label={showInvite ? '隐藏授权码' : '显示授权码'}
                    onClick={() => setShowInvite((visible) => !visible)}
                  >
                    {showInvite ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
                <span className="host-web-field-hint">
                  <span>授权码来源请通过官网获取</span>
                  <button
                    type="button"
                    className="host-web-inline-link"
                    onClick={() => void callHost('link.open', WEB_CONTACT_URL)}
                  >
                    联系我们
                    <ExternalLink size={11} aria-hidden="true" />
                  </button>
                </span>
              </label>
            </div>
          </div>

          {/* Group 2: Web 登录安全设置（填完服务地址和授权码后展示） */}
          {serviceReady ? (
            <div className="host-web-group">
              <div className="host-web-group-head">
                <span className="host-web-group-title">Web 登录安全设置</span>
              </div>

              <div className="host-web-grid host-web-account-grid">
                <label>
                  登录用户名
                  <input
                    required
                    type="text"
                    maxLength={64}
                    autoComplete="off"
                    placeholder="填写网页登录用户名"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                  />
                </label>
                <label>
                  登录密码
                  <div className="host-web-input-wrap">
                    <input
                      required={!isEditingExisting}
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="off"
                      maxLength={128}
                      className="host-web-password-input"
                      placeholder={isEditingExisting ? '留空保持当前密码' : '12 位以上，含大小写与特殊字符'}
                      value={passwordDraft}
                      onChange={(event) => setPasswordDraft(event.target.value)}
                    />
                    <button
                      type="button"
                      className="host-web-input-btn"
                      title={showPassword ? '隐藏密码' : '显示密码'}
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowPassword((visible) => !visible)}
                    >
                      {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                    <button
                      type="button"
                      className="host-web-input-btn"
                      title="重新生成强密码"
                      aria-label="重新生成密码"
                      onClick={() => {
                        setPasswordDraft(generateWebPassword());
                        setShowPassword(true);
                      }}
                    >
                      <RefreshCw size={14} />
                    </button>
                    {passwordDraft && (
                      <button
                        type="button"
                        className="host-web-input-btn"
                        title="复制密码"
                        aria-label="复制密码"
                        onClick={() => void copyText(passwordDraft, '已复制登录密码')}
                      >
                        <Copy size={14} />
                      </button>
                    )}
                  </div>
                  {passwordValidation ? (
                    <span className={`host-web-password-hint ${passwordValidation.ok ? 'ok' : 'invalid'}`}>
                      {passwordValidation.ok
                        ? `已生成强密码（${passwordDraft.length} 位，可直接修改）`
                        : passwordValidation.message}
                    </span>
                  ) : (
                    <span className="host-web-password-hint">留空保持当前密码，或点击右侧刷新重新生成</span>
                  )}
                </label>
              </div>
            </div>
          ) : (
            <p className="host-web-step-hint">
              请先填写服务地址和 Web 服务授权码，完成后即可配置 Web 登录安全设置。
            </p>
          )}

          {(serviceReady || isEditingExisting) && (
            <div className="host-web-form-footer">
              {isEditingExisting && (
                <button type="button" className="settings-subtle-btn" disabled={busy} onClick={resetForm}>
                  取消
                </button>
              )}
              {serviceReady && (
                <button type="submit" className="host-accent-btn" disabled={!canSubmit}>
                  {busy ? '正在连接…' : '保存并连接'}
                </button>
              )}
            </div>
          )}
        </form>
      ) : (
        <div className="host-web-connected">
          {web.license && <WebLicenseInfo license={web.license} />}
          <div className="host-web-summary-bar">
            <div className="host-web-summary-item">
              <span>服务地址</span>
              <strong>{web.origin}</strong>
            </div>
            <div className="host-web-summary-item">
              <span>登录用户名</span>
              <strong>{web.username}</strong>
            </div>
          </div>

          {web.address && web.status === 'online' && (
            <div className="host-pair-ticket">
              {qr && (
                <div className="host-pair-ticket-qr">
                  <img src={qr} alt="网页访问地址二维码" />
                  <span>扫码打开网页</span>
                </div>
              )}
              <div className="host-pair-ticket-info">
                <div className="settings-row-label">专属访问地址</div>
                <code className="host-web-url">{web.address}</code>
                <div className="host-pair-ticket-actions">
                  <button
                    type="button"
                    className="host-accent-btn"
                    onClick={() => void copyText(web.address!, '已复制专属访问地址')}
                  >
                    <Copy size={14} />
                    复制地址
                  </button>
                  <button
                    type="button"
                    className="settings-subtle-btn"
                    onClick={() => {
                      trackLearning('web_opened', ['web_paired']);
                      void callHost('link.open', web.address);
                    }}
                  >
                    <ExternalLink size={14} />
                    打开网页
                  </button>
                </div>
              </div>
            </div>
          )}

          {savedPassword && web.enabled && (
            <div className="host-web-password-banner" aria-live="polite">
              <div className="host-web-password-banner-info">
                <span>登录密码 · 60 秒后隐藏</span>
                <code className="host-web-url">{savedPassword}</code>
              </div>
              <div className="host-pair-ticket-actions">
                <button
                  type="button"
                  className="host-accent-btn"
                  onClick={() => void copyText(savedPassword, '已复制登录密码')}
                >
                  <Copy size={14} />
                  复制密码
                </button>
                <button type="button" className="settings-subtle-btn" onClick={() => setSavedPassword('')}>
                  隐藏
                </button>
              </div>
            </div>
          )}

          <div className="settings-row">
            <div className="settings-row-info">
              <div className="settings-row-label">允许网页操作终端与桌面端</div>
              <p className="settings-row-desc">开启后可在网页端使用终端与 ACP 交互，仅对可信服务开启。</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="允许网页操作终端与桌面端"
              aria-checked={web.workAccess}
              className={`wechat-switch ${web.workAccess ? 'on' : ''}`}
              disabled={busy}
              onClick={() => void callHost('host.web.workAccess', !web.workAccess)}
            >
              <span className="wechat-switch-thumb" />
            </button>
          </div>

          <div className="host-pair-ticket-actions">
            {web.enabled && web.status !== 'online' && (
              <button
                type="button"
                className="host-accent-btn"
                disabled={busy}
                onClick={() => void callHost('host.web.enabled', true)}
              >
                <RefreshCw size={14} />
                立即重连
              </button>
            )}
            <button
              type="button"
              className="settings-subtle-btn"
              disabled={busy}
              onClick={() => {
                setOrigin(web.origin || DEFAULT_WEB_ORIGIN);
                setUsername(web.username ?? '');
                setInvite('');
                setPasswordDraft('');
                setShowManualPaste(false);
                setLinkText('');
                setParsedOk(false);
                setPasteError('');
                setForgetting(false);
                setEditing(true);
              }}
            >
              修改配置
            </button>
            {web.status === 'online' && (
              <button
                type="button"
                className="settings-subtle-btn"
                disabled={busy}
                onClick={() => void rotatePassword()}
              >
                重置密码
              </button>
            )}
            {forgetting ? (
              <>
                <button
                  type="button"
                  className="host-text-danger-btn"
                  disabled={busy}
                  onClick={async () => {
                    if (await callHost('host.web.forget')) {
                      setOrigin(DEFAULT_WEB_ORIGIN);
                      setUsername('');
                      setInvite('');
                      setPasswordDraft(generateWebPassword());
                      setShowPassword(true);
                      setSavedPassword('');
                      setForgetting(false);
                    }
                  }}
                >
                  确认清除
                </button>
                <button type="button" className="settings-subtle-btn" onClick={() => setForgetting(false)}>
                  取消
                </button>
              </>
            ) : (
              <button
                type="button"
                className="host-text-danger-btn"
                disabled={busy}
                onClick={() => setForgetting(true)}
              >
                清除配置
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}