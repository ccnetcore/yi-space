import type { WorkEngine } from './work-engines';

export type WorkMode = 'terminal' | 'acp';
export type AcpTurnResult =
  | { status: 'completed' | 'cancelled' }
  | { status: 'failed'; reason: string };

export interface AcpEntry {
  /** Outcome of the prompt that started this turn, attached to its user entry. */
  turnResult?: AcpTurnResult;
  createdAt?: number;
  id: string;
  kind: 'user' | 'assistant' | 'thought' | 'tool' | 'plan';
  images?: AcpImage[];
  capabilityNames?: string[];
  inlineCapabilities?: import('./capabilities').InlineCapability[];
  title?: string;
  status?: string;
  output?: string;
  edits?: AcpFileEdit[];
  text: string;
}
export interface AcpImage {
  id: string;
  name: string;
}
export interface AcpFileEdit {
  path: string;
  patch?: string;
  oldText?: string;
  newText?: string;
}
export type WorkspacePreview =
  | { kind: 'text'; content: string; size: number; revision: string }
  | { kind: 'image'; content: string; size: number }
  | { kind: 'binary' | 'large'; size: number };
export interface AcpOption {
  id: string;
  kind: 'model' | 'effort';
  value: string;
  choices: { value: string; name: string }[];
}
export type AcpConfigUpdate = Pick<AcpSnapshot, 'options' | 'permission'>;
export interface AcpSnapshot {
  questions?: AcpQuestionForm[];
  activeInputId?: string;
  permission?: {
    value: string;
    choices: { value: string; name: string; description?: string | null }[];
  };
  approvals?: {
    id: string;
    title: string;
    detail: string;
    options: { optionId: string; name: string }[];
  }[];
  options?: AcpOption[];
  usage?: { used: number; size: number };
  entries: AcpEntry[];
  queued: { id: string; text: string }[];
  sendingNowId?: string;
  queuePaused: boolean;
  working: boolean;
  lastTurnStatus?: AcpTurnResult['status'] | 'waiting';
  turnStartedAt?: number;
  turnDurationMs?: number;
  connected: boolean;
  error?: string;
}
export interface AcpQuestionForm {
  id: string;
  message: string;
  async: boolean;
  fields: {
    id: string;
    title: string;
    description?: string;
    options?: { value: string; label: string; description?: string }[];
    required: boolean;
    secret: boolean;
    noteFor?: string;
  }[];
}

export function waitingForAcpAnswer(view: AcpSnapshot | undefined) {
  return !!view?.questions?.some(form => !form.async);
}
export interface AcpEnvironment {
  cli: boolean;
  adapter: boolean;
  npm: boolean;
  cliVersion?: string;
  adapterVersion?: string;
  cliPath?: string;
  adapterPath?: string;
}
export interface TerminalProject {
  id: string;
  name: string;
  workspace: string;
  listOrder?: number;
}
export type WorktreePlan =
  | { available: false; reason: string }
  | { available: true; name: string; path: string; branch: string; error?: string };
export interface WorktreeDeletionPreview {
  token: string;
  name: string;
  path: string;
  branch: string;
  dirty: boolean;
  unmerged: boolean;
}
export const remotePermissions = ['read-only', 'workspace', 'full'] as const;
export type RemotePermission = typeof remotePermissions[number];
export const DEFAULT_REMOTE_PERMISSION: RemotePermission = 'full';
export const remotePermissionLabels: Record<RemotePermission, string> = {
  'read-only': '工作区只读', workspace: '工作区执行', full: '完全访问',
};

