export const YSRP_VERSION = 1 as const;
export const YSRP_PATH = '/yispace/ws';
export const PAIRING_CODE_LENGTH = 20 as const;
export const PAIRING_CODE_GROUP_SIZE = 4 as const;

export function normalizePairingCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase();
}

export function formatPairingCode(raw: string): string {
  const clean = normalizePairingCode(raw);
  if (!clean) return '';
  const groups: string[] = [];
  for (let i = 0; i < clean.length; i += PAIRING_CODE_GROUP_SIZE) {
    groups.push(clean.slice(i, i + PAIRING_CODE_GROUP_SIZE));
  }
  return groups.join('-');
}
export const DEFAULT_WEB_ORIGIN = 'https://yispace.chat';
export const WEB_PASSWORD_MIN_LENGTH = 12;
export const WEB_PASSWORD_MAX_LENGTH = 128;

const WEB_PASSWORD_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const WEB_PASSWORD_LOWER = 'abcdefghijkmnopqrstuvwxyz';
const WEB_PASSWORD_DIGIT = '23456789';
const WEB_PASSWORD_SPECIAL = '!@#$%^&*-_=+?';
const WEB_PASSWORD_ALL =
  WEB_PASSWORD_UPPER + WEB_PASSWORD_LOWER + WEB_PASSWORD_DIGIT + WEB_PASSWORD_SPECIAL;

function randomIndex(max: number): number {
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  let value = 0;
  do {
    globalThis.crypto.getRandomValues(buf);
    value = buf[0];
  } while (value >= limit);
  return value % max;
}

