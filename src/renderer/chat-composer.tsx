import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithRef,
  type ReactNode,
  type RefObject,
} from 'react';
import { AtSign, CircleStop, Paperclip, Quote, Send, X } from 'lucide-react';
import remarkGfm from 'remark-gfm';
import type { InlineCapability } from '../shared/capabilities';
import type { InlineMention } from '../shared/mentions';
import type { Agent, Conversation, Interaction, Snapshot } from '../shared/types';
import { MessageMarkdown } from './message-markdown';
import { ComposerGit, ComposerModels } from './composer-controls';
import { ChatDraftEntry } from './chat-drafts';
import {
  detectMentionTrigger,
  editDraftText,
  insertedRange,
  replaceDraftRange,
  splitDraftMentions,
} from './acp-draft-mentions';
import { useCapabilityPicker } from './capability-picker';
import { DraftFileCard } from './draft-file-card';
import { Avatar, IconButton, type Act } from './ui';

export function MarkdownToggle({ showMarkdown, toggle }: { showMarkdown: boolean; toggle: () => void }) {
  return (
    <button
      type="button"
      className="composer-chip"
      title={showMarkdown ? '返回编辑' : '显示 Markdown'}
      aria-label="切换 Markdown 展示"
      aria-pressed={showMarkdown}
      onClick={toggle}
    >
      <svg
        width="21"
        height="16"
        viewBox="0 0 24 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        aria-hidden="true"
      >
        <rect x="1" y="1" width="22" height="14" rx="2" />
        <path d="M4.5 11.5v-7L8 8l3.5-3.5v7M17 4.5v7m-3-3 3 3 3-3" strokeLinejoin="round" />
      </svg>
    </button>
  );
}
export function ComposerSend({
  label = '发送',
  disabled,
  onClick,
  title,
}: {
  label?: string;
  disabled: boolean;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      className="send-button"
      disabled={disabled}
      onClick={onClick}
    >
      {label}
      <Send size={15} />
    </button>
  );
}
export function ComposerStop({
  label,
  title,
  onClick,
}: {
  label: string;
  title: string;
  onClick: () => void;
}) {
  return (
    <button type="button" title={title} aria-label={title} className="stop-button" onClick={onClick}>
      <CircleStop size={16} />
      {label}
    </button>
  );
}
export const DraftPreview = memo(function DraftPreview({
  text,
  inlineMentions,
  inlineCapabilities,
}: {
  text: string;
  inlineMentions?: InlineMention[];
  inlineCapabilities?: InlineCapability[];
}) {
  return (
    <section className="draft-markdown" aria-label="Markdown 展示" tabIndex={0}>
      {!text && <span className="muted">草稿为空</span>}
      <MessageMarkdown
        inlineMentions={inlineMentions}
        inlineCapabilities={inlineCapabilities}
        remarkPlugins={[remarkGfm]}
        components={{ img: ({ alt }) => <span>{alt || '图片'}</span> }}
      >
        {text}
      </MessageMarkdown>
    </section>
  );
});