export interface TerminalRecord {
  target?: { kind: 'ssh'; serverId: string } | { kind: 'powershell' };
  acpPermission?: string;
  acpTitleSource?: 'default' | 'prompt' | 'agent';
  remotePermission?: RemotePermission;
  /** Full remote session creation URL. Credentials are stored separately by the main process. */
  remoteEndpoint?: string;
  remoteDefaultModel?: string;
  /** Resolve the current YiXin AI provider key when opening this session. */
  remoteUseYiKey?: boolean;
  remoteKeySlot?: 'alternate';
  remoteCredentialRevision?: number;
  projectId?: string;
  pinned?: boolean;
  mode?: WorkMode;
  id: string;
  name: string;
  engine: WorkEngine;
  listOrder?: number;
  workspace: string;
  acpModel?: string;
  acpModelExplicit?: boolean;
  acpReasoningEffort?: string;
  acpReasoningEffortExplicit?: boolean;
  extraArgs?: string;
  /** Legacy data retained only when its options cannot be migrated. Never executed. */
  startupCommand?: string;
  legacyCommandNeedsReview?: boolean;
  sessionId?: string;
  resumePicker?: boolean;
  yolo?: boolean;
  noDaemon?: boolean;
  startedAt?: number;
  archivedAt?: number;
  createdAt: number;
  updatedAt: number;
}
export type TerminalTurnStatus = 'idle' | 'working' | 'blocked' | 'waiting' | 'completed' | 'failed' | 'cancelled';
export interface TerminalProcess {
  acpConnected?: boolean;
  pendingMode?: WorkMode;
  id: string;
  status: 'starting' | 'running' | 'exited';
  turnStatus: TerminalTurnStatus;
  exitCode?: number;
  error?: string;
  command?: string;
}
export interface TerminalEvent {
  id: string;
  sequence: number;
  data: string;
}
export interface TerminalBuffer {
  data: string;
  sequence: number;
  truncated: boolean;
}
export const terminalConfigFiles = {
  codex: ['config.toml', 'auth.json'],
  claudeCode: ['settings.json', '.claude.json'],
  antigravity: ['settings.json', '.env'],
} as const satisfies Record<WorkEngine, readonly [string, string]>;
export type TerminalConfigName = (typeof terminalConfigFiles)[WorkEngine][number];
export interface TerminalConfigFile {
  name: TerminalConfigName;
  path: string;
  exists: boolean;
  size: number;
}
export interface TerminalConfigDocument extends TerminalConfigFile {
  content: string;
  revision: string;
}
export interface TerminalQuickConfig {
  baseUrl: string;
  apiKey: string;
  modelId: string;
  revision: string;
}
export interface ToolEnvironment {
  windows: boolean;
  powershell: string;
  posixShell?: string;
  codex: string;
  npm: string;
  adapter?: string;
  claude?: string;
  claudeAdapter?: string;
  agy?: string;
  node?: string;
  git: string;
}
export interface TreeEntry {
  name: string;
  path: string;
  directory: boolean;
  link: boolean;
}
export interface GitRepository {
  id: string;
  worktreeSessionId?: string;
  name: string;
  alias?: string;
  path: string;
  createdAt: number;
  project?: string;
}
export function repositoryLabel(repo: GitRepository) {
  return repo.alias || repo.name;
}
export interface GitFile {
  path: string;
  originalPath?: string;
  index: string;
  worktree: string;
  conflict: boolean;
}
export function gitNewFileStatus(file: GitFile) {
  if (file.conflict || file.originalPath || file.path.endsWith('/')) return;
  const status = file.index + file.worktree;
  if (status === '??' || status === 'A ' || status === 'AM') return status;
}
export interface GitBranch {
  name: string;
  current: boolean;
  remote: boolean;
  upstream: string;
}
export interface GitCommitFile {
  path: string;
  originalPath?: string;
  status: string;
}
export interface GitCommit {
  hash: string;
  short: string;
  author: string;
  date: string;
  subject: string;
}
export interface GitStatus {
  branch: string;
  upstream: string;
  ahead: number;
  behind: number;
  files: GitFile[];
  branches: GitBranch[];
  commits: GitCommit[];
  remotes: { name: string; url: string }[];
  stashes: { ref: string; message: string }[];
  merging: boolean;
  rebasing: boolean;
  user: { name: string; email: string };
}
export interface WorkspaceBranches {
  root: string;
  branch: string;
  branches: string[];
  conflicted: boolean;
}
