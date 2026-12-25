import type {
  QQBot as TencentQQBot,
  QQBotInboundMessage,
  ReplyTarget,
} from '@tencent-connect/qqbot-nodejs';

export type QqbotReplyTarget = ReplyTarget;
export type QqbotMessage = QQBotInboundMessage;
export interface QqbotClient {
  on(event: 'ready' | 'resumed', listener: (data: unknown) => void): unknown;
  on(event: 'disconnected', listener: (event: { willReconnect: boolean }) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'message', listener: (context: unknown, message: QqbotMessage) => void | Promise<void>): unknown;
  start(signal?: AbortSignal): Promise<void>;
  stop(): void;
  sendText(target: QqbotReplyTarget, text: string): Promise<unknown>;
}
export type QqbotFactory = (appId: string, appSecret: string) => Promise<QqbotClient>;

export const createQqbot: QqbotFactory = async (appId, appSecret) => {
  const packageName = '@tencent-connect/qqbot-nodejs';
  const sdk = await import(packageName) as typeof import('@tencent-connect/qqbot-nodejs');
  return new sdk.QQBot({ appId, appSecret }) as TencentQQBot & QqbotClient;
};
