import type { RemotePermission } from '../shared/workbench';
export interface RemoteToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}
export const LOCAL_TOOL_DEFINITIONS: {
  name: string;
  kind: string;
  description: string;
  parameters: object;
}[];
export function toolsForPermission(permission: RemotePermission): typeof LOCAL_TOOL_DEFINITIONS;
export function executeLocalTool(
  root: string,
  call: RemoteToolCall,
  signal: AbortSignal,
  runtime: string,
  permission: RemotePermission,
): Promise<{ output: string; isError: boolean }>;
