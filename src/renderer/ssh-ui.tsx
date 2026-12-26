import { Box, Cloud, CodeXml, Database, Globe2, Server } from 'lucide-react';
import type { SshAvatar } from '../shared/ssh';
import type { TerminalRecord } from '../shared/workbench';
import { EngineMark } from './codex-mark';
import './ssh.css';

const avatars = {
  server: [Server, '服务器', '#127d74'],
  cloud: [Cloud, '云端', '#2672cc'],
  database: [Database, '数据库', '#8154ce'],
  box: [Box, '容器', '#c06a23'],
  globe: [Globe2, '网络', '#288349'],
  code: [CodeXml, '开发', '#b64172'],
} as const;

export function SshAvatarIcon({ avatar, size = 34 }: { avatar: SshAvatar; size?: number }) {
  const [Icon, label, background] = avatars[avatar];
  return (
    <span className="ssh-avatar" title={label} style={{ background, width: size, height: size }}>
      <Icon size={Math.round(size * 0.58)} aria-hidden="true" />
    </span>
  );
}

export function SshMark({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10 19H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h15a2 2 0 0 1 2 2v3M5.5 8l3 3-3 3m4.5 0h1" />
      <rect x="13" y="13" width="9" height="8" rx="1.8" />
      <path d="M15 13v-1.5a2.5 2.5 0 0 1 5 0V13m-2.5 3.5v1" />
    </svg>
  );
}

export function PowerShellMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M5.4 3H22a1.4 1.4 0 0 1 1.4 1.7l-3.5 15A1.7 1.7 0 0 1 18.2 21H2a1.4 1.4 0 0 1-1.4-1.7l3.5-15A1.5 1.5 0 0 1 5.4 3Z"
        fill="#2876cf"
      />
      <path
        d="m9 7 4.6 5-7.2 5m6.4 0h4"
        stroke="white"
        strokeWidth="2"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SessionMark({ record, size = 16 }: { record: TerminalRecord; size?: number }) {
  if (record.target?.kind === 'ssh') return <SshMark size={size} />;
  if (record.target?.kind === 'powershell') return <PowerShellMark size={size} />;
  return <EngineMark engine={record.engine} size={size} />;
}
