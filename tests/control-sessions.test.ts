import { describe, expect, it } from 'vitest';
import {
  CONTROL_LIMITS,
  ControlSessions,
  type ControlApproval,
  type ControlRequestInput,
  type ControlRole,
} from '../src/main/remote/control-sessions';

const input = {
  requestId: 'req-1',
  target: 'peer',
  methods: ['snapshot', 'fs.listDirs'],
} as const;

describe('YSRP control sessions', () => {
  it.each([
    ['peer', 'peer', 'peer', 'local'],
    ['peer', 'self', 'local', 'peer'],
    ['local', 'peer', 'local', 'peer'],
    ['local', 'self', 'peer', 'local'],
  ] as const)(
    'resolves a %s request targeting %s relative to its sender',
    (requester, target, controller, controlled) => {
      const controls = new ControlSessions();
      const pending = controls.request({ ...input, target }, requester)!;
      expect(pending).toMatchObject({ requester, target, controller, controlled });
      expect(controls.authorize(pending.requestId, controller, 'snapshot')).toBe(false);
      expect(controls.reject(pending.requestId, controller)).toBe(false);
      expect(controls.accept(pending.requestId, controller)).toBeUndefined();

      const session = controls.accept(pending.requestId, controlled)!;
      expect(session).toMatchObject({ ...pending, expiresAt: expect.any(Number) });
      expect(session.sessionId).not.toBe(pending.requestId);
      expect(controls.authorize(session.sessionId, controller, 'snapshot')).toBe(true);
      expect(controls.authorize(session.sessionId, controlled, 'snapshot')).toBe(false);
    },
  );

  it('never replaces or reopens a pending, accepted or rejected request', () => {
    const controls = new ControlSessions();
    expect(controls.accept('unknown', 'local')).toBeUndefined();
    expect(controls.reject('unknown', 'local')).toBe(false);
    controls.request(input);
    expect(controls.request({ ...input, methods: ['message.send'] })).toBeUndefined();
    const session = controls.accept(input.requestId, 'local')!;
    expect(session.methods).toEqual(input.methods);
    expect(controls.accept(input.requestId, 'local')).toBeUndefined();
    expect(controls.reject(input.requestId, 'local')).toBe(false);
    expect(controls.request(input)).toBeUndefined();
    expect(controls.authorize(session.sessionId, 'peer', 'snapshot')).toBe(true);

    const denied = { ...input, requestId: 'denied' };
    controls.request(denied);
    expect(controls.reject(denied.requestId, 'local')).toBe(true);
    expect(controls.reject(denied.requestId, 'local')).toBe(false);
    expect(controls.accept(denied.requestId, 'local')).toBeUndefined();
    expect(controls.request(denied)).toBeUndefined();
  });

  it('takes immutable snapshots and grants only an exact, nonempty subset', () => {
    const controls = new ControlSessions();
    const requested: string[] = [...input.methods];
    const pending = controls.request({ ...input, methods: requested })!;
    requested.push('message.send');
    expect(Object.isFrozen(pending)).toBe(true);
    expect(Object.isFrozen(pending.methods)).toBe(true);
    for (const methods of [[], ['*'], ['fs.*'], ['snapshot', 'message.send'], ['snapshot', 'snapshot']]) {
      expect(controls.accept(input.requestId, 'local', { methods })).toBeUndefined();
    }
    const allowed = ['fs.listDirs'];
    const session = controls.accept(input.requestId, 'local', { methods: allowed })!;
    allowed.push('snapshot');
    expect(Object.isFrozen(session)).toBe(true);
    expect(Object.isFrozen(session.methods)).toBe(true);
    expect(controls.authorize(session.sessionId, 'peer', 'fs.listDirs')).toBe(true);
    for (const method of ['snapshot', 'fs', 'fs.listDirs.more', 'FS.listDirs', 'fs.*', 'fs.listDirs ']) {
      expect(controls.authorize(session.sessionId, 'peer', method)).toBe(false);
    }
  });

  it('expires pending decisions at the deadline and starts the session TTL at approval', () => {
    let now = 1000;
    const controls = new ControlSessions(() => now);
    expect(controls.request({ ...input, ttlMs: 10 })?.expiresAt).toBe(1010);
    controls.request({ ...input, requestId: 'second', ttlMs: 10 });
    controls.request({ ...input, requestId: 'third', ttlMs: 10 });
    now = 1009;
    const session = controls.accept('second', 'local', { ttlMs: 20 })!;
    expect(session.expiresAt).toBe(1029);
    now = 1010;
    expect(controls.accept(input.requestId, 'local')).toBeUndefined();
    expect(controls.reject('third', 'local')).toBe(false);
    expect(controls.request(input)).toBeUndefined();
    now = 1028;
    expect(controls.authorize(session.sessionId, 'peer', 'snapshot')).toBe(true);
    now = 1029;
    expect(controls.authorize(session.sessionId, 'peer', 'snapshot')).toBe(false);
    expect(controls.revoke(session.sessionId)).toBe(false);
  });

  it('isolates connections, revokes one direction and clears both sessions and requests on disconnect', () => {
    const controls = new ControlSessions();
    controls.request(input);
    controls.request({ ...input, requestId: 'reverse', target: 'self' });
    controls.request({ ...input, requestId: 'pending' });
    const inbound = controls.accept(input.requestId, 'local')!;
    const reverse = controls.accept('reverse', 'peer')!;
    expect(new ControlSessions().authorize(inbound.sessionId, 'peer', 'snapshot')).toBe(false);
    expect(controls.revoke(inbound.sessionId)).toBe(true);
    expect(controls.revoke(inbound.sessionId)).toBe(false);
    expect(controls.authorize(inbound.sessionId, 'peer', 'snapshot')).toBe(false);
    expect(controls.request(input)).toBeUndefined();
    expect(controls.authorize(reverse.sessionId, 'local', 'snapshot')).toBe(true);
    controls.clear();
    expect(controls.authorize(reverse.sessionId, 'local', 'snapshot')).toBe(false);
    expect(controls.accept('pending', 'local')).toBeUndefined();
    expect(controls.reject('pending', 'local')).toBe(false);
    expect(controls.request(input)).toBeDefined();
  });
});

