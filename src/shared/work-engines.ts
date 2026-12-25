import type { ToolEnvironment } from './workbench';

export const engineIds = ['codex', 'claudeCode', 'antigravity'] as const;
export type WorkEngine = typeof engineIds[number];

export const workEngines = {
  codex: {
    name: 'Codex', command: 'codex', cliPath: 'codex', cliPackage: '@openai/codex',
    adapter: 'codex-acp', adapterPath: 'adapter', adapterPackage: '@agentclientprotocol/codex-acp',
    adapterArgs: [], protocol: 'Responses', switchModes: true,
  },
  claudeCode: {
    name: 'Claude Code', command: 'claude', cliPath: 'claude', cliPackage: '@anthropic-ai/claude-code',
    adapter: 'claude-agent-acp', adapterPath: 'claudeAdapter', adapterPackage: '@agentclientprotocol/claude-agent-acp',
    adapterArgs: [], protocol: 'Messages', switchModes: true,
  },
  antigravity: {
    name: 'Antigravity CLI', command: 'agy', cliPath: 'agy', cliPackage: null,
    adapter: 'agy', adapterPath: 'agy', adapterPackage: null, adapterArgs: ['acp'],
    protocol: 'native', switchModes: true,
  },
} as const satisfies Record<WorkEngine, {
  name: string; command: string; cliPath: keyof ToolEnvironment; cliPackage: string | null;
  adapter: string; adapterPath: keyof ToolEnvironment; adapterPackage: string | null; adapterArgs: readonly string[];
  protocol: 'Responses' | 'Messages' | 'native'; switchModes: boolean;
}>;

export const antigravityInstallUrl = 'https://antigravity.google/docs/getting-started';
export const agyFullAccess = '--dangerously-skip-permissions';
export const fullAccessModes = {
  codex: ['agent-full-access', 'full-access'],
  claudeCode: ['bypassPermissions'],
  antigravity: [agyFullAccess],
} satisfies Record<WorkEngine, string[]>;

export function localAcpArgs(engine: WorkEngine, permission?: string) {
  const args = workEngines[engine].adapterArgs;
  return engine === 'antigravity' && (permission ?? agyFullAccess) === agyFullAccess
    ? [...args, agyFullAccess] : [...args];
}
export const DEFAULT_REMOTE_ACP_MODEL = 'gemini-4-neon-acp';
export const DEFAULT_REMOTE_ACP_ENDPOINT = 'https://yxai.chat/acp/api/sessions';

export function workInstallArgs(engine: WorkEngine, part: 'cli' | 'adapter') {
  const tool = workEngines[engine];
  const pkg = part === 'cli' ? tool.cliPackage : tool.adapterPackage;
  return pkg ? ['install', '-g', pkg] : undefined;
}
