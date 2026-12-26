import type { WorkEngine } from './work-engines';

export type CapabilityKind = 'extension' | 'skill' | 'mcp' | 'ssh';
export interface Capability {
  id: string;
  kind: CapabilityKind;
  name: string;
  description: string;
  avatar?: import('./ssh').SshAvatar;
  engine?: WorkEngine;
  scope?: 'global' | 'project' | 'legacy';
  path?: string;
  unavailable?: string;
  enabled?: boolean;
}
export const capabilityLabels = { extension: '扩展', skill: 'Skills', mcp: 'MCP', ssh: 'SSH' };
export type CapabilityContext = { terminalId: string } | { conversationId: string };