describe('control input and connection limits', () => {
  it('rejects malformed requests, decisions and RPC arguments without granting or consuming access', () => {
    const controls = new ControlSessions();
    const invalidRole = 'server' as ControlRole;
    expect(controls.request(input, invalidRole)).toBeUndefined();
    for (const invalid of [
      null,
      [],
      42,
      {},
      { ...input, target: 'local' },
      { ...input, controller: 'peer' },
    ]) {
      expect(controls.request(invalid as ControlRequestInput)).toBeUndefined();
    }
    for (const requestId of [undefined, 123, '', ' ', 'id\n', '*', 'a'.repeat(CONTROL_LIMITS.idLength + 1)]) {
      expect(controls.request({ ...input, requestId } as ControlRequestInput)).toBeUndefined();
      expect(controls.accept(requestId as string, 'local')).toBeUndefined();
      expect(controls.reject(requestId as string, 'local')).toBe(false);
      expect(controls.authorize(requestId as string, 'peer', 'snapshot')).toBe(false);
      expect(controls.revoke(requestId as string)).toBe(false);
    }
    controls.request(input);
    for (const approval of [null, [], false, { method: 'snapshot' }, { methods: null }]) {
      expect(controls.accept(input.requestId, 'local', approval as ControlApproval)).toBeUndefined();
    }
    expect(controls.accept(input.requestId, invalidRole)).toBeUndefined();
    expect(controls.reject(input.requestId, invalidRole)).toBe(false);
    const session = controls.accept(input.requestId, 'local')!;
    expect(controls.authorize(session.sessionId, invalidRole, 'snapshot')).toBe(false);
    expect(controls.authorize(session.sessionId, 'peer', null as unknown as string)).toBe(false);
  });

  it('enforces scope size, syntax, uniqueness and length before registering a request', () => {
    const controls = new ControlSessions();
    const methods = Array.from({ length: CONTROL_LIMITS.methods }, (_, index) => `rpc.method${index}`);
    methods[0] = 'a'.repeat(CONTROL_LIMITS.methodLength);
    for (const invalid of [
      null,
      'snapshot',
      [],
      Array(1),
      [true],
      [''],
      [' '],
      ['*'],
      ['fs.*'],
      ['fs..read'],
      ['snapshot\n'],
      ['snapshot', 'snapshot'],
      [methods[0] + 'b'],
      [...methods, 'extra'],
    ]) {
      expect(controls.request({ ...input, methods: invalid as string[] })).toBeUndefined();
    }
    const requestId = 'a'.repeat(CONTROL_LIMITS.idLength);
    expect(controls.request({ ...input, requestId, methods })?.methods).toEqual(methods);
    expect(controls.accept(requestId, 'local')?.methods).toEqual(methods);
  });

  it('requires bounded positive integer TTLs for both transitions', () => {
    const controls = new ControlSessions(() => 0);
    const invalid = [null, false, '100', -1, 0, 1.5, NaN, Infinity];
    for (const ttlMs of [...invalid, CONTROL_LIMITS.requestTtlMs + 1]) {
      expect(controls.request({ ...input, ttlMs: ttlMs as number })).toBeUndefined();
    }
    const pending = controls.request({ ...input, ttlMs: CONTROL_LIMITS.requestTtlMs })!;
    expect(pending.expiresAt).toBe(CONTROL_LIMITS.requestTtlMs);
    for (const ttlMs of [...invalid, CONTROL_LIMITS.sessionTtlMs + 1]) {
      expect(controls.accept(input.requestId, 'local', { ttlMs: ttlMs as number })).toBeUndefined();
    }
    const session = controls.accept(input.requestId, 'local', { ttlMs: CONTROL_LIMITS.sessionTtlMs })!;
    expect(session.expiresAt).toBe(CONTROL_LIMITS.sessionTtlMs);
  });

  it('reclaims expired capacity without allowing request ID reuse or evicting live grants', () => {
    let now = 0;
    const controls = new ControlSessions(() => now);
    for (let index = 0; index < CONTROL_LIMITS.active; index++) {
      controls.request({ ...input, requestId: `pending-${index}`, ttlMs: 1 });
    }
    const session = controls.accept('pending-0', 'local')!;
    expect(controls.request(input)).toBeUndefined();
    now++;
    expect(controls.request(input)).toBeDefined();
    expect(controls.request({ ...input, requestId: 'pending-1' })).toBeUndefined();
    expect(controls.authorize(session.sessionId, 'peer', 'snapshot')).toBe(true);
  });

  it('bounds replay history without forgetting earlier decisions until disconnect', () => {
    const controls = new ControlSessions();
    for (let index = 0; index < CONTROL_LIMITS.requestsPerConnection; index++) {
      const requestId = `req-${index}`;
      controls.request({ ...input, requestId });
      controls.reject(requestId, 'local');
    }
    expect(controls.request(input)).toBeUndefined();
    expect(controls.request({ ...input, requestId: 'new' })).toBeUndefined();
    controls.clear();
    expect(controls.request({ ...input, requestId: 'new' })).toBeDefined();
  });

  it('confirms a remotely approved session only when the local peer is its controller', () => {
    const controls = new ControlSessions(() => 100);
    controls.request({ ...input, target: 'peer' }, 'local');
    expect(controls.confirm('req-1', 'remote-session', ['snapshot', 'terminal.read'], 10_000)).toBeUndefined();
    expect(controls.confirm('req-1', 'remote-session', ['snapshot'], 10_000)).toMatchObject({
      requester: 'local',
      controller: 'local',
      controlled: 'peer',
      methods: ['snapshot'],
      expiresAt: 10_000,
    });
    expect(controls.authorize('remote-session', 'local', 'snapshot')).toBe(true);
    expect(controls.authorize('remote-session', 'peer', 'snapshot')).toBe(false);
    expect(controls.authorize('remote-session', 'local', 'fs.listDirs')).toBe(false);
    expect(controls.cancel('req-1', 'local')).toBe(false);
    expect(controls.pendingRequests()).toHaveLength(0);
    expect(controls.activeSessions()).toHaveLength(1);
    expect(controls.revoke('remote-session')).toBe(true);
    expect(controls.authorize('remote-session', 'local', 'snapshot')).toBe(false);

    controls.request({ ...input, requestId: 'remote-controls-local', target: 'self' }, 'peer');
    expect(controls.confirm('remote-controls-local', 'remote-controls-session', ['snapshot'], 10_000))
      .toMatchObject({ controller: 'local', controlled: 'peer' });
    controls.request({ ...input, requestId: 'local-controls-self', target: 'self' }, 'local');
    expect(controls.confirm('local-controls-self', 'local-session', ['snapshot'], 10_000)).toBeUndefined();
    expect(controls.accept('local-controls-self', 'local')).toBeDefined();
  });

  it('rejects forged, expired, duplicate, overlong and nonrequester confirmations', () => {
    const controls = new ControlSessions(() => 100);
    controls.request(input, 'local');
    expect(controls.confirm('req-1', '*', ['snapshot'], 10_000)).toBeUndefined();
    expect(controls.confirm('req-1', 'session', ['snapshot'], 100)).toBeUndefined();
    expect(controls.confirm('req-1', 'session', ['snapshot'], 100 + CONTROL_LIMITS.sessionTtlMs + 1)).toBeUndefined();
    expect(controls.confirm('req-1', 'session', ['not-requested'], 10_000)).toBeUndefined();
    expect(controls.confirm('req-1', 'session', ['snapshot'], 10_000)).toBeDefined();
    expect(controls.confirm('req-1', 'session', ['snapshot'], 10_000)).toBeUndefined();

    controls.request({ ...input, requestId: 'peer-request' }, 'peer');
    expect(controls.confirm('peer-request', 'another-session', ['snapshot'], 10_000)).toBeUndefined();
    expect(controls.cancel('peer-request', 'local')).toBe(false);
    expect(controls.cancel('peer-request', 'peer')).toBe(true);
  });
});
