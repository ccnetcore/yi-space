import { useState } from 'react';
import { ArrowLeft, LoaderCircle } from 'lucide-react';
import type { Snapshot } from '../shared/types';
import { USER_CONSOLE_URL } from '../shared/provider';
import { LanguageSelect, useI18n } from './i18n';
import { ProviderForm } from './panels';
import type { Act } from './ui';
import './login-page.css';

export function LoginPage({ state, act }: { state: Snapshot; act: Act }) {
  const { locale, t, translateText } = useI18n();
  const [mode, setMode] = useState<'yxai' | 'key'>('yxai');
  const [starting, setStarting] = useState(false);
  const auth = state.authorization;
  const waiting = auth?.status === 'waiting';
  const completing = auth?.status === 'completing';
  const busy = starting || auth?.status === 'preparing' || completing;
  const changeMode = async (next: typeof mode) => {
    if (next === mode || completing) return;
    if (await act('auth.cancel')) setMode(next);
  };
  const start = async () => {
    if (busy) return;
    setStarting(true);
    try {
      await act(waiting ? 'auth.open' : 'auth.start');
    } finally {
      setStarting(false);
    }
  };
  return (
    <>
      <div className="login-locale-bar">
        <LanguageSelect variant="pill" className="login-locale-switcher" />
      </div>
      <div className="login-entry">
        <div className="login-brand">
          <button
            type="button"
            className="brand-mark big"
            aria-label={t('login.openConsoleAria')}
            onClick={() => void act('link.open', USER_CONSOLE_URL)}
          >
            <img src="./icon.png" alt="YiSpace" />
          </button>
          <h1>
            YiSpace {(locale === 'zh-CN' || locale === 'zh-TW') && <span>{t('login.brandSub')}</span>}
          </h1>
          <p>{t('login.tagline')}</p>
        </div>
        {mode === 'key' ? (
          <div className="login-key-entry">
            <button className="text-button login-back" onClick={() => void changeMode('yxai')}>
              <ArrowLeft size={13} />
              {t('login.backToYxai')}
            </button>
            <ProviderForm state={state} act={act} first showBrand={false} />
          </div>
        ) : (
          <div className="account-login">
            <button className="primary account-login-button" disabled={busy} onClick={() => void start()}>
              {busy && <LoaderCircle className="login-spinner" size={17} />}
              {completing
                ? t('login.loggingIn')
                : busy
                  ? t('login.opening')
                  : waiting
                    ? t('login.reopenAuth')
                    : t('login.loginWithYxai')}
            </button>
            {waiting && !busy && (
              <div className="login-waiting" role="status">
                <LoaderCircle className="login-spinner" size={14} />
                <span>{t('login.waitingBrowser')}</span>
                <button className="text-button" onClick={() => void act('auth.cancel')}>
                  {t('common.cancel')}
                </button>
              </div>
            )}
            {auth?.message && (
              <p className="login-message" role="status">
                {translateText(auth.message)}
              </p>
            )}
            <div className="login-alternatives">
              <button className="text-button" disabled={busy} onClick={() => void changeMode('key')}>
                {t('login.loginWithApiKey')}
              </button>
              <span aria-hidden="true">·</span>
              <button className="text-button" disabled={busy} onClick={() => void act('onboard.skip')}>
                {t('login.skipLogin')}
              </button>
            </div>
            {state.settings.signedOut && <small>{t('login.signedOutNotice')}</small>}
          </div>
        )}
      </div>
    </>
  );
}