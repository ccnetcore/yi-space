import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { codexHomeFromEnvironment } from './terminal-config';
import type { TerminalTurnStatus } from '../shared/workbench';

export const sessionUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const rolloutThreadId = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\.jsonl(?:\.zst)?$/i;

function findRolloutThreadId(home: string, prefix: string) {
  const ids = new Set<string>();
  // Rollouts remain in CODEX_HOME even when config.toml or CODEX_SQLITE_HOME moves the index.
  // Match the logical thread ID, including compressed rollouts and files produced by a revert.
  for (const root of [join(home, 'sessions'), join(home, 'archived_sessions')]) {
    const pending = [{ path: root, depth: 0 }];
    while (pending.length && ids.size < 2) {
      const current = pending.pop()!;
      let entries;
      try {
        entries = readdirSync(current.path, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && current.depth < 5) {
          pending.push({ path: join(current.path, entry.name), depth: current.depth + 1 });
        } else if (entry.isFile()) {
          const id = rolloutThreadId.exec(entry.name)?.[1]?.toLowerCase();
          if (id?.startsWith(prefix)) ids.add(id);
        }
        if (ids.size === 2) break;
      }
    }
    if (ids.size === 2) return;
  }
  if (ids.size === 1) return ids.values().next().value;
}

export abstract class TerminalActivity {
  prefix?: string;
  turnStatus: TerminalTurnStatus = 'idle';
  finished = false;

  get working() {
    return this.turnStatus === 'working' || this.turnStatus === 'blocked';
  }

  constructor(readonly exitTitle: string) {}

  abstract observe(data: string): void;
  abstract savedId(knownId?: string): string | undefined;
}

/** Codex reports the active thread in its OSC window title, including after /new and /resume. */
export class TerminalSession extends TerminalActivity {
  exitId?: string;
  private tail = '';

  constructor(exitTitle: string, private codexHome = codexHomeFromEnvironment(process.env)) {
    super(exitTitle);
  }

  observe(data: string) {
    if (this.finished) return;
    const previous = this.tail.length;
    const text = this.tail + data;
    this.tail = text.slice(-2048);
    for (const match of text.matchAll(/\x1b\](0|2|7501);([^\x07\x1b]{0,256})(?:\x07|\x1b\\)/g)) {
      if (match.index + match[0].length <= previous) continue;
      const value = match[2];
      if (match[1] === '7501') {
        const state = /^state=(working|blocked|done|idle):app=codex(?:$|:)/.exec(value)?.[1];
        if (state === 'working' || state === 'blocked') this.turnStatus = state;
        else if (state === 'done' || (state === 'idle' && this.working)) this.turnStatus = 'completed';
      } else if (value === this.exitTitle) {
        this.finished = true;
        if (this.working) this.turnStatus = 'cancelled';
        // Older CLIs only report the ID on exit. Only read the native footer at shell handover.
        const footer = text.slice(Math.max(0, match.index - 1600), match.index)
          .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, '');
        const id = /To continue this session, run:\s*codex\s+resume\s+([0-9a-f-]{36})\s*(?:Or run codex resume[^\n]*)?\s*$/i.exec(footer)?.[1];
        if (id && sessionUuid.test(id) && (!this.prefix || id.toLowerCase().startsWith(this.prefix)))
          this.exitId = id.toLowerCase();
        break;
      } else {
        // Some CLI versions shorten the title to 29 UUID characters plus "...".
        const title = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-(?:[0-9a-f]{5}\.{3}|[0-9a-f]{12}))$/i.exec(value);
        if (title) this.prefix = title[1].replace(/\.{3}$/, '').toLowerCase();
      }
    }
  }

  savedId(knownId?: string) {
    if (this.exitId) return this.exitId;
    if (!this.prefix) return;
    if (knownId?.toLowerCase().startsWith(this.prefix)) return knownId.toLowerCase();
    return findRolloutThreadId(this.codexHome, this.prefix);
  }
}