export function generateWebPassword(length = 16): string {
  const targetLength = Math.max(WEB_PASSWORD_MIN_LENGTH, Math.min(WEB_PASSWORD_MAX_LENGTH, length));
  const pick = (charset: string) => charset[randomIndex(charset.length)];
  const chars = [
    pick(WEB_PASSWORD_UPPER),
    pick(WEB_PASSWORD_UPPER),
    pick(WEB_PASSWORD_LOWER),
    pick(WEB_PASSWORD_LOWER),
    pick(WEB_PASSWORD_DIGIT),
    pick(WEB_PASSWORD_DIGIT),
    pick(WEB_PASSWORD_SPECIAL),
    pick(WEB_PASSWORD_SPECIAL),
  ];
  while (chars.length < targetLength) {
    chars.push(pick(WEB_PASSWORD_ALL));
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function validateWebPassword(password: string): { ok: true } | { ok: false; message: string } {
  if (password.length < WEB_PASSWORD_MIN_LENGTH) {
    return { ok: false, message: `登录密码至少需要 ${WEB_PASSWORD_MIN_LENGTH} 位` };
  }
  if (password.length > WEB_PASSWORD_MAX_LENGTH) {
    return { ok: false, message: `登录密码不能超过 ${WEB_PASSWORD_MAX_LENGTH} 位` };
  }
  if (/\s/.test(password)) {
    return { ok: false, message: '登录密码不能包含空格或换行' };
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[^A-Za-z0-9\s]/.test(password)) {
    return { ok: false, message: '登录密码需同时包含大写字母、小写字母和特殊字符' };
  }
  return { ok: true };
}

export const WEB_CONTACT_URL = 'https://yispace.chat/#contact';

export interface ParsedWebInviteLink {
  origin?: string;
  invite: string;
}

export interface ParsedPairLink {
  url?: string;
  code: string;
}

export type YiSpaceDeepLink =
  | {
      kind: 'web';
      raw: string;
      origin?: string;
      invite: string;
    }
  | {
      kind: 'pair';
      raw: string;
      url?: string;
      code: string;
    };

function readUrlParam(params: URLSearchParams, keys: string[]): string {
  for (const key of keys) {
    const value = params.get(key)?.trim();
    if (value) return value;
  }
  return '';
}

function extractHashParams(parsed: URL): URLSearchParams {
  return parsed.hash.startsWith('#')
    ? new URLSearchParams(parsed.hash.slice(1).replace(/^\?/, ''))
    : new URLSearchParams();
}

function getYiSpaceAction(parsed: URL): string {
  const host = parsed.hostname.toLowerCase();
  if (host) return host;
  return parsed.pathname.replace(/^\/+/, '').split('/')[0]?.toLowerCase() ?? '';
}

export function parseWebInviteLink(raw: string): ParsedWebInviteLink | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  const urlMatch = trimmed.match(/(?:yispace|https?|wss?):\/\/[^\s]+/i);
  const candidate = urlMatch ? urlMatch[0].replace(/[),.;'"\u3002\uff0c\uff1b]+$/, '') : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  const hashParams = extractHashParams(parsed);
  const invite =
    readUrlParam(parsed.searchParams, ['code', 'invite', 'token', 'auth', 'key']) ||
    readUrlParam(hashParams, ['code', 'invite', 'token', 'auth', 'key']);

  if (!invite) return null;

  const scheme = parsed.protocol.toLowerCase();
  if (scheme === 'yispace:') {
    const action = getYiSpaceAction(parsed);
    if (action && action !== 'web') return null;
    const rawOrigin =
      readUrlParam(parsed.searchParams, ['url', 'origin', 'server', 'host']) ||
      readUrlParam(hashParams, ['url', 'origin', 'server', 'host']);
    return {
      origin: rawOrigin || undefined,
      invite,
    };
  }

  if (scheme === 'https:' || scheme === 'http:' || scheme === 'wss:' || scheme === 'ws:') {
    const rawOrigin =
      readUrlParam(parsed.searchParams, ['url', 'origin', 'server']) ||
      `${scheme === 'wss:' ? 'https:' : scheme === 'ws:' ? 'http:' : scheme}//${parsed.host}`;
    return {
      origin: rawOrigin,
      invite,
    };
  }

  return null;
}

export function parsePairLink(raw: string): ParsedPairLink | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  const linkMatch = trimmed.match(/yispace:\/\/pair\/?(?:\?[^\s]+|#[^\s]+)/i);
  if (linkMatch) {
    const candidate = linkMatch[0].replace(/[),.;'"\u3002\uff0c\uff1b]+$/, '');
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol.toLowerCase() !== 'yispace:' || getYiSpaceAction(parsed) !== 'pair') return null;
      const hashParams = extractHashParams(parsed);
      const url =
        readUrlParam(parsed.searchParams, ['url', 'host', 'address']) ||
        readUrlParam(hashParams, ['url', 'host', 'address']);
      const code =
        readUrlParam(parsed.searchParams, ['code', 'pairingCode', 'token']) ||
        readUrlParam(hashParams, ['code', 'pairingCode', 'token']);
      if (!code) return null;
      return {
        url: url || undefined,
        code,
      };
    } catch {
      return null;
    }
  }

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as { code?: unknown; url?: unknown };
      const code = typeof parsed.code === 'string' ? parsed.code.trim() : '';
      const url = typeof parsed.url === 'string' ? parsed.url.trim() : '';
      if (code) {
        return {
          url: url || undefined,
          code,
        };
      }
    } catch {
      return null;
    }
  }

  return null;
}

export function parseYiSpaceDeepLink(raw: string): YiSpaceDeepLink | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  if (!/^yispace:\/\/[^\s]+$/i.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol.toLowerCase() !== 'yispace:') return null;
  const action = getYiSpaceAction(parsed);
  if (action === 'web') {
    const web = parseWebInviteLink(trimmed);
    if (!web) return null;
    return {
      kind: 'web',
      raw: trimmed,
      origin: web.origin,
      invite: web.invite,
    };
  }
  if (action === 'pair') {
    const pair = parsePairLink(trimmed);
    if (!pair) return null;
    return {
      kind: 'pair',
      raw: trimmed,
      url: pair.url,
      code: pair.code,
    };
  }
  return null;
}

export type RemotePlatform = 'yispace-desktop' | 'web' | 'android' | 'ios' | 'cli';
export type RemoteConnectionStatus =
  | 'local'
  | 'connecting'
  | 'online'
  | 'reconnecting'
  | 'offline'
  | 'revoked';

