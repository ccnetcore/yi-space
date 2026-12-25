import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Check, Download, Eraser, Loader2, MoveHorizontal, SquarePen } from 'lucide-react';

export type AcpContentWidth = 'default' | 'wide' | 'full';

export const ACP_CONTENT_WIDTH_KEY = 'yispace.acp-content-width.v1';

export const acpContentWidthOptions: {
  value: AcpContentWidth;
  label: string;
  hint: string;
}[] = [
  { value: 'default', label: '默认', hint: '居中适中' },
  { value: 'wide', label: '较宽', hint: '宽屏视野' },
  { value: 'full', label: '占满', hint: '铺满区域' },
];

export function parseAcpContentWidth(raw: string | null | undefined): AcpContentWidth {
  return raw === 'wide' || raw === 'full' ? raw : 'default';
}

const widthListeners = new Set<() => void>();
let cachedContentWidth: AcpContentWidth | undefined;

function readContentWidth(): AcpContentWidth {
  if (cachedContentWidth) return cachedContentWidth;
  try {
    cachedContentWidth = parseAcpContentWidth(localStorage.getItem(ACP_CONTENT_WIDTH_KEY));
  } catch {
    cachedContentWidth = 'default';
  }
  return cachedContentWidth;
}

export function setAcpContentWidth(next: AcpContentWidth) {
  if (cachedContentWidth === next) return;
  cachedContentWidth = next;
  try {
    localStorage.setItem(ACP_CONTENT_WIDTH_KEY, next);
  } catch {
    /* Storage is optional. */
  }
  for (const listener of widthListeners) listener();
}

function subscribeContentWidth(listener: () => void) {
  widthListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== ACP_CONTENT_WIDTH_KEY) return;
    cachedContentWidth = parseAcpContentWidth(event.newValue);
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    widthListeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useAcpContentWidth(): [AcpContentWidth, (next: AcpContentWidth) => void] {
  const width = useSyncExternalStore<AcpContentWidth>(subscribeContentWidth, readContentWidth, () => 'default');
  return [width, setAcpContentWidth];
}

export function AcpFloatingActions({
  sessionAction,
  canClear,
  canExport,
  contentWidth,
  onNewChat,
  onClear,
  onExport,
  onContentWidthChange,
}: {
  sessionAction?: 'new' | 'export';
  canClear: boolean;
  canExport: boolean;
  contentWidth: AcpContentWidth;
  onNewChat: () => void;
  onClear: () => void;
  onExport: () => void;
  onContentWidthChange: (width: AcpContentWidth) => void;
}) {
  const [hoverOpen, setHoverOpen] = useState(false);
  const [clickOpen, setClickOpen] = useState(false);
  const widthMenuRef = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<number | undefined>(undefined);
  const widthOpen = hoverOpen || clickOpen;
  const currentWidth =
    acpContentWidthOptions.find((option) => option.value === contentWidth) ?? acpContentWidthOptions[0];

  function clearLeaveTimer() {
    if (leaveTimer.current !== undefined) {
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = undefined;
    }
  }

  function openWidthOnHover() {
    clearLeaveTimer();
    setHoverOpen(true);
  }

  function closeWidthOnHover() {
    clearLeaveTimer();
    leaveTimer.current = window.setTimeout(() => {
      setHoverOpen(false);
      leaveTimer.current = undefined;
    }, 140);
  }

  useEffect(() => () => clearLeaveTimer(), []);

  useEffect(() => {
    if (!widthOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!widthMenuRef.current?.contains(event.target as Node)) {
        clearLeaveTimer();
        setClickOpen(false);
        setHoverOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        clearLeaveTimer();
        setClickOpen(false);
        setHoverOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [widthOpen]);

  return (
    <div
      className="acp-session-actions"
      role="group"
      aria-label="ACP 会话操作"
      data-menu-open={widthOpen || undefined}
    >
      <button
        type="button"
        className="acp-action-btn"
        disabled={!!sessionAction}
        data-busy={sessionAction === 'new' || undefined}
        aria-label={sessionAction === 'new' ? '正在新建…' : '新建对话'}
        title={sessionAction === 'new' ? '正在新建…' : '新建对话'}
        onClick={onNewChat}
      >
        {sessionAction === 'new' ? (
          <Loader2 size={12} className="acp-action-spin" aria-hidden="true" />
        ) : (
          <SquarePen size={12} aria-hidden="true" />
        )}
        <span className="acp-action-short" aria-hidden="true">新建</span>
      </button>
      <button
        type="button"
        className="acp-action-btn"
        disabled={!canClear}
        aria-label="清屏"
        title="清空当前显示，继续沿用本次对话的上下文"
        onClick={onClear}
      >
        <Eraser size={12} aria-hidden="true" />
        <span className="acp-action-short" aria-hidden="true">清屏</span>
      </button>
      <button
        type="button"
        className="acp-action-btn"
        disabled={!canExport}
        data-busy={sessionAction === 'export' || undefined}
        aria-label={sessionAction === 'export' ? '正在导出…' : '导出 Markdown'}
        title={sessionAction === 'export' ? '正在导出…' : '导出 Markdown'}
        onClick={onExport}
      >
        {sessionAction === 'export' ? (
          <Loader2 size={12} className="acp-action-spin" aria-hidden="true" />
        ) : (
          <Download size={12} aria-hidden="true" />
        )}
        <span className="acp-action-short" aria-hidden="true">导出</span>
      </button>
      <span className="acp-actions-divider" aria-hidden="true" />
      <div
        className="acp-width-menu"
        ref={widthMenuRef}
        onMouseEnter={openWidthOnHover}
        onMouseLeave={closeWidthOnHover}
      >
        <button
          type="button"
          className={`acp-action-btn acp-width-trigger${contentWidth !== 'default' ? ' is-custom' : ''}`}
          aria-label={`调整内容宽度：${currentWidth.label}`}
          aria-haspopup="menu"
          aria-expanded={widthOpen}
          onClick={() => {
            clearLeaveTimer();
            if (clickOpen) {
              setClickOpen(false);
              setHoverOpen(false);
            } else {
              setClickOpen(true);
            }
          }}
        >
          <MoveHorizontal size={12} aria-hidden="true" />
          <span className="acp-action-short" aria-hidden="true">宽度</span>
        </button>
        {widthOpen && (
          <div className="acp-width-dropdown">
            <div className="acp-width-popover" role="menu" aria-label="内容区宽度">
              <div className="acp-width-popover-header">
                <strong>内容区宽度</strong>
                <small>{currentWidth.label}</small>
              </div>
              <div className="acp-width-options">
                {acpContentWidthOptions.map((option) => {
                  const active = option.value === contentWidth;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      aria-label={option.label}
                      className={`acp-width-option${active ? ' active' : ''}`}
                      onClick={() => {
                        onContentWidthChange(option.value);
                        clearLeaveTimer();
                        setClickOpen(false);
                        setHoverOpen(false);
                      }}
                    >
                      <span className={`acp-width-glyph size-${option.value}`} aria-hidden="true">
                        <span />
                      </span>
                      <span className="acp-width-option-body" aria-hidden="true">
                        <strong>{option.label}</strong>
                        <small>{option.hint}</small>
                      </span>
                      {active && <Check size={14} className="acp-width-check" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}