import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Globe } from 'lucide-react';
import type { LocaleCode } from '../../shared/i18n';
import { useI18n } from './provider';
import './language-select.css';

export function LanguageSelect({
  variant = 'select',
  value,
  onChange,
  ariaLabel,
  className = '',
  disabled = false,
}: {
  variant?: 'select' | 'pill';
  value?: LocaleCode;
  onChange?: (next: LocaleCode) => void | Promise<void>;
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
}) {
  const { locale, locales, setLocale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const current = value ?? locale;
  const currentMeta = locales.find((item) => item.code === current) ?? locales[0];
  const label = ariaLabel ?? t('common.selectLanguage');

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !rootRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleChange = (next: LocaleCode) => {
    setOpen(false);
    if (onChange) {
      void onChange(next);
    } else {
      void setLocale(next);
    }
  };

  if (variant === 'pill') {
    return (
      <div
        ref={rootRef}
        className={`i18n-pill-dropdown ${open ? 'open' : ''} ${className}`.trim()}
        data-i18n-ignore
      >
        <button
          type="button"
          className="i18n-pill-trigger"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setOpen((prev) => !prev)}
        >
          <Globe size={14} className="i18n-pill-icon" aria-hidden="true" />
          <span className="i18n-pill-label">{currentMeta.nativeName}</span>
          <ChevronDown size={13} className="i18n-pill-chevron" aria-hidden="true" />
        </button>
        {open && (
          <div className="i18n-pill-menu" role="menu" aria-label={label}>
            {locales.map((item) => {
              const selected = item.code === current;
              return (
                <button
                  key={item.code}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  className={`i18n-pill-option${selected ? ' selected' : ''}`}
                  onClick={() => handleChange(item.code)}
                >
                  <span>{item.nativeName}</span>
                  {selected && <Check size={14} className="i18n-pill-check" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <select
      aria-label={label}
      data-i18n-ignore
      className={`settings-compact-select ${className}`.trim()}
      value={current}
      disabled={disabled}
      onChange={(e) => handleChange(e.target.value as LocaleCode)}
    >
      {locales.map((item) => (
        <option key={item.code} value={item.code}>
          {item.nativeName}
        </option>
      ))}
    </select>
  );
}