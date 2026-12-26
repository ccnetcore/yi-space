import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LOCALE,
  LOCALE_CODES,
  SUPPORTED_LOCALES,
  createI18n,
  getLocaleMeta,
  getLocalePack,
  interpolate,
  isLocaleCode,
  normalizeLocale,
  type LocaleCode,
  type MessageKey,
} from '../src/shared/i18n';

describe('shared i18n engine', () => {
  it('defaults to Simplified Chinese (zh-CN) and exposes all 4 registered locales', () => {
    expect(DEFAULT_LOCALE).toBe('zh-CN');
    expect(LOCALE_CODES).toEqual(['zh-CN', 'zh-TW', 'en-US', 'ja-JP']);
    expect(SUPPORTED_LOCALES.map((item) => item.nativeName)).toEqual([
      '简体中文',
      '繁體中文',
      'English',
      '日本語',
    ]);
    for (const code of LOCALE_CODES) expect(isLocaleCode(code)).toBe(true);
    expect(isLocaleCode('fr-FR')).toBe(false);
  });

  it('normalizes locale aliases and falls back safely to zh-CN', () => {
    expect(normalizeLocale('zh')).toBe('zh-CN');
    expect(normalizeLocale('zh_CN')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hans')).toBe('zh-CN');
    expect(normalizeLocale('zh-TW')).toBe('zh-TW');
    expect(normalizeLocale('zh-HK')).toBe('zh-TW');
    expect(normalizeLocale('zh-Hant')).toBe('zh-TW');
    expect(normalizeLocale('en')).toBe('en-US');
    expect(normalizeLocale('en-GB')).toBe('en-US');
    expect(normalizeLocale('ja')).toBe('ja-JP');
    expect(normalizeLocale('jp')).toBe('ja-JP');
    expect(normalizeLocale('unknown')).toBe('zh-CN');
    expect(normalizeLocale(undefined)).toBe('zh-CN');
    expect(normalizeLocale('', 'en-US')).toBe('en-US');
  });

  it('keeps complete key parity across zh-CN, zh-TW, en-US, and ja-JP message catalogs', () => {
    const zhKeys = Object.keys(getLocalePack('zh-CN').messages).sort();
    for (const code of LOCALE_CODES as readonly LocaleCode[]) {
      const pack = getLocalePack(code);
      expect(Object.keys(pack.messages).sort()).toEqual(zhKeys);
      for (const key of zhKeys as MessageKey[]) {
        expect(pack.messages[key].trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('interpolates parameters cleanly and notifies subscribers on locale switch', () => {
    expect(interpolate('已获取 {count} 个模型', { count: 12 })).toBe('已获取 12 个模型');
    expect(interpolate('Missing {unknown}', {})).toBe('Missing {unknown}');

    const engine = createI18n();
    const listener = vi.fn();
    const unsubscribe = engine.subscribe(listener);

    expect(engine.getLocale()).toBe('zh-CN');
    expect(engine.t('login.loginWithYxai')).toBe('使用意心 Ai 登录');
    expect(engine.t('settings.appearance.currentPx', { size: 15 })).toBe('当前 15px');

    engine.setLocale('en-US');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getLocaleMeta(engine.getLocale()).intlLocale).toBe('en-US');
    expect(engine.t('login.loginWithYxai')).toBe('Sign in with YiXin AI');
    expect(engine.t('settings.appearance.currentPx', { size: 15 })).toBe('Current: 15px');

    engine.setLocale('ja-JP');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(engine.t('login.loginWithYxai')).toBe('YiXin AI でログイン');

    engine.setLocale('zh-TW');
    expect(listener).toHaveBeenCalledTimes(3);
    expect(engine.t('login.loginWithYxai')).toBe('使用意心 Ai 登入');

    // Setting same locale does not emit duplicate notification
    engine.setLocale('zh-TW');
    expect(listener).toHaveBeenCalledTimes(3);

    unsubscribe();
    engine.setLocale('zh-CN');
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('translates exact phrases, multi-line text, reverse messages, patterns, and zh-TW terms', () => {
    const en = createI18n('en-US');
    expect(en.translateText('连接管理')).toBe('Connections');
    expect(en.translateText('  保存配置  ')).toBe('  Save Config  ');
    expect(en.translateText('上下文展示上限（tokens）')).toBe('Context Display Limit (tokens)');
    expect(en.translateText('自定义模型 ID（每行一个）')).toBe('Custom Model IDs (one per line)');
    expect(en.translateText('  自动感知窗口焦点状态，\n  在任务完成或智能体等待回答时及时通知你。  ')).toBe(
      '  Automatically detects window focus and alerts you when tasks complete or an Agent needs input.  ',
    );
    expect(
      en.translateText('自动感知窗口焦点状态，在任务完成或智能体等待回答时及时通知你。'),
    ).toBe('Automatically detects window focus and alerts you when tasks complete or an Agent needs input.');
    expect(en.translateText('当前版本 0.8.0')).toBe('Current version 0.8.0');
    expect(en.translateText('授权已过期，请重新登录。')).toBe(
      'Authorization expired. Please sign in again.',
    );

    const tw = createI18n('zh-TW');
    expect(tw.translateText('默认文件夹与终端插件连接')).toBe('預設資料夾與終端機外掛連線');
    expect(tw.translateText('保存后恢复备份日志')).toBe('儲存後恢復備份日誌');

    expect(en.translateText('终端切换与多窗口分屏')).toBe('Terminal Switch & Split Windows');
    expect(en.translateText('将 Codex 桌面端会话切换到终端模式')).toBe(
      'Switch a Codex Desktop session to Terminal mode',
    );
    expect(en.translateText('在工作区开启多窗口分屏布局')).toBe(
      'Open a split-window layout in the workspace',
    );

    const ja = createI18n('ja-JP');
    expect(ja.translateText('上下文展示上限（tokens）')).toBe('コンテキスト表示上限（tokens）');
    expect(ja.translateText('开启 YiSpace 通知')).toBe('YiSpace 通知を有効にする');
    expect(ja.translateText('终端切换与多窗口分屏')).toBe('ターミナル切替とマルチウィンドウ分割');
  });
});