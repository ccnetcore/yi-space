import {
  useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { X, Bot, FolderOpen, Download, ZoomIn, ZoomOut, Maximize } from 'lucide-react';
import type { Attachment, Interaction } from '../shared/types';
import { statusLabels } from '../shared/types';
import { FileGlyph, fileSize } from './file-card';
import { CopyButton } from './copy-button';
import { useImageZoom } from './use-image-zoom';
import { avatarImage, defaultAvatar } from '../shared/presets';
import { useI18n } from './i18n';
export type Act = (method: string, input?: unknown) => Promise<any>;
export function TaskResultBadge({ count }: { count: number }) {
  const { t } = useI18n();
  if (!count) return null;
  const label = t('app.badge.completedTasks', { count });
  return (
    <i className="unread task-result-badge" role="img" aria-label={label} title={label}>
      {count > 99 ? '99+' : count}
    </i>
  );
}
export function Avatar({ value = defaultAvatar, size = 42 }: { value?: string; size?: number }) {
  const { t } = useI18n();
  const image = avatarImage(value);
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.45 }}>
      {image ? <img src={image} alt={t('common.avatar')} /> : value}
    </span>
  );
}
export function IconButton({
  title,
  onClick,
  children,
  active = false,
  disabled = false,
}: {
  title: string;
  onClick: () => void;
  children: ReactNode;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={title}
      title={title}
      className={`icon-button ${active ? 'active' : ''}`}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
export function Modal({
  title,
  children,
  onClose,
  wide = false,
  hideHeader = false,
  className = '',
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  hideHeader?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const backdrop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        [...document.querySelectorAll('.modal-backdrop')].at(-1) === backdrop.current &&
        !document.querySelector('[popover]:popover-open:not([popover="manual"]), select:open')
      ) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [onClose]);
  return (
    <div
      ref={backdrop}
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className={`modal ${wide ? 'wide' : ''} ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        {!hideHeader && (
          <header className="modal-header">
            <h2>{title}</h2>
            <IconButton title={t('common.closePanel')} onClick={onClose}>
              <X size={20} />
            </IconButton>
          </header>
        )}
        {children}
      </section>
    </div>
  );
}
export function ConfirmAction({ title, children, label, onClose, onConfirm }: {
  title: string;
  children: ReactNode;
  label: string;
  onClose: () => void;
  onConfirm: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={() => { if (!busy) onClose(); }}>
      <div className="workbench-form">
        {children}
        <div className="button-row">
          <button autoFocus disabled={busy} onClick={onClose}>取消</button>
          <button className="danger" disabled={busy} onClick={async () => {
            setBusy(true);
            try {
              if (await onConfirm()) onClose();
            } finally {
              setBusy(false);
            }
          }}>{label}</button>
        </div>
      </div>
    </Modal>
  );
}

export function Empty({ title, detail, children }: { title: string; detail?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Bot size={42} strokeWidth={1.2} />
      </div>
      <h2>{title}</h2>
      {detail && <p>{detail}</p>}
      {children}
    </div>
  );
}
export function Badge({ status }: { status: string }) {
  return <span className={`badge ${status}`}>{statusLabels[status] ?? status}</span>;
}

type PreviewImage = { src: string; name: string; width: number; height: number };

function ImagePreview({ image, onClose }: { image: PreviewImage; onClose: () => void }) {
  const zoom = useImageZoom(image.width, image.height);
  const { scale, left, top } = zoom.view;
  const viewport = zoom.viewport;
  const toolbar = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const trigger = document.activeElement;
    viewport.current?.focus();
    return () => {
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  }, [viewport]);

  function handleKey(event: ReactKeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Tab') {
      const first = toolbar.current?.querySelector<HTMLButtonElement>('button:enabled');
      if (event.shiftKey && event.target === first) viewport.current?.focus();
      else if (!event.shiftKey && event.target === viewport.current) first?.focus();
      else return;
    } else if (event.key === '+' || event.key === '=') zoom.zoomIn();
    else if (event.key === '-') zoom.zoomOut();
    else if (event.key === '0') zoom.reset();
    else if (event.key === 'ArrowLeft') zoom.pan(60, 0);
    else if (event.key === 'ArrowRight') zoom.pan(-60, 0);
    else if (event.key === 'ArrowUp') zoom.pan(0, 60);
    else if (event.key === 'ArrowDown') zoom.pan(0, -60);
    else return;
    event.preventDefault();
  }

  return createPortal(
    <Modal title="图片预览" className="image-preview" hideHeader onClose={onClose}>
      <header className="modal-header" ref={toolbar} onKeyDown={handleKey}>
        <h2 title={image.name}>{image.name}</h2>
        <IconButton title="缩小" onClick={zoom.zoomOut} disabled={!zoom.canZoomOut}>
          <ZoomOut size={18} />
        </IconButton>
        <output>{Number((scale * 100).toFixed(scale < 0.1 ? 1 : 0))}%</output>
        <IconButton title="放大" onClick={zoom.zoomIn} disabled={!zoom.canZoomIn}>
          <ZoomIn size={18} />
        </IconButton>
        <IconButton title="原始大小" onClick={zoom.actualSize}>
          1:1
        </IconButton>
        <IconButton title="复位（适应窗口）" onClick={zoom.reset}>
          <Maximize size={18} />
        </IconButton>
        <IconButton title="关闭图片预览" onClick={onClose}>
          <X size={20} />
        </IconButton>
      </header>
      <div
        ref={viewport}
        className="image-viewport"
        data-pannable={zoom.canPan}
        tabIndex={0}
        aria-label="滚轮缩放，拖动查看，双击切换原始大小与适应窗口"
        onKeyDown={handleKey}
        onWheel={zoom.wheel}
        onDoubleClick={scale === 1 ? zoom.reset : zoom.actualSize}
        onPointerDown={zoom.startDrag}
        onPointerMove={zoom.moveDrag}
      >
        <img
          src={image.src}
          alt={image.name}
          draggable={false}
          style={{ transform: `translate(${left}px, ${top}px) scale(${scale})` }}
        />
      </div>
    </Modal>,
    document.body,
  );
}

export function ConversationImage({ src, name, onError, imageClassName }: {
  src: string;
  name: string;
  onError: () => void;
  imageClassName?: string;
}) {
  const thumbnail = useRef<HTMLImageElement>(null);
  const [preview, setPreview] = useState<PreviewImage>();
  return (
    <>
      <button
        type="button"
        className="image-button"
        aria-label={`预览图片 ${name}`}
        aria-haspopup="dialog"
        onClick={() => {
          const image = thumbnail.current;
          if (image?.naturalWidth && image.naturalHeight) {
            setPreview({ src, name, width: image.naturalWidth, height: image.naturalHeight });
          }
        }}
      >
        <img ref={thumbnail} className={imageClassName} src={src} alt={name} loading="lazy" decoding="async" onError={onError} />
      </button>
      {preview && <ImagePreview image={preview} onClose={() => setPreview(undefined)} />}
    </>
  );
}

export function AttachmentThumbnail({ attachment, act, imageClassName }: {
  attachment: Attachment;
  act: Act;
  imageClassName?: string;
}) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    if (attachment.kind !== 'image') return;
    let cancelled = false;
    const load = typeof window !== 'undefined' && window.yispace?.call
      ? window.yispace.call<string>('attachment.image', attachment.id)
      : act('attachment.image', attachment.id);
    void load.then((value) => {
      if (!cancelled && value) setSrc(value);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [attachment.id, attachment.kind]);
  return src ? (
    <ConversationImage src={src} name={attachment.name} imageClassName={imageClassName} onError={() => setSrc('')} />
  ) : (
    <FileGlyph attachment={attachment} />
  );
}

export function AttachmentView({ attachment, act }: { attachment: Attachment; act: Act }) {
  return (
    <div className="attachment-view">
      <AttachmentThumbnail attachment={attachment} act={act} />
      <div className="attachment-name">
        <strong>{attachment.name}</strong>
        {attachment.context && (
          <small
            className={`attachment-context-note ${attachment.context.status}`}
            title={attachment.context.notice}
          >
            {attachment.context.notice}
          </small>
        )}
        <small>
          {fileSize(attachment.size)}
          {attachment.result
            ? ' · 交付文件'
            : attachment.kind === 'image'
              ? ' · 图片输入'
              : attachment.kind === 'text'
                ? ' · 文本文件'
                : attachment.kind === 'folder' ? ' · 文件夹' : ' · 文件附件'}
        </small>
      </div>
      <IconButton title="打开附件" onClick={() => void act('attachment.open', attachment.id)}>
        <Download size={16} />
      </IconButton>
      <IconButton title="定位文件" onClick={() => void act('attachment.reveal', attachment.id)}>
        <FolderOpen size={16} />
      </IconButton>
    </div>
  );
}
export function InteractionView({
  interaction,
  act,
  embedded = false,
}: {
  interaction: Interaction;
  act: Act;
  embedded?: boolean;
}) {
  const [answer, setAnswer] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(false);
  const questions = (interaction.payload.questions ?? []) as {
    id: string;
    question: string;
    header?: string;
    options?: { label: string; description: string }[];
    isSecret?: boolean;
  }[];
  const respond = async (extra: Record<string, unknown>) => {
    const ok = await act('interaction.respond', {
      id: interaction.id,
      ...extra,
    });
    if (ok) setSubmitted(true);
  };
  if (interaction.kind !== 'questions') return null;
  return (
    <div className="interaction">
      <strong>等待你的回复</strong>
      <CopyButton
        value={[interaction.title, ...questions.map((q) => q.question)].join('\n')}
        label="复制问题内容"
      />
      {!embedded && <p>{interaction.title}</p>}
      {interaction.method === 'item/tool/call' ? (
        <>
          <textarea
            aria-label="回复内容"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder="输入回复"
          />
          <CopyButton value={answer} label="复制回复内容" />
        </>
      ) : (
        questions.map((q) => (
          <label key={q.id}>
            {q.question}
            {q.options?.length ? (
              <select
                value={answers[q.id] ?? ''}
                onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
              >
                <option value="">请选择或在下方填写</option>
                {q.options.map((o) => (
                  <option key={o.label} value={o.label}>
                    {o.label} — {o.description}
                  </option>
                ))}
              </select>
            ) : null}
            <input
              type={q.isSecret ? 'password' : 'text'}
              aria-label={q.header ?? q.question}
              value={answers[q.id] ?? ''}
              onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
              placeholder="也可以直接输入答案"
            />
            {!q.isSecret && <CopyButton value={answers[q.id] ?? ''} label="复制填写内容" />}
          </label>
        ))
      )}
      <button
        disabled={
          submitted ||
          (interaction.method === 'item/tool/call'
            ? !answer.trim()
            : questions.some((q) => !answers[q.id]?.trim()))
        }
        className="primary"
        onClick={() =>
          void respond(
            interaction.method === 'item/tool/call'
              ? { text: answer }
              : {
                  answers: Object.fromEntries(questions.map((q) => [q.id, [answers[q.id]]])),
                },
          )
        }
      >
        提交回复
      </button>

      {submitted && <small>回复已排队，等待可用执行名额。可随时停止任务。</small>}
    </div>
  );
}
