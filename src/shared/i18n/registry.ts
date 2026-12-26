export const DEFAULT_LOCALE = 'zh-CN' as const;

export interface LocaleMeta {
  readonly code: LocaleCode;
  /** Native display name shown in language selectors */
  readonly nativeName: string;
  /** Short badge label (e.g. for compact pill trigger) */
  readonly shortLabel: string;
  /** BCP 47 tag passed to Intl formatters and <html lang> */
  readonly intlLocale: string;
  /** Text direction for future RTL locales */
  readonly dir: 'ltr' | 'rtl';
}

export const SUPPORTED_LOCALES = [
  {
    code: 'zh-CN',
    nativeName: '简体中文',
    shortLabel: '简中',
    intlLocale: 'zh-CN',
    dir: 'ltr',
  },
  {
    code: 'zh-TW',
    nativeName: '繁體中文',
    shortLabel: '繁中',
    intlLocale: 'zh-TW',
    dir: 'ltr',
  },
  {
    code: 'en-US',
    nativeName: 'English',
    shortLabel: 'EN',
    intlLocale: 'en-US',
    dir: 'ltr',
  },
  {
    code: 'ja-JP',
    nativeName: '日本語',
    shortLabel: '日本語',
    intlLocale: 'ja-JP',
    dir: 'ltr',
  },
] as const;

export type LocaleCode = (typeof SUPPORTED_LOCALES)[number]['code'];

export const LOCALE_CODES: readonly [LocaleCode, ...LocaleCode[]] = [
  SUPPORTED_LOCALES[0].code,
  ...SUPPORTED_LOCALES.slice(1).map((item) => item.code),
];

const localeMap = new Map<string, LocaleMeta>(
  SUPPORTED_LOCALES.map((item) => [item.code.toLowerCase(), item]),
);

const localeAliases: Record<string, LocaleCode> = {
  zh: 'zh-CN',
  'zh-cn': 'zh-CN',
  'zh-hans': 'zh-CN',
  'zh-sg': 'zh-CN',
  'zh-tw': 'zh-TW',
  'zh-hk': 'zh-TW',
  'zh-mo': 'zh-TW',
  'zh-hant': 'zh-TW',
  en: 'en-US',
  'en-us': 'en-US',
  'en-gb': 'en-US',
  ja: 'ja-JP',
  'ja-jp': 'ja-JP',
  jp: 'ja-JP',
};

export function isLocaleCode(value: unknown): value is LocaleCode {
  return typeof value === 'string' && SUPPORTED_LOCALES.some((item) => item.code === value);
}

export function normalizeLocale(value: unknown, fallback: LocaleCode = DEFAULT_LOCALE): LocaleCode {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const exact = localeMap.get(trimmed.toLowerCase());
  if (exact) return exact.code;
  const lower = trimmed.toLowerCase().replace(/_/g, '-');
  if (localeAliases[lower]) return localeAliases[lower];
  const prefix = lower.split('-')[0];
  if (localeAliases[prefix]) return localeAliases[prefix];
  return fallback;
}

export function getLocaleMeta(locale: LocaleCode): LocaleMeta {
  return localeMap.get(locale.toLowerCase()) ?? SUPPORTED_LOCALES[0];
}