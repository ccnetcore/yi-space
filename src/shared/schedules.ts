import type { RunStatus } from './types';

export interface ScheduleEntry {
  id: string;
  dueAt: number;
  at: number;
  conversationId?: string;
  messageId?: string;
  status: RunStatus;
  resultRead?: boolean;
  error?: string;
}

export interface ScheduledJob {
  id: string;
  name: string;
  prompt: string;
  agentId: string;
  /** Optional pinned project directory. Undefined follows the contact's configured directory. */
  workspace?: string;
  /** Missing on older records, which are interpreted from intervalMinutes. */
  repeatMode?: 'once' | 'interval' | 'daily';
  intervalMinutes: number;
  /** null means repeat without a fixed execution limit. */
  maxRuns: number | null;
  mode: 'separate' | 'shared';
  nextAt: number;
  paused: boolean;
  sharedConversationId?: string;
  history: ScheduleEntry[];
}