export type HostConnectionType = 'direct' | 'lan' | 'server' | 'nat' | 'cloud';
export type HostMode = 'connect' | 'expose' | 'web' | 'nat' | 'cloud';

export const DEFAULT_HOST_AVATAR = 'host:default';

export const HOST_AVATAR_PRESETS = [
  { id: 'host:default', label: '默认徽标' },
  { id: 'host:desktop', label: '台式主机' },
  { id: 'host:laptop', label: '笔记本' },
  { id: 'host:office', label: '办公电脑' },
  { id: 'host:home', label: '家用主机' },
  { id: 'host:server', label: '服务器' },
  { id: 'host:terminal', label: '开发机' },
  { id: 'host:cloud', label: '云端节点' },
] as const;

export interface HostConnectionModeMeta {
  id: HostMode;
  label: string;
  available: boolean;
  badge: string;
  headline: string;
  description: string;
  highlights: string[];
}

export const HOST_CONNECTION_MODES: readonly HostConnectionModeMeta[] = [
  {
    id: 'connect',
    label: '连接其他YiSpace主机',
    available: true,
    badge: '已开放',
    headline: '主动直连其他 YiSpace 主机',
    description: '通过统一的 YSRP 协议连接其他 Windows 或 Linux 版 YiSpace 主机（支持局域网 IP、公网地址或 WSS 反向代理），配对后即可切换并远程操作对方空间。',
    highlights: ['支持 Windows / Linux', '局域网与公网通用', '统一 YSRP 协议'],
  },
  {
    id: 'expose',
    label: '开放当前YiSpace主机',
    available: true,
    badge: '已开放',
    headline: '开放当前主机供其他设备连接',
    description: '开启本机主机监听服务并生成一次性配对码，让其他 YiSpace 通过局域网或公网（建议配合 TLS 反代 WSS）安全接入并操作当前空间。',
    highlights: ['一次性配对码', '可随时移除授权', '支持自定义访问地址'],
  },
  {
    id: 'web',
    label: 'YiSpace Web',
    available: true,
    badge: '已开放',
    headline: '用浏览器访问这台电脑的 YiSpace',
    description: '本机主动连接 YiSpace Web 服务。在手机、平板或电脑上打开专属地址，登录后即可聊天、管理任务和查看工作进度。使用期间请保持本机在线。',
    highlights: ['无需开放本机端口', '专属登录地址', '可与局域网同时使用'],
  },
  {
    id: 'nat',
    label: 'YiSpace Nat',
    available: false,
    badge: '即将开放',
    headline: '双端家用网络 Nat 桥接穿透',
    description: '两台 YiSpace 都处于普通家用网络或复杂内网中，无需公网 IP 与端口映射，通过 YiSpace Nat 服务桥接建立稳定连接。',
    highlights: ['免端口转发', '家里与公司互联', '自动桥接穿透'],
  },
  {
    id: 'cloud',
    label: 'YiSpace Cloud',
    available: false,
    badge: '即将开放',
    headline: '直连官方云端托管 YiSpace',
    description: '无需本地电脑开机或自建服务器，直接连接 YiSpace Cloud 官方远程部署的云端 YiSpace 实例，随时随地即开即用。',
    highlights: ['7×24 小时在线', '官方托管运维', '多端无缝同步'],
  },
] as const;

export function formatHostAddress(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
    const host = (parsed.protocol === 'wss:' ? 'wss://' : '') + parsed.host;
    if (parsed.pathname && parsed.pathname !== '/' && parsed.pathname !== YSRP_PATH) {
      return `${host}${parsed.pathname}`;
    }
    return host;
  } catch {
    return rawUrl.replace(/^ws:\/\//i, '').replace(/\/yispace\/ws\/?$/i, '');
  }
}

export interface HostContext {
  mode: 'local' | 'remote';
  activeHostId: string;
  hostName: string;
  avatar?: string;
  connectionType?: HostConnectionType;
  address?: string;
  status: RemoteConnectionStatus;
  attempt?: number;
  latencyMs?: number;
  error?: string;
}

