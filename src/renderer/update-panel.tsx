import { createElement, Fragment, useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, CheckCircle2, ChevronRight, Download, ExternalLink, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MessageLink } from './message-link';
import type { UpdateState } from '../shared/types';
import { GITHUB_RELEASES_URL, type UpdateSource } from '../shared/update-source';
import { Modal, type Act } from './ui';
import { fileSize } from './file-card';
import './update-panel.css';

const noteTags = new Set([
  'p',
  'div',
  'span',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'strong',
  'b',
  'em',
  'i',
  'del',
  'pre',
  'code',
  'blockquote',
  'br',
  'hr',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'details',
  'summary',
]);
const hiddenTags = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'form',
  'meta',
  'link',
]);

function ReleaseNotes({ value, act }: { value: string; act: Act }) {
  const html = useMemo(() => {
    if (!/<\/?(?:p|div|h[1-6]|ul|ol|li|br|pre|strong|a)\b[^>]*>/i.test(value)) return null;
    // Parse in an inert template, then render only known elements without source attributes.
    // GitHub's Atom feed provides HTML; other updater metadata may provide Markdown.
    const template = document.createElement('template');
    template.innerHTML = value;
    return template.content;
  }, [value]);
  const link = (href: string | undefined, children: ReactNode, key?: number) =>
    href && /^https?:\/\//i.test(href) ? (
      <MessageLink key={key} href={href}>
        {children}
      </MessageLink>
    ) : (
      <Fragment key={key}>{children}</Fragment>
    );
  const renderNode = (node: Node, key: number): ReactNode => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    if (hiddenTags.has(tag)) return null;
    if (tag === 'img') return element.getAttribute('alt');
    if (tag === 'input')
      return element.getAttribute('type') === 'checkbox'
        ? element.hasAttribute('checked')
          ? '☑ '
          : '☐ '
        : null;
    const children = Array.from(element.childNodes, renderNode);
    if (tag === 'a') return link(element.getAttribute('href') ?? undefined, children, key);
    if (!noteTags.has(tag)) return <Fragment key={key}>{children}</Fragment>;
    return tag === 'br' || tag === 'hr' ? createElement(tag, { key }) : createElement(tag, { key }, children);
  };
  return (
    <div className="release-notes-body">
      {html ? (
        Array.from(html.childNodes, renderNode)
      ) : (
        <Markdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          components={{
            a: ({ href, children }) => link(href, children),
            img: ({ alt }) => <span>{alt}</span>,
          }}
        >
          {value || '此版本暂未提供更新说明。'}
        </Markdown>
      )}
    </div>
  );
}

