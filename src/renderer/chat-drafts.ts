import type { Attachment, Message } from '../shared/types';
import type { DraftAgentMention, DraftCapabilityMention } from './acp-draft-mentions';
import { missingMentions } from '../shared/mentions';

export function restoreChatMentions(
  message: Pick<Message, 'text' | 'mentions' | 'inlineMentions' | 'inlineCapabilities'>,
  name: (id: string) => string,
) {
  const { text, mentions, inlineMentions, inlineCapabilities } = message;
  const agentMentions: DraftAgentMention[] = [];
  const capabilityMentions: DraftCapabilityMention[] = [];
  let prefix = '';
  for (const key of missingMentions(text, mentions, name, inlineMentions)) {
    const label = '@' + name(key);
    agentMentions.push({ key, label, start: prefix.length });
    prefix += label + ' ';
  }
  for (const ref of inlineMentions ?? []) {
    agentMentions.push({ key: ref.id, label: ref.label, start: prefix.length + ref.start });
  }
  for (const ref of inlineCapabilities ?? []) {
    capabilityMentions.push({ key: ref.id, label: ref.label, start: prefix.length + ref.start, kind: ref.kind });
  }
  return { text: prefix + text, agentMentions, capabilityMentions, mentions: [] };
}

interface ChatDraft {
  text: string;
  attachments: Attachment[];
  mentions: string[];
  agentMentions: DraftAgentMention[];
  capabilityMentions: DraftCapabilityMention[];
  quote?: Message;
  replyTo?: string;
  publishTask: boolean;
}

const emptyDraft: ChatDraft = {
  text: '',
  attachments: [],
  mentions: [],
  agentMentions: [],
  capabilityMentions: [],
  publishTask: false,
};

// One entry per conversation for the lifetime of the open window.
export class ChatDraftEntry {
  private listeners = new Set<() => void>();
  private snapshot = { draft: emptyDraft, sending: false };
  private clientId?: string;

  read = () => this.snapshot;

  hasContent() {
    const { text, attachments, mentions, quote, publishTask } = this.snapshot.draft;
    return Boolean(text || attachments.length || mentions.length || quote || publishTask);
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  edit(patch: Partial<ChatDraft>) {
    this.clientId = undefined;
    this.update({ ...this.snapshot.draft, ...patch }, this.snapshot.sending);
  }

  beginSend() {
    if (this.snapshot.sending) return;
    this.clientId ??= crypto.randomUUID();
    this.update(this.snapshot.draft, true);
    return this.clientId;
  }

  finishSend(sent: ChatDraft, accepted: boolean) {
    const clear = accepted && this.snapshot.draft === sent;
    if (clear) this.clientId = undefined;
    this.update(clear ? emptyDraft : this.snapshot.draft, false);
  }

  private update(draft: ChatDraft, sending: boolean) {
    this.snapshot = { draft, sending };
    for (const notify of this.listeners) notify();
  }
}