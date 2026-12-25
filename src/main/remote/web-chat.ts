import { z } from 'zod';
import { liveStatuses, type Attachment } from '../../shared/types';
import { partitionConversations, summarizeConversations } from '../../shared/conversation-list';
import { modelChoiceGroups } from '../../shared/model-catalog';
import { webQuestion, webWorkspace } from './web-workspace';
import type { Service } from '../service';

const identifier = z.string().min(1).max(128);
const submissions = new WeakMap<Service, Map<string, Promise<void>>>();

export async function submitOnce(service: Service, key: string | undefined, send: () => Promise<void>) {
  if (!key) return send();
  let recent = submissions.get(service);
  if (!recent) {
    recent = new Map();
    submissions.set(service, recent);
  }
  const existing = recent.get(key);
  if (existing) return existing;
  const pending = send();
  recent.set(key, pending);
  try {
    await pending;
    if (recent.size > 512) recent.delete(recent.keys().next().value!);
  } catch (error) {
    recent.delete(key);
    throw error;
  }
}
export const webFiles = z
  .array(
    z
      .object({
        name: z
          .string()
          .min(1)
          .max(255)
          .regex(/^[^\\/:*?"<>|]+$/),
        data: z
          .string()
          .min(1)
          .max(4200000)
          .regex(/^[a-zA-Z0-9+/]+=*$/),
      })
      .strict(),
  )
  .min(1)
  .max(5)
  .optional();

export async function importWebFiles(service: Service, files: z.infer<typeof webFiles>) {
  if (!files) return;
  if (files.reduce((total, file) => total + Buffer.byteLength(file.data, 'base64'), 0) > 3 * 1024 * 1024)
    throw new Error('附件总大小不能超过 3 MB');
  const imported = (await service.call('attachment.import', files)) as Attachment[];
  return imported.map((item) => item.id);
}

const request = z.discriminatedUnion('method', [
  z.object({ method: z.literal('chat.list') }).strict(),
  z
    .object({ method: z.literal('chat.image'), conversationId: identifier, attachmentId: identifier })
    .strict(),
  z
    .object({
      method: z.literal('chat.history'),
      conversationId: identifier,
      before: z.number().int().positive().optional(),
      from: identifier.optional(),
    })
    .strict(),
  z.object({ method: z.literal('conversation.direct'), agentId: identifier }).strict(),
  z
    .object({
      method: z.literal('message.send'),
      conversationId: identifier,
      clientId: z.string().uuid(),
      text: z.string().trim().max(64000),
      quoteId: identifier.optional(),
      createTask: z.boolean().optional(),
      independent: z.boolean().optional(),
      mentions: z.array(identifier).max(30).optional(),
      files: webFiles,
    })
    .strict(),
  z
    .object({ method: z.literal('run.stop'), conversationId: identifier, taskId: identifier.optional() })
    .strict(),
]);

function avatar(value?: string) {
  return value && value.length <= 64 ? value : undefined;
}

export async function webChat(service: Service, hostName: string, input: unknown, workAccess = false) {
  const state = service.store.state;
  if (state.settings.signedOut) throw new Error('请先在本机登录 YiSpace');
  const parsed = request.safeParse(input);
  if (!parsed.success) {
    const command = z.object({ method: identifier, input: z.unknown() }).strict().safeParse(input);
    if (!command.success) throw new Error('网页端不支持此操作或参数不正确');
    return webWorkspace(service, command.data, workAccess);
  }
  const action = parsed.data;
  if (action.method === 'chat.list') {
    const { pinned, regular } = partitionConversations(state.conversations, '');
    const summaries = summarizeConversations(state.conversations, state.messages);
    const running = new Set(
      state.runs.filter((run) => liveStatuses.includes(run.status)).map((run) => run.conversationId),
    );
    return {
      hostName,
      theme: state.settings.theme,
      fontSize: state.settings.fontSize,
      modelGroups: state.provider
        ? modelChoiceGroups(state.provider).map(({ label, models }) => ({
            label,
            models: models.map(({ id, name, provider: owner, logo, multiplier, alsoListedIn }) => ({
              id,
              name,
              ...(owner ? { provider: owner } : {}),
              ...(logo ? { logo } : {}),
              ...(multiplier !== undefined ? { multiplier } : {}),
              ...(alsoListedIn?.length ? { alsoListedIn } : {}),
            })),
          }))
        : [],
      agents: state.agents
        .filter((agent) => !agent.deleted)
        .map(({ id, name, avatar: icon, description, model, memoryEnabled }) => ({
          id,
          name,
          avatar: avatar(icon),
          description,
          model,
          memoryEnabled,
        })),
      archived: state.conversations
        .filter((chat) => chat.archivedAt)
        .map(({ id, name, archivedAt, scheduleId }) => ({ id, name, archivedAt, scheduleId })),
      chats: [...pinned, ...regular].map(
        ({
          id,
          name,
          kind,
          updatedAt,
          pinnedAt,
          avatar: icon,
          members,
          leaderId,
          muted,
          scheduleId,
          replyMode,
          announcement,
          modelOverride,
        }) => ({
          id,
          name,
          kind,
          avatar: avatar(icon),
          members,
          leaderId,
          muted,
          scheduleId,
          replyMode,
          announcement,
          modelOverride: modelOverride && {
            model: modelOverride.model,
            reasoningEffort: modelOverride.reasoningEffort,
          },
          pinned: !!pinnedAt,
          running: running.has(id),
          unread: summaries.get(id)?.unread,
          seq: summaries.get(id)?.last?.seq,
          updatedAt: summaries.get(id)?.last?.createdAt ?? updatedAt,
          preview: summaries.get(id)?.last?.text.slice(0, 100) ?? '',
        }),
      ),
    };
  }
  if (action.method === 'conversation.direct') {
    const chat = (await service.call('conversation.direct', action.agentId)) as { id: string };
    return { id: chat.id };
  }
  const { conversationId } = action;
  const chat = state.conversations.find((item) => item.id === conversationId && !item.archivedAt);
  if (!chat) throw new Error('会话不存在或已归档');
  if (action.method === 'chat.image') {
    const file = state.attachments.find((item) => item.id === action.attachmentId && item.kind === 'image');
    if (
      !file ||
      !state.messages.some(
        (message) => message.conversationId === conversationId && message.attachments.includes(file.id),
      )
    )
      throw new Error('当前会话中找不到这张图片');
    if (file.size > 3_000_000 || !/^image\/(png|jpeg|webp)$/.test(file.mime))
      throw new Error('请在桌面端查看此图片');
    return service.call('attachment.image', file.id);
  }
  if (action.method === 'chat.history') {
    const conversation = state.messages.filter((message) => message.conversationId === conversationId);
    const messages = conversation.filter(
      (message) => message.seq < (action.before ?? Infinity) && (message.text || message.attachments.length),
    );
    const from =
      !action.before && action.from ? messages.findIndex((message) => message.id === action.from) : 0;
    const active = new Set(
      state.runs
        .filter((run) => run.conversationId === conversationId && liveStatuses.includes(run.status))
        .map((run) => run.id),
    );
    const files = new Map(
      state.attachments?.map(({ id, name, size, kind }) => [
        id,
        { name, size, imageId: kind === 'image' && size <= 3_000_000 ? id : undefined },
      ]),
    );
    const page = [];
    let remaining = 400_000;
    let cursor = messages.at(-1)?.id;
    for (let index = messages.length - 1; index >= Math.max(0, from) && page.length < 60; index--) {
      const message = messages[index];
      const text = message.text.slice(0, 400_000);
      if (page.length && text.length > remaining) break;
      remaining -= text.length;
      if ((message.runId && active.has(message.runId)) || message.interactionId) cursor = message.id;
      page.push({
        id: message.id,
        seq: message.seq,
        sender: message.sender,
        senderId: message.senderId,
        senderName: message.senderName,
        taskId: message.taskId,
        question: message.interactionId
          ? webQuestion(state.interactions.find((item) => item.id === message.interactionId))
          : undefined,
        quote: message.quote?.summary,
        text,
        createdAt: message.createdAt,
        files: message.attachments.map((file) => files.get(file)).filter(Boolean),
      });
    }
    const start = messages.length - page.length;
    return {
      messages: page.reverse(),
      hasMore: start > 0,
      unreadBefore: start > 0 && messages[start - 1].seq > chat.readSeq,
      lastSeq: conversation.at(-1)?.seq ?? 0,
      cursor,
    };
  }
  if (action.method === 'message.send') {
    const { method, files, ...params } = action;
    if (!params.text && !files) throw new Error('请输入消息或添加附件');
    const existing = state.messages.find((message) => message.id === params.clientId);
    if (existing) {
      if (
        existing.conversationId !== conversationId ||
        existing.sender !== 'user' ||
        existing.text !== params.text
      )
        throw new Error('消息标识已被使用，请重新编辑后发送');
      return true;
    }
    await submitOnce(service, 'chat:' + conversationId + ':' + params.clientId, async () => {
      const attachments = await importWebFiles(service, files);
      await service.call(method, { ...params, attachments });
    });
  } else {
    await service.call('run.stop', { conversationId, taskId: action.taskId });
  }
  return true;
}
