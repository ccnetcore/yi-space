import type { ReactNode } from 'react';
import {
  Briefcase,
  Cloud,
  Home,
  Laptop,
  Monitor,
  Server,
  Terminal,
  Upload,
} from 'lucide-react';
import { DEFAULT_HOST_AVATAR, HOST_AVATAR_PRESETS } from '../shared/remote-host';

interface BuiltinAvatarStyle {
  bg: string;
  fg: string;
  ring: string;
  icon: (size: number) => ReactNode;
}

const BUILTIN_STYLES: Record<string, BuiltinAvatarStyle> = {
  'host:desktop': {
    bg: 'linear-gradient(145deg, #27272a 0%, #161618 100%)',
    fg: '#f4f4f5',
    ring: 'rgba(255, 255, 255, 0.12)',
    icon: (size) => <Monitor size={size} strokeWidth={1.85} />,
  },
  'host:laptop': {
    bg: 'linear-gradient(145deg, #1f2937 0%, #141a24 100%)',
    fg: '#9ec5fe',
    ring: 'rgba(158, 197, 254, 0.22)',
    icon: (size) => <Laptop size={size} strokeWidth={1.85} />,
  },
  'host:office': {
    bg: 'linear-gradient(145deg, #2a2621 0%, #1a1815 100%)',
    fg: '#e5cd99',
    ring: 'rgba(229, 205, 153, 0.22)',
    icon: (size) => <Briefcase size={size} strokeWidth={1.85} />,
  },
  'host:home': {
    bg: 'linear-gradient(145deg, #1b2a25 0%, #121d19 100%)',
    fg: '#7fd1b0',
    ring: 'rgba(127, 209, 176, 0.22)',
    icon: (size) => <Home size={size} strokeWidth={1.85} />,
  },
  'host:server': {
    bg: 'linear-gradient(145deg, #252132 0%, #171421 100%)',
    fg: '#bfb0ea',
    ring: 'rgba(191, 176, 234, 0.22)',
    icon: (size) => <Server size={size} strokeWidth={1.85} />,
  },
  'host:terminal': {
    bg: 'linear-gradient(145deg, #1c1c1f 0%, #0d0d0f 100%)',
    fg: '#e4e4e7',
    ring: 'rgba(255, 255, 255, 0.14)',
    icon: (size) => <Terminal size={size} strokeWidth={1.95} />,
  },
  'host:cloud': {
    bg: 'linear-gradient(145deg, #1a2930 0%, #111b20 100%)',
    fg: '#8dcce0',
    ring: 'rgba(141, 204, 224, 0.22)',
    icon: (size) => <Cloud size={size} strokeWidth={1.85} />,
  },
};

export function HostAvatar({
  value = DEFAULT_HOST_AVATAR,
  size = 40,
  className = '',
}: {
  value?: string;
  size?: number;
  className?: string;
}) {
  const normalized = value || DEFAULT_HOST_AVATAR;
  const radius = Math.max(6, Math.round(size * 0.22));
  const iconSize = Math.max(12, Math.round(size * 0.5));

  if (/^data:image\/(png|jpeg|webp);base64,/.test(normalized)) {
    return (
      <span
        className={`host-avatar host-avatar-img ${className}`}
        style={{ width: size, height: size, borderRadius: radius }}
      >
        <img src={normalized} alt="主机头像" />
      </span>
    );
  }

  const builtin = BUILTIN_STYLES[normalized];
  if (builtin) {
    return (
      <span
        className={`host-avatar host-avatar-glyph ${className}`}
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          background: builtin.bg,
          color: builtin.fg,
          boxShadow: `inset 0 0 0 1px ${builtin.ring}`,
        }}
        aria-hidden="true"
      >
        {builtin.icon(iconSize)}
      </span>
    );
  }

  return (
    <span
      className={`host-avatar host-avatar-brand ${className}`}
      style={{ width: size, height: size, borderRadius: radius }}
    >
      <img src="./icon.png" alt="YiSpace" />
    </span>
  );
}

export function HostAvatarPicker({
  value,
  onChange,
  onUpload,
  disabled = false,
}: {
  value?: string;
  onChange: (next: string) => void;
  onUpload?: () => Promise<void> | void;
  disabled?: boolean;
}) {
  const current = value || DEFAULT_HOST_AVATAR;
  return (
    <div className="host-avatar-picker">
      <div className="host-avatar-picker-grid">
        {HOST_AVATAR_PRESETS.map((preset) => {
          const selected = current === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              className={`host-avatar-option ${selected ? 'selected' : ''}`}
              title={preset.label}
              aria-label={`选择${preset.label}头像`}
              aria-pressed={selected}
              onClick={() => onChange(preset.id)}
            >
              <HostAvatar value={preset.id} size={34} />
              <span>{preset.label}</span>
            </button>
          );
        })}
        {onUpload && (
          <button
            type="button"
            disabled={disabled}
            className={`host-avatar-option host-avatar-upload ${
              /^data:image\//.test(current) ? 'selected' : ''
            }`}
            title="上传本地图片作为头像"
            onClick={() => void onUpload()}
          >
            {/^data:image\//.test(current) ? (
              <HostAvatar value={current} size={34} />
            ) : (
              <span className="host-avatar-upload-box" aria-hidden="true">
                <Upload size={16} />
              </span>
            )}
            <span>上传图片</span>
          </button>
        )}
      </div>
    </div>
  );
}