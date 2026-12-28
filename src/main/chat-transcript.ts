import { chatTimestamp, isEmptyRuntimeMessage } from '../shared/chat-turns';
import { userName } from '../shared/conversation';
import { missingCapabilityNames } from '../shared/capabilities';
import { missingMentions } from '../shared/mentions';
import type { AppState, Conversation } from '../shared/types';

export function chatTranscriptMarkdown(state: Readonly<AppState>, conversation: Conversation) {
  const messages = state.messages
    .filter((message) => message.conversationId === conversation.id && !isEmptyRuntimeMessage(message))
    .sort((left, right) => left.seq - right.seq);
  if (!messages.length) throw new Error('当前会话暂无可导出的消息');

  const names = new Map(state.agents.map((agent) => [agent.id, agent.name]));
  names.set('all', '所有人');
  names.set('user', userName(conversation, state.settings.userProfile));
  const mentionName = (id: string) => names.get(id) ?? '已离开的成员';
  const attachments = new Map(state.attachments.map((file) => [file.id, file]));
  const messageIds = new Set(messages.map((message) => message.id));
  const parts = [
    `# ${conversation.name}`,
    `${conversation.kind === 'group' ? '群聊' : '单聊'} · ${messages.length} 条消息`,
  ];
  for (const message of messages) {
    parts.push(`## ${message.senderName} · ${chatTimestamp(message.createdAt)}`);
    if (message.quote) {
      const summary = messageIds.has(message.quote.messageId) ? message.quote.summary : '原消息已不存在';
      parts.push('> ' + summary.replace(/\r?\n/g, '\n> '));
    }
    const labels = [
      ...missingMentions(message.text, message.mentions, mentionName, message.inlineMentions).map((id) => '@' + mentionName(id)),
      ...missingCapabilityNames(message.capabilityNames, message.inlineCapabilities).map((name) => '$' + name),
    ];
    if (labels.length) parts.push(labels.join(' '));
    if (message.text) parts.push(message.text);
    for (const id of message.attachments) {
      const file = attachments.get(id);
      parts.push(`${file?.kind === 'image' ? '图片' : '附件'}：${file?.name ?? '文件已不存在'}`);
    }
  }
  return parts.join('\n\n') + '\n';
}