export function ComposerEditor({
  preview,
  send,
  onKeyDown,
  backdrop,
  highlighted,
  previewMentions,
  previewCapabilities,
  ...props
}: ComponentPropsWithRef<'textarea'> & {
  preview: boolean;
  send: () => void;
  value: string;
  backdrop?: ReactNode;
  highlighted?: boolean;
  previewMentions?: InlineMention[];
  previewCapabilities?: InlineCapability[];
}) {
  return (
    <div className="composer-editor" data-highlighted={highlighted && !preview ? 'true' : undefined}>
      {!preview && backdrop}
      <textarea
        {...props}
        hidden={preview}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          onKeyDown?.(e);
          if (!e.defaultPrevented && e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
      {preview && (
        <DraftPreview
          text={props.value}
          inlineMentions={previewMentions}
          inlineCapabilities={previewCapabilities}
        />
      )}
    </div>
  );
}

export function ChatComposer({
  pluginKey,
  provider,
  draftEntry,
  conversation: c,
  input,
  contacts,
  height,
  hasKey,
  running,
  interactions,
  act,
  importingFiles,
  draggingFiles,
  attachmentError,
  importFiles,
  pasteClipboard,
  pickFiles,
  onSent,
  openSettings,
  editorReset,
}: {
  pluginKey: string;
  draftEntry: ChatDraftEntry;
  conversation: Conversation;
  input: RefObject<HTMLTextAreaElement | null>;
  contacts: Agent[];
  provider: Snapshot['provider'];
  height: number;
  hasKey: boolean;
  running: boolean;
  interactions: Interaction[];
  act: Act;
  importingFiles: boolean;
  draggingFiles: boolean;
  attachmentError: string;
  importFiles: (files: File[]) => Promise<void>;
  pasteClipboard: () => Promise<void>;
  pickFiles: () => Promise<void>;
  onSent: () => void;
  openSettings: () => void;
  editorReset: number;
}) {
  const { draft: composer, sending } = useSyncExternalStore(draftEntry.subscribe, draftEntry.read);
  const { text: draft, agentMentions, capabilityMentions, attachments, quote, replyTo, publishTask } = composer;
  const backdrop = useRef<HTMLDivElement>(null);
  const [mentionPicker, setMentionPicker] = useState(false);
  const [showMarkdown, setShowMarkdown] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionRange = useRef<{ start: number; end: number } | undefined>(undefined);
  const compositionStart = useRef(0);
  const nextCaret = useRef<number | undefined>(undefined);
  function closeMention() {
    mentionRange.current = undefined;
    setMentionPicker(false);
  }
  const capabilities = useCapabilityPicker(draftEntry, input, { conversationId: c.id }, pluginKey, {
    workspace: c.workspace ?? contacts[0]?.workspace,
    onOpen: closeMention,
  });
  useLayoutEffect(() => {
    const caret = nextCaret.current;
    if (caret === undefined) return;
    nextCaret.current = undefined;
    input.current?.focus();
    input.current?.setSelectionRange(caret, caret);
  }, [agentMentions, capabilityMentions, input]);
  const highlighted = (!!agentMentions.length || !!capabilityMentions.length) && !showMarkdown;
  useLayoutEffect(() => {
    const editor = input.current;
    const layer = backdrop.current;
    if (!editor || !layer) return;
    const sync = () => {
      layer.style.width = `${editor.clientWidth}px`;
      layer.scrollTop = editor.scrollTop;
      layer.scrollLeft = editor.scrollLeft;
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(editor);
    editor.addEventListener('scroll', sync);
    return () => {
      observer.disconnect();
      editor.removeEventListener('scroll', sync);
    };
  }, [highlighted, input]);
  const lastReset = useRef(editorReset);
  useEffect(() => {
    if (lastReset.current === editorReset) return;
    lastReset.current = editorReset;
    closeMention();
    capabilities.close();
    setShowMarkdown(false);
    requestAnimationFrame(() => input.current?.focus());
  }, [editorReset, input]);
  const mentionOptions = [{ id: 'all', name: '所有人', avatar: '👥' }, ...contacts].filter((a) =>
    a.name.toLowerCase().includes(mentionQuery.toLowerCase()),
  );
  const reply = interactions.find((i) => i.id === replyTo);
  function replaceRange(start: number, end: number, member?: { id: string; name: string }) {
    const label = member ? '@' + member.name : '';
    const edit = replaceDraftRange(draft, agentMentions, start, end, label, capabilityMentions);
    if (member) {
      edit.agentMentions.push({ key: member.id, start, label });
      edit.agentMentions.sort((left, right) => left.start - right.start);
    }
    nextCaret.current = start + label.length;
    draftEntry.edit(edit);
    closeMention();
    setMentionQuery('');
  }
  function selectMention(member: { id: string; name: string }) {
    const range = mentionRange.current;
    if (range) replaceRange(range.start, range.end, member);
  }
  function detectMention(value: string, caret: number, inserted: string) {
    if (c.kind !== 'group' || replyTo) return;
    const boundStarts = new Set(draftEntry.read().draft.agentMentions.map((ref) => ref.start));
    const match = detectMentionTrigger(
      value,
      caret,
      inserted,
      mentionRange.current?.start,
      boundStarts,
      (query) => contacts.some((member) => member.name.includes(query)),
      false,
    );
    if (match) {
      if (!mentionRange.current) capabilities.close();
      mentionRange.current = { start: match.start, end: match.end };
      setMentionQuery(match.query);
      setMentionIndex(0);
      setMentionPicker(true);
    } else {
      closeMention();
    }
  }
  async function send() {
    if (sending || importingFiles || capabilities.restoring || (!draft.trim() && !attachments.length)) return;
    if (!replyTo && !hasKey) {
      openSettings();
      return;
    }
    const clientId = draftEntry.beginSend();
    if (!clientId) return;
    const inlineCapabilities = capabilities.inlineFor(capabilityMentions);
    const result = replyTo
      ? await act('interaction.respond', { id: replyTo, text: draft })
      : await act('message.send', {
          capabilityIds: capabilities.ids,
          ...(inlineCapabilities?.length && { inlineCapabilities }),
          conversationId: c.id,
          text: draft,
          attachments: attachments.map((x) => x.id),
          ...(agentMentions.length && {
            inlineMentions: agentMentions.map(({ key, start, label }) => ({ id: key, start, label })),
          }),
          quoteId: quote?.id,
          clientId,
          createTask: publishTask,
        });
    draftEntry.finishSend(composer, !!result);
    if (!result && !replyTo) capabilities.refresh();
    if (result) {
      closeMention();
      capabilities.close();
      setShowMarkdown(false);
      onSent();
      requestAnimationFrame(() => input.current?.focus());
    }
  }
  return (
    <div
      className={`composer ${draggingFiles ? 'dragging-files' : ''}`}
      style={{ height: height + (attachments.length ? 96 : 0) + (capabilities.hasSelection ? 32 : 0) }}
      onPaste={(e) => {
        closeMention();
        capabilities.close();
        if (e.clipboardData.files.length) {
          e.preventDefault();
          void importFiles(Array.from(e.clipboardData.files));
        } else if (!e.clipboardData.getData('text/plain')) {
          e.preventDefault();
          void pasteClipboard();
        }
      }}
    >
      {draggingFiles && (
        <div className="file-drop-overlay">
          <Paperclip size={28} />
          <strong>松开鼠标，添加文件或文件夹</strong>
        </div>
      )}
      {attachmentError && <small role="alert">{attachmentError}</small>}
      {replyTo && (
        <div className="reply-target">
          <strong>{reply?.state === 'pending' ? '正在回复此请求' : '此请求已结束，请取消回复'}</strong>
          <small>回复仅交给提出此问题的 Agent</small>
          <IconButton
            title="取消回复请求"
            onClick={() => {
              draftEntry.edit({ replyTo: undefined, quote: undefined });
            }}
          >
            <X size={14} />
          </IconButton>
        </div>
      )}
      <div className="composer-tools">
        <div className="row">
          <IconButton title="添加图片或文件" disabled={!!replyTo} onClick={pickFiles}>
            <Paperclip size={21} />
          </IconButton>
          {c.kind === 'group' && !replyTo && (
            <IconButton
              title="@成员"
              active={mentionPicker}
              onClick={() => {
                setShowMarkdown(false);
                if (mentionPicker) {
                  closeMention();
                  requestAnimationFrame(() => input.current?.focus());
                  return;
                }
                capabilities.close();
                const start = input.current?.selectionStart ?? draft.length;
                mentionRange.current = { start, end: input.current?.selectionEnd ?? start };
                setMentionQuery('');
                setMentionIndex(0);
                setMentionPicker(true);
                requestAnimationFrame(() => input.current?.focus());
              }}
            >
              <AtSign size={21} />
            </IconButton>
          )}
          {capabilities.trigger}
          <label className="publish-task-toggle" title="发布为独立任务；忙碌成员按队列等待。同一工作目录有任务运行时，待其结束后再开始，避免并行修改。">
            <input
              type="checkbox"
              checked={publishTask}
              disabled={!!replyTo || sending}
              onChange={(e) => {
                draftEntry.edit({ publishTask: e.target.checked });
              }}
            />
            发布任务
          </label>
        </div>
        <div className="composer-tools-right">
          <MarkdownToggle
            showMarkdown={showMarkdown}
            toggle={() => {
              setShowMarkdown(!showMarkdown);
              closeMention();
              capabilities.close();
              if (showMarkdown) requestAnimationFrame(() => input.current?.focus());
            }}
          />
          {running && (
            <ComposerStop
              title={c.kind === 'group' ? '停止本群' : '停止'}
              label={c.kind === 'group' ? '停止本群' : '停止'}
              onClick={() => void act('run.stop', { conversationId: c.id })}
            />
          )}
          <ComposerGit
            workspace={c.workspace || contacts.find((member) => member.id === c.leaderId)?.workspace}
            act={act}
          />
        </div>
      </div>
      {mentionPicker && (
        <div className="mention-picker" role="listbox" id={`mentions-${c.id}`} aria-label="提及成员">
          <small>选择要提及的人</small>
          {mentionOptions.map((a, index) => (
            <button
              key={a.id}
              id={`mention-${a.id}`}
              role="option"
              aria-selected={index === mentionIndex}
              className={index === mentionIndex ? 'selected' : ''}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setMentionIndex(index)}
              onClick={() => selectMention(a)}
            >
              <Avatar value={a.avatar} size={28} />
              {a.name}
              {agentMentions.some((ref) => ref.key === a.id) && ' ✓'}
            </button>
          ))}
          {!mentionOptions.length && <p className="muted">没有匹配的群成员</p>}
        </div>
      )}
      {quote && (
        <div className="composer-quote">
          <Quote size={14} />
          <span>
            {quote.senderName}：{quote.text.slice(0, 100)}
          </span>
          <IconButton
            title="取消引用"
            onClick={() => {
              draftEntry.edit({ replyTo: undefined, quote: undefined });
            }}
          >
            <X size={14} />
          </IconButton>
        </div>
      )}
      {c.kind === 'group' && publishTask && agentMentions.length > 0 && !replyTo && (
        <small className="publish-task-routing-hint">
          分别 @ 成员并写明各自的任务，会逐人分派；共用一条指令时由首位成员协调。同一工作目录按队列执行。
        </small>
      )}
      {attachments.length > 0 && (
        <div className="draft-files">
          {attachments.map((a) => (
            <DraftFileCard
              key={a.id}
              attachment={a}
              act={act}
              remove={() => draftEntry.edit({ attachments: attachments.filter((x) => x.id !== a.id) })}
            />
          ))}
        </div>
      )}
      {capabilities.content}
      <ComposerEditor
        preview={showMarkdown}
        highlighted={highlighted}
        previewMentions={
          agentMentions.length
            ? agentMentions.map(({ key, start, label }) => ({ id: key, start, label }))
            : undefined
        }
        previewCapabilities={capabilities.inlineFor(capabilityMentions)}
        backdrop={
          highlighted && (
            <div ref={backdrop} className="chat-mention-backdrop" aria-hidden="true">
              {splitDraftMentions(draft, agentMentions, capabilityMentions).map((part, index) =>
                part.kind === 'text' ? (
                  part.text
                ) : part.kind === 'mention' ? (
                  <mark key={index} data-member-id={part.ref.key}>
                    {part.ref.label}
                  </mark>
                ) : (
                  <mark
                    key={index}
                    className={`is-capability${part.ref.kind ? ` is-${part.ref.kind}` : ''}`}
                    data-capability-id={part.ref.key}
                  >
                    {part.ref.label}
                  </mark>
                ),
              )}
              {draft.endsWith('\n') && '\u200b'}
            </div>
          )
        }
        send={() => void send()}
        ref={input}
        aria-label="消息输入"
        aria-expanded={mentionPicker || capabilities.open}
        aria-controls={mentionPicker ? `mentions-${c.id}` : undefined}
        aria-activedescendant={
          mentionPicker && mentionOptions[mentionIndex]
            ? `mention-${mentionOptions[mentionIndex].id}`
            : undefined
        }
        value={draft}
        onChange={(e) => {
          const caret = e.target.selectionStart;
          const inserted = (e.nativeEvent as InputEvent).data ?? insertedRange(draft, e.target.value, caret).inserted;
          draftEntry.edit(editDraftText(draft, e.target.value, agentMentions, caret, capabilityMentions));
          const event = e.nativeEvent as InputEvent;
          if (event.inputType?.startsWith('insertFromPaste')) {
            capabilities.close();
            closeMention();
          } else if (!event.isComposing) {
            capabilities.detect(e.target.value, caret, inserted);
            detectMention(e.target.value, caret, inserted);
          }
        }}
        onCompositionStart={(e) => {
          compositionStart.current = e.currentTarget.selectionStart;
        }}
        onCompositionEnd={(e) => {
          const { value, selectionStart } = e.currentTarget;
          const inserted = e.data || value.slice(compositionStart.current, selectionStart);
          capabilities.detect(value, selectionStart, inserted);
          detectMention(value, selectionStart, inserted);
        }}
        onBlur={() => {
          closeMention();
          capabilities.close();
        }}
        onClick={() => {
          closeMention();
          capabilities.close();
        }}
        onKeyDown={(e) => {
          if (capabilities.handle(e)) return;
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) closeMention();
          if (e.key === 'Backspace' || e.key === 'Delete') {
            const { selectionStart, selectionEnd } = e.currentTarget;
            const target =
              selectionStart === selectionEnd &&
              [...agentMentions, ...capabilityMentions].find(
                (ref) => selectionStart === (e.key === 'Backspace' ? ref.start + ref.label.length : ref.start),
              );
            if (target) {
              e.preventDefault();
              replaceRange(target.start, target.start + target.label.length);
              return;
            }
          }
          if (mentionPicker) {
            if (e.key === 'Escape') {
              e.preventDefault();
              closeMention();
              return;
            }
            if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
              e.preventDefault();
              const next =
                (mentionIndex + (e.key === 'ArrowDown' ? 1 : -1) + mentionOptions.length) %
                Math.max(1, mentionOptions.length);
              setMentionIndex(next);
              document
                .getElementById(`mention-${mentionOptions[next]?.id}`)
                ?.scrollIntoView({ block: 'nearest' });
              return;
            }
            if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
              e.preventDefault();
              if (mentionOptions[mentionIndex]) selectMention(mentionOptions[mentionIndex]);
              return;
            }
          }
        }}
        placeholder={
          replyTo
            ? '回复当前请求…'
            : !hasKey
              ? '配置模型服务后即可发送消息'
              : running
                ? '补充当前工作，或勾选“发布任务”安排新任务…'
                : '输入消息，和伙伴一起开始…'
        }
      />

      <div className="composer-bottom">
        <ComposerModels
          conversation={c}
          contacts={contacts}
          provider={provider}
          running={running}
          act={act}
        />
        <ComposerSend
          label={sending ? '保存中…' : publishTask && !replyTo ? '发布任务' : '发送'}
          disabled={
            sending ||
            capabilities.restoring ||
            importingFiles ||
            (!!replyTo && reply?.state !== 'pending') ||
            (!draft.trim() && !attachments.length)
          }
          onClick={() => void send()}
        />
      </div>
    </div>
  );
}