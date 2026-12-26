import type { LocaleCode, LocaleMeta } from './registry';
import type { zhCNMessages } from './locales/zh-CN';

export type { LocaleCode, LocaleMeta };

export type TranslationParams = Record<string, string | number>;

export type MessageCatalog = Record<keyof typeof zhCNMessages, string>;

export type MessageKey = keyof MessageCatalog;

export interface PhrasePattern {
  readonly match: RegExp;
  readonly replace: string | ((...args: string[]) => string);
}

export interface PhraseCatalog {
  readonly exact: Readonly<Record<string, string>>;
  readonly patterns: readonly PhrasePattern[];
  /** Optional fallback transformer (e.g. Simplified -> Traditional Chinese conversion) */
  readonly transform?: (text: string) => string;
}

export interface LocalePack {
  readonly meta: LocaleMeta;
  readonly messages: MessageCatalog;
  readonly phrases?: PhraseCatalog;
}