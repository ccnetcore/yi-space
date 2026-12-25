export interface Plugin {
  id: string;
  kind: 'builtin' | 'custom';
  name: string;
  enabled: boolean;
  installed: boolean;
  configured: boolean;
  connected?: boolean;
  error?: string;
  checked?: boolean;
  detail?: string;
  revision: number;
  mailSettings?: MailSettings;
  gitlabSettings?: GitLabSettings;
}

export interface GitLabSettings {
  url: string;
  project: string;
  target: string;
  access: 'read' | 'write' | 'merge';
  automation: 'off' | 'commit' | 'mr' | 'merge';
  allowHttp: boolean;
}

export const defaultGitLabSettings: GitLabSettings = {
  url: '',
  project: '',
  target: '',
  access: 'read',
  automation: 'off',
  allowHttp: false,
};

export function isBuiltinMcp(id: string) {
  return id === 'github-mcp' || id === 'gitlab-mcp';
}

export function gitlabAccessLabel(settings?: GitLabSettings) {
  if (settings?.automation === 'merge') return '允许自动合并';
  if (settings?.access === 'merge') return '允许合并';
  if (settings?.access === 'write') return '允许写入';
  return '只读';
}

export const defaultMailSettings = {
  address: '',
  imapHost: 'imap.qq.com',
  imapPort: 993,
  imapTls: 'tls' as 'tls' | 'starttls',
  smtpHost: 'smtp.qq.com',
  smtpPort: 465,
  smtpTls: 'tls' as 'tls' | 'starttls',
};
export type MailSettings = typeof defaultMailSettings;

export function builtinPlugins(): Plugin[] {
  return [
    ['qq-mail', 'QQ 邮箱'],
    ['tmeet', '腾讯会议'],
    ['tencent-docs', '腾讯文档'],
    ['github-mcp', 'GitHub MCP'],
    ['gitlab-mcp', 'GitLab MCP'],
  ].map(([id, name]) => ({
    id,
    name,
    kind: 'builtin',
    enabled: false,
    installed: false,
    configured: false,
    revision: 1,
  }));
}
export function availablePlugin(p: Plugin) {
  return p.enabled && p.configured && (p.kind === 'custom' || !!p.connected);
}
export function selectedPlugins(plugins: Plugin[], ids?: string[]) {
  return plugins.filter((p) => availablePlugin(p) && ids?.includes(p.id));
}
