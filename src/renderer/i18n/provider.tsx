import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  formatDate,
  formatDateTime,
  formatTime,
  getLocaleMeta,
  i18n,
  normalizeLocale,
  type LocaleCode,
  type LocaleMeta,
  type MessageKey,
  type TranslationParams,
} from '../../shared/i18n';
import { UiLocaleBridge } from './dom-bridge';

const LOCALE_STORAGE_KEY = 'yispace.locale';

export function readStoredLocale(): LocaleCode {
  try {
    return normalizeLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY), DEFAULT_LOCALE);
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function writeStoredLocale(locale: LocaleCode): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export interface I18nContextValue {
  readonly locale: LocaleCode;
  readonly meta: LocaleMeta;
  readonly locales: readonly LocaleMeta[];
  readonly setLocale: (next: LocaleCode) => void | Promise<void>;
  readonly t: (key: MessageKey, params?: TranslationParams) => string;
  readonly translateText: (text: string) => string;
  readonly formatDateTime: (timestamp: number) => string;
  readonly formatTime: (timestamp: number) => string;
  readonly formatDate: (timestamp: number) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: DEFAULT_LOCALE,
  meta: getLocaleMeta(DEFAULT_LOCALE),
  locales: SUPPORTED_LOCALES,
  setLocale: () => {},
  t: (key, params) => i18n.t(key, params, DEFAULT_LOCALE),
  translateText: (text) => i18n.translateText(text, DEFAULT_LOCALE),
  formatDateTime: (timestamp) => formatDateTime(timestamp, DEFAULT_LOCALE),
  formatTime: (timestamp) => formatTime(timestamp, DEFAULT_LOCALE),
  formatDate: (timestamp) => formatDate(timestamp, DEFAULT_LOCALE),
});

export function I18nProvider({
  locale,
  onChangeLocale,
  children,
}: {
  locale: LocaleCode;
  onChangeLocale: (next: LocaleCode) => void | Promise<void>;
  children: ReactNode;
}) {
  const activeLocale = normalizeLocale(locale, DEFAULT_LOCALE);
  const bridgeRef = useRef<UiLocaleBridge | undefined>(undefined);

  // Keep shared singleton synchronized during render so pure helper calls reflect the active locale
  if (i18n.getLocale() !== activeLocale) {
    i18n.setLocale(activeLocale);
  }

  useLayoutEffect(() => {
    const meta = getLocaleMeta(activeLocale);
    document.documentElement.lang = meta.intlLocale;
    document.documentElement.dir = meta.dir;
    document.title = i18n.t('app.windowTitle', undefined, activeLocale);
    writeStoredLocale(activeLocale);

    if (!bridgeRef.current) {
      bridgeRef.current = new UiLocaleBridge(document.body);
    }
    bridgeRef.current.setLocale(activeLocale);
  }, [activeLocale]);

  useEffect(() => {
    return () => {
      bridgeRef.current?.dispose();
      bridgeRef.current = undefined;
    };
  }, []);

  const changeLocale = useCallback(
    (next: LocaleCode) => {
      const normalized = normalizeLocale(next, DEFAULT_LOCALE);
      i18n.setLocale(normalized);
      writeStoredLocale(normalized);
      return onChangeLocale(normalized);
    },
    [onChangeLocale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale: activeLocale,
      meta: getLocaleMeta(activeLocale),
      locales: SUPPORTED_LOCALES,
      setLocale: changeLocale,
      t: (key, params) => i18n.t(key, params, activeLocale),
      translateText: (text) => i18n.translateText(text, activeLocale),
      formatDateTime: (timestamp) => formatDateTime(timestamp, activeLocale),
      formatTime: (timestamp) => formatTime(timestamp, activeLocale),
      formatDate: (timestamp) => formatDate(timestamp, activeLocale),
    }),
    [activeLocale, changeLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export function useT() {
  return useContext(I18nContext).t;
}