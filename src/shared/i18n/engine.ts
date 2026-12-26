import { getLocalePack } from './locales';
import { DEFAULT_LOCALE, getLocaleMeta, normalizeLocale } from './registry';
import type { LocaleCode, LocaleMeta, MessageKey, TranslationParams } from './types';

const CJK_RE = /[\u4e00-\u9fff]/;
const PHRASE_CACHE_LIMIT = 6000;

export function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

function normalizeLookupText(text: string): string {
  return text
    .replace(
      /([\u4e00-\u9fff，。！？；：、（）「」『』])\s*\r?\n\s*([\u4e00-\u9fff，。！？；：、（）「」『』])/g,
      '$1$2',
    )
    .replace(/\s*\r?\n\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class I18nEngine {
  private locale: LocaleCode;
  private readonly listeners = new Set<() => void>();
  private readonly phraseCaches = new Map<LocaleCode, Map<string, string>>();
  private readonly messageReverseIndex = new Map<LocaleCode, Map<string, string>>();
  private readonly dateFormatters = new Map<string, Intl.DateTimeFormat>();

  constructor(initialLocale: LocaleCode = DEFAULT_LOCALE) {
    this.locale = normalizeLocale(initialLocale);
  }

  getLocale(): LocaleCode {
    return this.locale;
  }

  getMeta(locale: LocaleCode = this.locale): LocaleMeta {
    return getLocaleMeta(locale);
  }

  setLocale(next: unknown): LocaleCode {
    const normalized = normalizeLocale(next, this.locale);
    if (normalized === this.locale) return this.locale;
    this.locale = normalized;
    for (const listener of this.listeners) listener();
    return this.locale;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  t(key: MessageKey, params?: TranslationParams, locale: LocaleCode = this.locale): string {
    const pack = getLocalePack(locale);
    const fallbackPack = getLocalePack(DEFAULT_LOCALE);
    const template = pack.messages[key] ?? fallbackPack.messages[key] ?? key;
    return interpolate(template, params);
  }

  private getMessageReverseMap(locale: LocaleCode): Map<string, string> {
    let map = this.messageReverseIndex.get(locale);
    if (map) return map;
    map = new Map<string, string>();
    const zhPack = getLocalePack(DEFAULT_LOCALE);
    const targetPack = getLocalePack(locale);
    for (const key of Object.keys(zhPack.messages) as MessageKey[]) {
      const source = zhPack.messages[key];
      if (!source || source.includes('{') || source.includes('\n')) continue;
      const target = targetPack.messages[key];
      if (target && !map.has(source)) map.set(source, target);
    }
    this.messageReverseIndex.set(locale, map);
    return map;
  }

  translateText(text: string, locale: LocaleCode = this.locale): string {
    if (!text || locale === DEFAULT_LOCALE) return text;
    if (!CJK_RE.test(text)) return text;

    const pack = getLocalePack(locale);
    const phrases = pack.phrases;

    let cache = this.phraseCaches.get(locale);
    if (!cache) {
      cache = new Map();
      this.phraseCaches.set(locale, cache);
    }
    const cached = cache.get(text);
    if (cached !== undefined) return cached;

    const lead = text.match(/^\s*/)?.[0] ?? '';
    const trail = text.match(/\s*$/)?.[0] ?? '';
    const rawCore = text.slice(lead.length, text.length - trail.length);
    if (!rawCore) return text;
    const core = rawCore.includes('\n') ? normalizeLookupText(rawCore) : rawCore;

    let translated: string | undefined =
      phrases?.exact[core] ?? phrases?.exact[rawCore] ?? this.getMessageReverseMap(locale).get(core);

    if (translated === undefined && phrases) {
      for (const rule of phrases.patterns) {
        if (rule.match.test(core)) {
          translated =
            typeof rule.replace === 'function'
              ? core.replace(rule.match, rule.replace)
              : core.replace(rule.match, rule.replace);
          break;
        }
      }
    }

    if (translated === undefined && phrases?.transform) {
      const transformed = phrases.transform(core);
      if (transformed !== core) translated = transformed;
    }

    const result = translated !== undefined ? `${lead}${translated}${trail}` : text;
    if (cache.size >= PHRASE_CACHE_LIMIT) cache.clear();
    cache.set(text, result);
    return result;
  }

  clearCache(): void {
    this.phraseCaches.clear();
    this.messageReverseIndex.clear();
  }

  private getFormatter(
    locale: LocaleCode,
    cacheKey: string,
    options: Intl.DateTimeFormatOptions,
  ): Intl.DateTimeFormat {
    const fullKey = `${locale}:${cacheKey}`;
    let formatter = this.dateFormatters.get(fullKey);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(getLocaleMeta(locale).intlLocale, options);
      this.dateFormatters.set(fullKey, formatter);
    }
    return formatter;
  }

  formatDateTime(timestamp: number, locale: LocaleCode = this.locale): string {
    return this.getFormatter(locale, 'datetime', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).format(timestamp);
  }

  formatTime(timestamp: number, locale: LocaleCode = this.locale): string {
    return this.getFormatter(locale, 'time', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(timestamp);
  }

  formatDate(timestamp: number, locale: LocaleCode = this.locale): string {
    return this.getFormatter(locale, 'date', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(timestamp);
  }
}

export function createI18n(initialLocale: LocaleCode = DEFAULT_LOCALE): I18nEngine {
  return new I18nEngine(initialLocale);
}

export const i18n = createI18n(DEFAULT_LOCALE);

export const getLocale = (): LocaleCode => i18n.getLocale();
export const setLocale = (locale: unknown): LocaleCode => i18n.setLocale(locale);
export const subscribeLocale = (listener: () => void): (() => void) => i18n.subscribe(listener);
export const t = (key: MessageKey, params?: TranslationParams, locale?: LocaleCode): string =>
  i18n.t(key, params, locale);
export const translateText = (text: string, locale?: LocaleCode): string =>
  i18n.translateText(text, locale);
export const formatDateTime = (timestamp: number, locale?: LocaleCode): string =>
  i18n.formatDateTime(timestamp, locale);
export const formatTime = (timestamp: number, locale?: LocaleCode): string =>
  i18n.formatTime(timestamp, locale);
export const formatDate = (timestamp: number, locale?: LocaleCode): string =>
  i18n.formatDate(timestamp, locale);