export function UpdatePanel({
  update,
  currentVersion,
  act,
  onClose,
}: {
  update: UpdateState;
  currentVersion: string;
  act: Act;
  onClose?: () => void;
}) {
  const [pending, setPending] = useState(false);
  const busy = pending || ['checking', 'downloading', 'installing'].includes(update.status);
  const download =
    update.status === 'available' || (update.status === 'error' && update.retry === 'download');
  const ready = update.status === 'downloaded';
  const source = update.source ?? 'default';
  const title = {
    idle: update.checkedAt ? '当前已是最新版本' : '启动时及每小时自动检查更新',
    checking: '正在检查更新…',
    available: '发现新版本',
    downloading: '正在下载更新',
    downloaded: '更新已准备好',
    installing: '正在安装，即将重启…',
    error: update.retry === 'download' ? '下载暂时中断' : '暂时无法检查更新',
  }[update.status];
  const action = async (method: string) => {
    if (pending) return;
    setPending(true);
    try {
      await act(method);
    } finally {
      setPending(false);
    }
  };
  const changeSource = async (next: UpdateSource) => {
    if (busy || source === next) return;
    setPending(true);
    try {
      if (await act('update.source', next)) await act('update.check');
    } finally {
      setPending(false);
    }
  };
  const percent = Math.max(0, Math.min(100, update.percent ?? 0));
  const date = update.releaseDate ? new Date(update.releaseDate) : undefined;
  return (
    <div className="update-panel">
      <fieldset className="update-source" disabled={busy}>
        <legend>下载线路</legend>
        <div className="update-source-options">
          {(
            [
              ['default', '默认线路（推荐）'],
              ['github', 'GitHub 备用'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className={source === value ? 'selected' : ''}>
              <input
                type="radio"
                name={onClose ? 'notice-source' : 'settings-source'}
                value={value}
                checked={source === value}
                onChange={() => void changeSource(value)}
              />
              {label}
            </label>
          ))}
        </div>
        {source === 'github' && (
          <button className="update-repository" onClick={() => void act('link.open', GITHUB_RELEASES_URL)}>
            github.com/ccnetcore/yi-space <ExternalLink size={12} />
          </button>
        )}
      </fieldset>
      <div className="update-heading">
        <div className={`update-symbol ${ready ? 'ready' : ''}`}>
          {busy ? (
            <LoaderCircle className="update-spinner" size={24} />
          ) : ready ? (
            <CheckCircle2 size={24} />
          ) : (
            <Sparkles size={24} />
          )}
        </div>
        <div>
          <h3>{title}</h3>
          <p>
            当前 v{currentVersion}
            {update.version && (
              <>
                {' '}
                <span aria-hidden="true">→</span> <strong>v{update.version}</strong>
              </>
            )}
          </p>
        </div>
      </div>
      {update.version && (
        <section className="release-notes" aria-label="更新内容">
          <header>
            <strong>本次更新</strong>
            {date && !Number.isNaN(date.getTime()) && (
              <time dateTime={update.releaseDate}>{date.toLocaleDateString('zh-CN')}</time>
            )}
          </header>
          <ReleaseNotes value={update.releaseNotes ?? ''} act={act} />
        </section>
      )}
      {(update.status === 'downloading' || ready) && (
        <div className="update-progress" aria-label="更新下载进度">
          <div className="update-progress-label" aria-live="polite">
            <span>{ready ? '已通过校验，安装时需要管理员授权' : percent >= 100 ? '正在校验安装包…' : '正在下载'}</span>
            <strong>{percent.toFixed(1)}%</strong>
          </div>
          <progress aria-label="下载进度" value={percent} max={100} />
          {update.status === 'downloading' && (
            <div className="update-transfer">
              <span>
                {fileSize(update.transferred ?? 0)}
                {update.total ? ` / ${fileSize(update.total)}` : ''}
              </span>
              <span>{update.bytesPerSecond ? `${fileSize(update.bytesPerSecond)}/s` : '正在准备…'}</span>
            </div>
          )}
        </div>
      )}
      {update.error && (
        <p className="update-error" role="alert">
          {update.error}
        </p>
      )}
      <div className="update-actions">
        <button className="update-history" onClick={() => void act('update.page')}>
          <ExternalLink size={14} />
          下载与历史版本
        </button>
        {onClose && (
          <button onClick={onClose}>{update.status === 'downloading' ? '后台下载' : '稍后再说'}</button>
        )}
        {download ? (
          <>
            <button
              title="跳过增量下载，直接下载完整安装包"
              disabled={busy}
              onClick={() => void action('update.download.full')}
            >
              全量下载
              {!!update.total && <span className="update-download-size">{fileSize(update.total)}</span>}
            </button>
            <button className="primary" disabled={busy} onClick={() => void action('update.download')}>
              <Download size={16} />
              {update.status === 'error' ? '重试增量下载' : '增量下载'}
            </button>
          </>
        ) : ready ? (
          <button className="primary" disabled={busy} onClick={() => void action('update.install')}>
            <RefreshCw size={16} />
            安装并重启
          </button>
        ) : update.status !== 'downloading' && update.status !== 'installing' ? (
          <button className="primary" disabled={busy} onClick={() => void action('update.check')}>
            <RefreshCw size={16} />
            {busy ? '正在检查…' : update.status === 'error' ? '重试' : '检查更新'}
          </button>
        ) : null}
      </div>
      <p className="update-footnote">
        {ready
          ? '如有任务或终端仍在运行，可在安装时选择停止并立即更新。'
          : download
            ? '默认尝试增量下载，失败时会自动改为全量下载。'
            : update.version
              ? '可继续使用应用，下载完成后再安装。'
              : '发现新版本时会提醒你。'}
      </p>
    </div>
  );
}

export function UpdateNotice({
  update,
  currentVersion,
  act,
}: {
  update: UpdateState;
  currentVersion: string;
  act: Act;
}) {
  const [details, setDetails] = useState(false);
  const [updating, setUpdating] = useState(false);
  if (details) {
    const close = () => {
      setDetails(false);
      if (update.reminder && update.version) void act('update.later', update.version);
    };
    return (
      <Modal title="YiSpace 更新" className="update-modal" onClose={close}>
        <UpdatePanel update={update} currentVersion={currentVersion} act={act} onClose={close} />
      </Modal>
    );
  }
  if (!update.reminder || !update.version || update.status === 'installing') return null;
  const downloading = update.status === 'downloading';
  const ready = update.status === 'downloaded';
  const install = async () => {
    if (updating) return;
    setUpdating(true);
    try {
      await act('update.now', update.version);
    } finally {
      setUpdating(false);
    }
  };
  const percent = Math.max(0, Math.min(100, update.percent ?? 0));
  return (
    <aside
      className={`update-reminder${downloading ? ' is-downloading' : ready ? ' is-ready' : update.error ? ' is-error' : ''}`}
      aria-label="新版本提醒"
    >
      <div className="update-reminder-head">
        <div
          className={`update-reminder-icon${ready ? ' is-ready' : downloading ? ' is-downloading' : ''}`}
          aria-hidden="true"
        >
          {downloading ? (
            <LoaderCircle className="update-spinner" size={16} />
          ) : ready ? (
            <CheckCircle2 size={16} />
          ) : (
            <Sparkles size={16} />
          )}
        </div>
        <div className="update-reminder-meta">
          <div className="update-reminder-title-row">
            <strong aria-live="polite">
              {downloading ? '正在下载更新' : ready ? '更新已准备好' : 'YiSpace 有新版本'}
            </strong>
            <button type="button" className="update-reminder-details" onClick={() => setDetails(true)}>
              更新内容
              <ChevronRight size={12} aria-hidden="true" />
            </button>
          </div>
          <p className="update-reminder-version">
            <span>当前 v{currentVersion}</span>
            <ArrowRight size={11} aria-hidden="true" />
            <span className="update-reminder-badge">v{update.version}</span>
          </p>
        </div>
      </div>
      {downloading && (
        <div className="update-reminder-progress">
          <div className="update-reminder-progress-meta">
            <span>
              {percent >= 100
                ? '正在校验安装包…'
                : update.bytesPerSecond
                  ? `${fileSize(update.transferred ?? 0)}${update.total ? ` / ${fileSize(update.total)}` : ''} · ${fileSize(update.bytesPerSecond)}/s`
                  : updating
                    ? '下载并校验后将安装并重启'
                    : '正在准备下载…'}
            </span>
            <strong>{percent.toFixed(1)}%</strong>
          </div>
          <progress aria-label="更新下载进度" max={100} value={percent} />
        </div>
      )}
      {update.error && (
        <p role="alert" className="update-reminder-error">
          {update.error}
        </p>
      )}
      <div className="update-reminder-actions">
        {downloading ? (
          <>
            <span className="update-reminder-hint">
              {updating ? '完成后自动安装重启' : '可切换后台继续下载'}
            </span>
            <button
              type="button"
              className="update-reminder-btn"
              onClick={() => void act('update.later', update.version)}
            >
              隐藏进度
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="update-reminder-link"
              disabled={updating}
              onClick={() => void act('update.ignore', update.version)}
            >
              该版本不再提示
            </button>
            <div className="update-reminder-primary-group">
              <button
                type="button"
                className="update-reminder-btn"
                disabled={updating}
                onClick={() => void act('update.later', update.version)}
              >
                暂不更新
              </button>
              <button
                type="button"
                className="update-reminder-btn primary"
                disabled={updating}
                onClick={() => void install()}
              >
                {updating ? (
                  <LoaderCircle className="update-spinner" size={13} aria-hidden="true" />
                ) : ready ? (
                  <RefreshCw size={13} aria-hidden="true" />
                ) : (
                  <Download size={13} aria-hidden="true" />
                )}
                立即更新
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
