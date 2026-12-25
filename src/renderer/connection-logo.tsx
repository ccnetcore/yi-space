import { useId } from 'react';
import type { ConnectionKind } from '../shared/connections';

function WeixinLogo() {
  return (
    <svg viewBox="0 0 64 64" width="100%" height="100%" fill="none" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#07C160" />
      {/* Rear larger WeChat bubble */}
      <path
        d="M25.5 14C16.39 14 9 20.13 9 27.68c0 4.3 2.38 8.13 6.13 10.65l-1.56 4.67 5.38-2.69c2.04.64 4.24.99 6.55.99 9.11 0 16.5-6.13 16.5-13.62S34.61 14 25.5 14Z"
        fill="#FFFFFF"
      />
      <circle cx="20.1" cy="24.5" r="2.15" fill="#07C160" />
      <circle cx="30.9" cy="24.5" r="2.15" fill="#07C160" />
      {/* Foreground smaller WeChat bubble with clean green separation outline */}
      <path
        d="M40.8 27.2c-7.51 0-13.6 5.05-13.6 11.28 0 6.23 6.09 11.28 13.6 11.28 1.66 0 3.25-.25 4.72-.71l4.46 2.23-1.27-3.82c3.28-2.06 5.69-5.32 5.69-8.98 0-6.23-6.09-11.28-13.6-11.28Z"
        fill="#FFFFFF"
        stroke="#07C160"
        strokeWidth="2.4"
        strokeLinejoin="round"
        paintOrder="stroke"
      />
      <circle cx="36.4" cy="36.4" r="1.8" fill="#07C160" />
      <circle cx="45.2" cy="36.4" r="1.8" fill="#07C160" />
    </svg>
  );
}

function FeishuLogo() {
  const uid = useId();
  const topId = `${uid}-top`;
  const mainId = `${uid}-main`;
  return (
    <svg viewBox="0 0 64 64" width="100%" height="100%" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={topId} x1="16" y1="12" x2="41" y2="36" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#00E5C4" />
          <stop offset="100%" stopColor="#00C4A7" />
        </linearGradient>
        <linearGradient id={mainId} x1="12" y1="24" x2="52" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3370FF" />
          <stop offset="100%" stopColor="#1456F0" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14" fill="#FFFFFF" />
      {/* Upper-left cyan-teal origami wing */}
      <path
        d="M19.8 11.8c-1.35-.72-2.8.28-2.8 1.82v14.8c0 3.85 2.15 7.36 5.56 9.15l5.94 3.12c3.52-2.66 7.52-6.78 11.9-11.95-5.8-4.7-12.68-12.66-20.6-16.94Z"
        fill={`url(#${topId})`}
      />
      {/* Main sweeping royal-blue lower body & right beak */}
      <path
        d="M13.6 22.8c-1.15-.6-2.6.24-2.6 1.56v7.15c0 10.55 8.55 19.1 19.1 19.1 9.65 0 18.08-6.48 22.4-17.92.54-1.42-.48-2.96-1.99-2.96h-10.2c-2.62 0-5.14 1.08-6.95 2.98-3.28 3.45-6.66 5.2-10.42 4.3-4.18-1-6.9-4.7-7.24-8.88-.18-2.25-.68-4.58-2.1-5.33Z"
        fill={`url(#${mainId})`}
      />
      {/* Deep navy inner fold shadow */}
      <path
        d="M28.5 40.69c4.5-3.15 8.32-6.85 11.9-10.96h-.09c-2.62 0-5.14 1.08-6.95 2.98-1.94 2.04-3.92 3.5-6.06 4.16.4 1.32.8 2.58 1.2 3.82Z"
        fill="#133C9A"
      />
    </svg>
  );
}

function QqLogo() {
  return (
    <svg viewBox="0 0 64 64" width="100%" height="100%" fill="none" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#FFFFFF" />
      {/* Golden-yellow feet */}
      <ellipse cx="23.5" cy="52.6" rx="6.6" ry="3.0" transform="rotate(-7 23.5 52.6)" fill="#FCAF17" />
      <ellipse cx="40.5" cy="52.6" rx="6.6" ry="3.0" transform="rotate(7 40.5 52.6)" fill="#FCAF17" />
      {/* Iconic black QQ penguin silhouette (head + flippers + torso) */}
      <path
        d="M32 9.8c-7.55 0-12.7 5.55-12.7 13.7 0 2.05.32 3.88.85 5.42-3.55 3.1-6.55 8.2-7.05 13.15-.22 2.15 1.15 3.35 2.65 2.65 1.48-.68 2.92-2.25 3.92-4.18.88 6.85 5.6 11.76 12.33 11.76s11.45-4.91 12.33-11.76c1 1.93 2.44 3.5 3.92 4.18 1.5.7 2.87-.5 2.65-2.65-.5-4.95-3.5-10.05-7.05-13.15.53-1.54.85-3.37.85-5.42C44.7 15.35 39.55 9.8 32 9.8Z"
        fill="#171717"
      />
      {/* White belly */}
      <ellipse cx="32" cy="41.4" rx="10.4" ry="9.1" fill="#FFFFFF" />
      {/* Signature red scarf & hanging tail */}
      <path
        d="M19.8 31.4v10.2c0 1.45 1.15 2.4 2.55 2.4h1.1c1.35 0 2.35-.95 2.35-2.3v-8.8l-6-1.5Z"
        fill="#E52328"
      />
      <path
        d="M18.9 28.9c3.75 2.35 8.25 3.55 13.1 3.55s9.35-1.2 13.1-3.55c.72 1.38 1.1 2.72 1.18 3.95-4.15 2.55-8.95 3.82-14.28 3.82s-10.13-1.27-14.28-3.82c.08-1.23.46-2.57 1.18-3.95Z"
        fill="#EB2A2F"
      />
      {/* Eyes */}
      <ellipse cx="27.3" cy="20.4" rx="2.65" ry="3.7" fill="#FFFFFF" />
      <ellipse cx="36.7" cy="20.4" rx="2.65" ry="3.7" fill="#FFFFFF" />
      <ellipse cx="27.9" cy="20.6" rx="1.25" ry="1.95" fill="#171717" />
      <ellipse cx="36.1" cy="20.6" rx="1.25" ry="1.95" fill="#171717" />
      <circle cx="27.3" cy="19.6" r="0.55" fill="#FFFFFF" />
      <circle cx="35.5" cy="19.6" r="0.55" fill="#FFFFFF" />
      {/* Golden-yellow smiling beak */}
      <path
        d="M23.8 26.6c2.2-1.85 5.15-2.7 8.2-2.7s6 .85 8.2 2.7c.42.35.38.98-.06 1.28-2.35 1.6-5.22 2.47-8.14 2.47s-5.79-.87-8.14-2.47c-.44-.3-.48-.93-.06-1.28Z"
        fill="#FCAF17"
      />
      <path
        d="M25.6 27.1c1.95 1.05 4.15 1.55 6.4 1.55s4.45-.5 6.4-1.55"
        stroke="#E68A00"
        strokeWidth="0.95"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function ToolMark({ kind, small = false }: { kind: ConnectionKind; small?: boolean }) {
  const cls = `weixin-mark connection-mark ${kind === 'feishu' ? 'feishu-mark' : kind === 'qqbot' ? 'qqbot-mark' : ''} ${small ? 'small' : ''}`;
  return (
    <span className={cls.trim()} aria-hidden="true">
      {kind === 'feishu' ? <FeishuLogo /> : kind === 'qqbot' ? <QqLogo /> : <WeixinLogo />}
    </span>
  );
}