import { randomUUID } from 'node:crypto';

export type ControlRole = 'local' | 'peer';
export type ControlTarget = 'peer' | 'self';

export const CONTROL_LIMITS = Object.freeze({
  idLength: 100,
  methodLength: 80,
  methods: 100,
  requestTtlMs: 5 * 60_000,
  sessionTtlMs: 8 * 60 * 60_000,
  active: 64,
  requestsPerConnection: 4096,
});

export interface ControlRequestInput {
  requestId: string;
  target: ControlTarget;
  methods: readonly string[];
  ttlMs?: number;
}

export interface PendingControlRequest {
  readonly requestId: string;
  readonly target: ControlTarget;
  readonly requester: ControlRole;
  readonly controller: ControlRole;
  readonly controlled: ControlRole;
  readonly methods: readonly string[];
  readonly expiresAt: number;
}

export interface ControlApproval {
  methods?: readonly string[];
  ttlMs?: number;
}

export interface ControlSession extends PendingControlRequest {
  readonly sessionId: string;
}

function hasOnlyKeys(value: unknown, keys: string[]) {
  return (
    typeof value === 'object' &&
    value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}

function validId(id: string) {
  return (
    typeof id === 'string' &&
    id.length <= CONTROL_LIMITS.idLength &&
    /^[A-Za-z0-9_-][A-Za-z0-9_.:-]*$/.test(id)
  );
}

function validMethod(method: string) {
  return (
    typeof method === 'string' &&
    method.length <= CONTROL_LIMITS.methodLength &&
    /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)*$/.test(method)
  );
}

function scope(methods: readonly string[]) {
  if (!Array.isArray(methods) || !methods.length || methods.length > CONTROL_LIMITS.methods) return;
  const unique = new Set<string>();
  for (const method of methods) {
    if (!validMethod(method) || unique.has(method)) return;
    unique.add(method);
  }
  return Object.freeze([...unique]);
}

function expiration(now: number, ttlMs: number, limit: number) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > limit) return;
  if (Number.isSafeInteger(now) && now >= 0 && Number.isSafeInteger(now + ttlMs)) return now + ttlMs;
}

function live<Entry extends { expiresAt: number }>(entries: Map<string, Entry>, id: string, now: number) {
  if (!validId(id) || !Number.isSafeInteger(now) || now < 0) return;
  const entry = entries.get(id);
  if (!entry) return;
  if (now < entry.expiresAt) return entry;
  entries.delete(id);
}

export class ControlSessions {
  private readonly seen = new Set<string>();
  private readonly pending = new Map<string, PendingControlRequest>();
  private readonly sessions = new Map<string, ControlSession>();

  constructor(private readonly now: () => number = Date.now) {}

  request(input: ControlRequestInput, requester: ControlRole = 'peer'): PendingControlRequest | undefined {
    if (!hasOnlyKeys(input, ['requestId', 'target', 'methods', 'ttlMs'])) return;
    const { requestId, target, ttlMs = 60_000 } = input;
    if (requester !== 'local' && requester !== 'peer') return;
    if (target !== 'peer' && target !== 'self') return;
    if (!validId(requestId) || this.seen.has(requestId)) return;
    if (this.seen.size >= CONTROL_LIMITS.requestsPerConnection) return;

    const now = this.now();
    const expiresAt = expiration(now, ttlMs, CONTROL_LIMITS.requestTtlMs);
    const methods = scope(input.methods);
    if (!expiresAt || !methods) return;
    for (const [id, request] of this.pending) if (request.expiresAt <= now) this.pending.delete(id);
    for (const [id, session] of this.sessions) if (session.expiresAt <= now) this.sessions.delete(id);
    if (this.pending.size + this.sessions.size >= CONTROL_LIMITS.active) return;

    const other = requester === 'peer' ? 'local' : 'peer';
    const controlled = target === 'self' ? requester : other;
    const controller = target === 'self' ? other : requester;
    const request = Object.freeze({
      requestId,
      target,
      requester,
      controller,
      controlled,
      methods,
      expiresAt,
    });
    this.seen.add(requestId);
    this.pending.set(requestId, request);
    return request;
  }

  accept(
    requestId: string,
    approver: ControlRole,
    approval: ControlApproval = {},
  ): ControlSession | undefined {
    const now = this.now();
    const request = live(this.pending, requestId, now);
    if (!request || request.controlled !== approver || !hasOnlyKeys(approval, ['methods', 'ttlMs'])) return;
    const { methods: allowed = request.methods, ttlMs = 30 * 60_000 } = approval;
    const methods = scope(allowed);
    const expiresAt = expiration(now, ttlMs, CONTROL_LIMITS.sessionTtlMs);
    if (!expiresAt || !methods || !methods.every((method) => request.methods.includes(method))) return;

    const session = Object.freeze({ ...request, sessionId: randomUUID(), methods, expiresAt });
    this.pending.delete(requestId);
    this.sessions.set(session.sessionId, session);
    return session;
  }

  reject(requestId: string, approver: ControlRole): boolean {
    const request = live(this.pending, requestId, this.now());
    if (!request || request.controlled !== approver) return false;
    return this.pending.delete(requestId);
  }

  cancel(requestId: string, requester: ControlRole): boolean {
    const request = live(this.pending, requestId, this.now());
    if (!request || request.requester !== requester) return false;
    return this.pending.delete(requestId);
  }

  confirm(
    requestId: string,
    sessionId: string,
    methodsInput: readonly string[],
    expiresAt: number,
  ): ControlSession | undefined {
    const now = this.now();
    const request = live(this.pending, requestId, now);
    if (
      !request ||
      request.controller !== 'local' ||
      !validId(sessionId) ||
      this.sessions.has(sessionId) ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now ||
      expiresAt - now > CONTROL_LIMITS.sessionTtlMs
    )
      return;
    const methods = scope(methodsInput);
    if (!methods || !methods.every((method) => request.methods.includes(method))) return;
    const session = Object.freeze({ ...request, sessionId, methods, expiresAt });
    this.pending.delete(requestId);
    this.sessions.set(sessionId, session);
    return session;
  }

  pendingRequests(): readonly PendingControlRequest[] {
    const now = this.now();
    return Object.freeze([...this.pending.keys()].flatMap((id) => {
      const request = live(this.pending, id, now);
      return request ? [request] : [];
    }));
  }

  activeSessions(): readonly ControlSession[] {
    const now = this.now();
    return Object.freeze([...this.sessions.keys()].flatMap((id) => {
      const session = live(this.sessions, id, now);
      return session ? [session] : [];
    }));
  }

  authorize(sessionId: string, caller: ControlRole, method: string): boolean {
    const session = live(this.sessions, sessionId, this.now());
    return (
      !!session && session.controller === caller && validMethod(method) && session.methods.includes(method)
    );
  }

  revoke(sessionId: string): boolean {
    return !!live(this.sessions, sessionId, this.now()) && this.sessions.delete(sessionId);
  }

  clear(): void {
    this.pending.clear();
    this.sessions.clear();
    this.seen.clear();
  }
}