export interface RemoteHostRecord {
  id: string;
  name: string;
  avatar?: string;
  connectionType?: HostConnectionType;
  url: string;
  hostId?: string;
  appVersion?: string;
  platform?: string;
  status: RemoteConnectionStatus;
  latencyMs?: number;
  error?: string;
  updatedAt: number;
}

export interface AuthorizedDevice {
  id: string;
  name: string;
  platform: RemotePlatform;
  appVersion: string;
  createdAt: number;
  lastSeenAt?: number;
  online: boolean;
}

export interface LocalHostSettings {
  enabled: boolean;
  name: string;
  avatar?: string;
  port: number;
  externalUrl: string;
}

export interface WebLicense {
  status: 'active' | 'expired' | 'disabled';
  expiresAt: number | null;
  maxDevices?: number;
}

export interface WebHostStatus {
  enabled: boolean;
  workAccess: boolean;
  status: 'stopped' | 'connecting' | 'online' | 'reconnecting' | 'error' | 'replaced' | 'expired' | 'disabled';
  license?: WebLicense;
  origin?: string;
  username?: string;
  address?: string;
  error?: string;
}

export interface HostManagementSnapshot {
  web: WebHostStatus;
  settings: LocalHostSettings;
  hostId: string;
  localAddress: string;
  serverStatus: 'stopped' | 'starting' | 'online' | 'error';
  serverError?: string;
  devices: AuthorizedDevice[];
  remotes: RemoteHostRecord[];
  context: HostContext;
}

export const YSRP_CONTROL_SESSIONS_CAPABILITY = 'control.sessions.v1';

export interface YsrpControlRequestFrame {
  v: 1;
  type: 'control.request';
  id: string;
  target: 'peer' | 'self';
  methods: string[];
  ttlMs: number;
}

export type YsrpControlDecisionFrame =
  | {
      v: 1;
      type: 'control.decision';
      id: string;
      accepted: true;
      sessionId: string;
      methods: string[];
      ttlMs: number;
    }
  | {
      v: 1;
      type: 'control.decision';
      id: string;
      accepted: false;
      error: { code: string; message: string };
    };

export interface YsrpControlRevokeFrame {
  v: 1;
  type: 'control.revoke';
  sessionId: string;
  reason?: string;
}

export type YsrpControlFrame =
  | YsrpControlRequestFrame
  | YsrpControlDecisionFrame
  | YsrpControlRevokeFrame;

export type YsrpClientFrame =
  | {
      v: 1;
      type: 'hello';
      auth: { mode: 'pair'; pairingCode: string } | { mode: 'token'; deviceToken: string };
      client: { deviceId: string; deviceName: string; platform: RemotePlatform; appVersion: string };
      capabilities: string[];
      subscriptions: string[];
    }
  | { v: 1; type: 'req'; id: string; method: string; params?: unknown; sessionId?: string }
  | { v: 1; type: 'res'; id: string; ok: true; result?: unknown }
  | { v: 1; type: 'res'; id: string; ok: false; error: { code: string; message: string; retryable: boolean } }
  | { v: 1; type: 'ping'; ts: number }
  | YsrpControlFrame;

export type YsrpServerFrame =
  | {
      v: 1;
      type: 'welcome';
      ok: true;
      host: {
        hostId: string;
        hostName: string;
        hostAvatar?: string;
        appVersion: string;
        platform: string;
      };
      deviceToken?: string;
      capabilities: string[];
    }
  | { v: 1; type: 'welcome'; ok: false; error: { code: string; message: string } }
  | { v: 1; type: 'req'; id: string; method: string; params?: unknown; sessionId?: string }
  | { v: 1; type: 'res'; id: string; ok: true; result?: unknown }
  | { v: 1; type: 'res'; id: string; ok: false; error: { code: string; message: string; retryable: boolean } }
  | { v: 1; type: 'event'; seq: number; event: string; data: unknown }
  | { v: 1; type: 'pong'; ts: number }
  | { v: 1; type: 'error'; code: string; message: string }
  | YsrpControlFrame;
