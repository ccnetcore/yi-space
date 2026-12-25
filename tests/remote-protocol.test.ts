import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { Service } from '../src/main/service';
import { RemoteHostServer, type DeviceRecord } from '../src/main/remote/host-server';
import { RemoteHostClient } from '../src/main/remote/host-client';
import { createServiceHostAdapter } from '../src/main/remote/service-host-adapter';
import { YSRP_CONTROL_SESSIONS_CAPABILITY, YSRP_PATH, YSRP_VERSION } from '../src/shared/remote-host';

describe('YSRP v1 host server', () => {
  let server: RemoteHostServer;
  let sockets: WebSocket[];
  let devices: DeviceRecord[];
  let service: Service;
  let port: number;

  beforeEach(async () => {
    sockets = [];
    devices = [];
    const store = Object.assign(new EventEmitter(), { state: { settings: { signedOut: false } } });
    const terminals = new EventEmitter();
    service = {
      store,
      terminals,
      connections: new EventEmitter(),
      logs: { write: vi.fn() },
      call: vi.fn(async (method: string) => ({ method, ready: true })),
    } as unknown as Service;
    server = new RemoteHostServer({
      application: createServiceHostAdapter(service),
      hostId: 'host-test',
      hostName: () => 'Test host',
      hostAvatar: () => 'host:server',
      appVersion: '0.6.13',
      devices: () => devices,
      saveDevices: (next) => {
        devices = next;
      },
    });
    await server.start(0);
    port = server.listeningPort!;
  });

  afterEach(async () => {
    sockets.forEach((socket) => socket.terminate());
    await server.stop();
  });

  it('pairs once, serves RPC, and broadcasts subscribed events', async () => {
    const { code } = server.generatePairingCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4}){4}$/);
    const socket = await connect();
    const welcomePromise = nextFrame(socket);
    socket.send(JSON.stringify(hello('device-one', { mode: 'pair', pairingCode: code })));
    const welcome = await welcomePromise;

    expect(welcome).toMatchObject({
      v: YSRP_VERSION,
      type: 'welcome',
      ok: true,
      host: { hostId: 'host-test' },
    });
    expect(welcome.capabilities).toContain(YSRP_CONTROL_SESSIONS_CAPABILITY);
    expect(welcome.deviceToken).toMatch(/^yst_[A-Za-z0-9_-]{43}$/);
    expect(devices).toHaveLength(1);
    expect(devices[0].tokenHash).not.toBe(welcome.deviceToken);
    const legacyConnection = server.controlConnections().find((connection) => connection.deviceId === 'device-one')!;
    expect(server.controlState(legacyConnection.connectionId)).toMatchObject({
      supportsControl: false,
      requests: [],
      sessions: [],
    });

    const rpcPromise = nextFrame(socket);
    socket.send(JSON.stringify({ v: YSRP_VERSION, type: 'req', id: 'req-1', method: 'snapshot' }));
    expect(await rpcPromise).toMatchObject({
      type: 'res',
      id: 'req-1',
      ok: true,
      result: { method: 'snapshot', ready: true },
    });
    expect(service.call).toHaveBeenCalledWith('snapshot', undefined);

    const eventPromise = nextFrame(socket);
    service.store.emit('changed');
    expect(await eventPromise).toMatchObject({ type: 'event', event: 'state.changed', data: null });
    const connectionEvent = nextFrame(socket);
    service.connections.emit('changed');
    expect(await connectionEvent).toMatchObject({ type: 'event', event: 'state.changed' });

    const replay = await connect();
    const replayPromise = nextFrame(replay);
    replay.send(JSON.stringify(hello('device-two', { mode: 'pair', pairingCode: code })));
    expect(await replayPromise).toMatchObject({
      type: 'welcome',
      ok: false,
      error: { code: 'PAIR_CODE_INVALID' },
    });
  });

  it('suspends paired devices on sign-out without deleting the pairing', async () => {
    const socket = await connect();
    const paired = nextFrame(socket);
    socket.send(
      JSON.stringify(
        hello('stable-device', { mode: 'pair', pairingCode: server.generatePairingCode().code }),
      ),
    );
    const { deviceToken } = await paired;
    const closed = new Promise((resolve) => socket.once('close', resolve));
    service.store.state.settings.signedOut = true;
    service.store.emit('changed');
    expect(await closed).toBe(4001);
    const reconnect = async () => {
      const next = await connect();
      const welcome = nextFrame(next);
      next.send(JSON.stringify(hello('stable-device', { mode: 'token', deviceToken })));
      return welcome;
    };
    expect(await reconnect()).toMatchObject({ ok: false, error: { code: 'HOST_SIGNED_OUT' } });
    service.store.state.settings.signedOut = false;
    expect(await reconnect()).toMatchObject({ ok: true });
  });

  it('binds tokens to device ids and blocks host-only operations', async () => {
    const { code } = server.generatePairingCode();
    const paired = await connect();
    const pairWelcomePromise = nextFrame(paired);
    paired.send(JSON.stringify(hello('stable-device', { mode: 'pair', pairingCode: code })));
    const pairWelcome = await pairWelcomePromise;

    const mismatch = await connect();
    const mismatchPromise = nextFrame(mismatch);
    mismatch.send(
      JSON.stringify(hello('different-device', { mode: 'token', deviceToken: pairWelcome.deviceToken })),
    );
    expect(await mismatchPromise).toMatchObject({
      type: 'welcome',
      ok: false,
      error: { code: 'TOKEN_INVALID' },
    });

    const deniedPromise = nextFrame(paired);
    paired.send(
      JSON.stringify({ v: YSRP_VERSION, type: 'req', id: 'req-clear', method: 'data.clear', params: {} }),
    );
    expect(await deniedPromise).toMatchObject({
      type: 'res',
      id: 'req-clear',
      ok: false,
      error: { code: 'PERMISSION_DENIED' },
    });

    const workspacePromise = nextFrame(paired);
    paired.send(
      JSON.stringify({
        v: YSRP_VERSION,
        type: 'req',
        id: 'req-workspace',
        method: 'conversation.workspace',
        params: 'conversation-1',
      }),
    );
    expect(await workspacePromise).toMatchObject({
      type: 'res',
      id: 'req-workspace',
      ok: false,
      error: { code: 'PERMISSION_DENIED' },
    });

    const tokenClient = await connect();
    const tokenWelcomePromise = nextFrame(tokenClient);
    tokenClient.send(
      JSON.stringify(hello('stable-device', { mode: 'token', deviceToken: pairWelcome.deviceToken })),
    );
    expect(await tokenWelcomePromise).toMatchObject({ type: 'welcome', ok: true });

    const revokeNotice = nextFrame(tokenClient);
    server.revoke('stable-device');
    expect(await revokeNotice).toMatchObject({ type: 'error', code: 'TOKEN_REVOKED' });
    expect(server.authorizedDevices()).toHaveLength(0);
  });

  it('rate limits repeated invalid pairing codes by client IP', async () => {
    server.generatePairingCode();
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const socket = await connect();
      const response = nextFrame(socket);
      socket.send(JSON.stringify(hello(`bad-device-${attempt}`, { mode: 'pair', pairingCode: 'AAAA-AAAA' })));
      const frame = await response;
      expect(frame.error.code).toBe(attempt === 5 ? 'PAIR_RATE_LIMITED' : 'PAIR_CODE_INVALID');
    }
  });

  it('accepts pairing codes with or without hyphen separators', async () => {
    const { code } = server.generatePairingCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4}){4}$/);
    const socket = await connect();
    const welcomePromise = nextFrame(socket);
    socket.send(
      JSON.stringify(hello('device-unformatted', { mode: 'pair', pairingCode: code.replace(/-/g, '').toLowerCase() })),
    );
    expect(await welcomePromise).toMatchObject({ type: 'welcome', ok: true });
  });

  it('connects the YiSpace client and resolves RPC calls', async () => {
    const pairing = server.generatePairingCode();
    const client = new RemoteHostClient(
      {
        id: 'desktop-client',
        name: 'Test client',
        url: `ws://127.0.0.1:${port}${YSRP_PATH}`,
        deviceToken: '',
      },
      {
        appVersion: 'test',
        deviceName: 'Test client',
        platform: 'yispace-desktop',
        onStatus: () => {},
        onEvent: () => {},
      },
    );

    const welcome = await client.connect(pairing.code);
    expect(welcome.host).toMatchObject({
      hostId: 'host-test',
      hostName: 'Test host',
      hostAvatar: 'host:server',
    });
    expect(client.record.deviceToken).toMatch(/^yst_[A-Za-z0-9_-]{43}$/);
    await expect(client.call('snapshot')).resolves.toEqual({ method: 'snapshot', ready: true });
    for (const method of ['capability.read', 'connection.qq.pair', 'connection.qq.unbind']) {
      await expect(client.call(method)).rejects.toThrow('主机本机');
    }
    client.stop();
  });

  it('negotiates duplex control, authorizes both directions, revokes sessions, and clears on disconnect', async () => {
    const pairing = server.generatePairingCode();
    const socket = await connect();
    const welcomePromise = nextFrame(socket);
    socket.send(JSON.stringify(hello(
      'duplex-device',
      { mode: 'pair', pairingCode: pairing.code },
      ['rpc.v1', YSRP_CONTROL_SESSIONS_CAPABILITY],
    )));
    const welcome = await welcomePromise;
    expect(welcome.capabilities).toContain(YSRP_CONTROL_SESSIONS_CAPABILITY);
    const connectionId = server.controlConnections().find((connection) => connection.deviceId === 'duplex-device')!.connectionId;

    const approvalEvent = new Promise((resolve) => server.once('control-request', resolve));
    socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'control.request',
      id: 'peer-control-request',
      target: 'peer',
      methods: ['snapshot'],
      ttlMs: 60_000,
    }));
    const incoming = await approvalEvent as { deviceId: string; request: { requester: string; controller: string; controlled: string } };
    expect(incoming).toMatchObject({
      deviceId: 'duplex-device',
      request: { requester: 'peer', controller: 'peer', controlled: 'local' },
    });
    const decisionPromise = nextFrame(socket);
    const peerControlsHost = server.acceptControlRequest(connectionId, 'peer-control-request');
    expect(await decisionPromise).toMatchObject({
      type: 'control.decision',
      accepted: true,
      sessionId: peerControlsHost.sessionId,
      methods: ['snapshot'],
    });
    const allowedPeerCall = nextFrame(socket);
    socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'req',
      id: 'allowed-peer-call',
      method: 'snapshot',
      sessionId: peerControlsHost.sessionId,
    }));
    expect(await allowedPeerCall).toMatchObject({
      type: 'res',
      id: 'allowed-peer-call',
      ok: true,
      result: { method: 'snapshot', ready: true },
    });

    const wrongSession = nextFrame(socket);
    socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'req',
      id: 'wrong-session',
      method: 'snapshot',
      sessionId: 'unknown-session',
    }));
    expect(await wrongSession).toMatchObject({ type: 'res', ok: false, error: { code: 'PERMISSION_DENIED' } });
    const wrongMethod = nextFrame(socket);
    socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'req',
      id: 'wrong-method',
      method: 'terminal.write',
      sessionId: peerControlsHost.sessionId,
    }));
    expect(await wrongMethod).toMatchObject({ type: 'res', ok: false, error: { code: 'PERMISSION_DENIED' } });
    await expect(server.callPeer(connectionId, peerControlsHost.sessionId, 'snapshot')).rejects.toThrow('无效');

    const localControlsPeer = server.requestControl(connectionId, 'peer', ['snapshot']);
    expect(await nextFrame(socket)).toMatchObject({
      type: 'control.request',
      id: localControlsPeer.requestId,
      target: 'peer',
    });
    const controlChanged = new Promise((resolve) => server.once('control-change', resolve));
    socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'control.decision',
      id: localControlsPeer.requestId,
      accepted: true,
      sessionId: 'remote-approved-session',
      methods: ['snapshot'],
      ttlMs: 30 * 60_000,
    }));
    await controlChanged;
    expect(server.controlState(connectionId)?.sessions).toContainEqual(
      expect.objectContaining({ sessionId: 'remote-approved-session', controller: 'local', controlled: 'peer' }),
    );

    const peerWrongRole = nextFrame(socket);
    socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'req',
      id: 'wrong-role',
      method: 'snapshot',
      sessionId: 'remote-approved-session',
    }));
    expect(await peerWrongRole).toMatchObject({ type: 'res', ok: false, error: { code: 'PERMISSION_DENIED' } });

    const callPromise = server.callPeer(connectionId, 'remote-approved-session', 'snapshot');
    const peerCall = await nextFrame(socket);
    expect(peerCall).toMatchObject({
      type: 'req',
      method: 'snapshot',
      sessionId: 'remote-approved-session',
    });
    socket.send(JSON.stringify({ v: YSRP_VERSION, type: 'res', id: peerCall.id, ok: true, result: 'peer-result' }));
    await expect(callPromise).resolves.toBe('peer-result');

    const revokeFrame = nextFrame(socket);
    expect(server.revokeControlSession(connectionId, 'remote-approved-session', 'test revoke')).toBe(true);
    expect(await revokeFrame).toMatchObject({
      type: 'control.revoke',
      sessionId: 'remote-approved-session',
    });
    await expect(server.callPeer(connectionId, 'remote-approved-session', 'snapshot')).rejects.toThrow('无效');

    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    const serverClosed = new Promise<void>((resolve) => server.once('status', () => resolve()));
    socket.close();
    await closed;
    await serverClosed;
    expect(server.controlState(connectionId)).toBeUndefined();
  });

  it('runs approved peer calls through the client endpoint in both directions', async () => {
    const client = new RemoteHostClient(
      {
        id: 'duplex-client',
        name: 'Duplex client',
        url: `ws://127.0.0.1:${port}${YSRP_PATH}`,
        deviceToken: '',
      },
      {
        appVersion: 'test',
        deviceName: 'Duplex client',
        platform: 'yispace-desktop',
        onStatus: () => {},
        onEvent: () => {},
        applicationCall: async (method) => ({ endpoint: 'client', method }),
        controlCapability: true,
      },
    );
    try {
      await client.connect(server.generatePairingCode().code);
      const connectionId = server.controlConnections().find((connection) => connection.deviceId === 'duplex-client')!.connectionId;

      const clientPrompt = new Promise((resolve) => client.once('control-request', resolve));
      const serverControlsClientRequest = server.requestControl(connectionId, 'peer', ['snapshot']);
      const clientRequest = await clientPrompt as { requestId: string; controller: string; controlled: string };
      expect(clientRequest).toMatchObject({
        requestId: serverControlsClientRequest.requestId,
        controller: 'peer',
        controlled: 'local',
      });
      const approved = new Promise((resolve) => server.once('control-change', resolve));
      const clientControl = client.acceptControlRequest(serverControlsClientRequest.requestId);
      await approved;
      expect(client.controlState().sessions).toContainEqual(
        expect.objectContaining({ sessionId: clientControl.sessionId, controller: 'peer', controlled: 'local' }),
      );
      const callClient = await server.callPeer(connectionId, clientControl.sessionId, 'snapshot');
      expect(callClient).toEqual({ endpoint: 'client', method: 'snapshot' });

      const hostPrompt = new Promise((resolve) => server.once('control-request', resolve));
      const clientControlsHostRequest = client.requestControl('peer', ['snapshot']);
      const hostRequest = await hostPrompt as { deviceId: string; request: { requestId: string; controller: string; controlled: string } };
      expect(hostRequest).toMatchObject({
        deviceId: 'duplex-client',
        request: { requestId: clientControlsHostRequest.requestId, controller: 'peer', controlled: 'local' },
      });
      const confirmed = new Promise((resolve) => client.once('control-change', resolve));
      const hostControl = server.acceptControlRequest(connectionId, clientControlsHostRequest.requestId);
      await confirmed;
      expect(client.controlState().sessions).toContainEqual(
        expect.objectContaining({ sessionId: hostControl.sessionId, controller: 'local', controlled: 'peer' }),
      );
      await expect(client.callPeer(hostControl.sessionId, 'snapshot')).resolves.toEqual({
        method: 'snapshot',
        ready: true,
      });

      const revokeNotice = new Promise((resolve) => client.once('control-change', resolve));
      expect(server.revokeControlSession(connectionId, hostControl.sessionId)).toBe(true);
      await revokeNotice;
      expect(client.controlState().sessions).not.toContainEqual(
        expect.objectContaining({ sessionId: hostControl.sessionId }),
      );
    } finally {
      const disconnected = new Promise<void>((resolve) => server.once('status', () => resolve()));
      client.stop(true);
      await disconnected;
    }
    expect(server.controlConnections()).toHaveLength(0);
  });

  it('cancels a pending handshake and can immediately connect again', async () => {
    const client = new RemoteHostClient(
      { id: 'cancelled', name: 'test', url: `ws://127.0.0.1:${port}${YSRP_PATH}`, deviceToken: '' },
      { appVersion: 'test', deviceName: 'test', platform: 'cli', onStatus: () => {}, onEvent: () => {} },
    );
    const first = client.connect(server.generatePairingCode().code);
    client.stop(true);
    const next = client.connect(server.generatePairingCode().code);
    try {
      await expect(first).rejects.toThrow('连接已关闭');
      await expect(next).resolves.toMatchObject({ host: { hostId: 'host-test' } });
      await expect(client.call('snapshot')).resolves.toMatchObject({ ready: true });
    } finally {
      client.stop();
    }
  });

  async function connect() {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${YSRP_PATH}`);
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    return socket;
  }

  function nextFrame(socket: WebSocket): Promise<any> {
    return new Promise((resolve, reject) => {
      socket.once('message', (raw) => {
        try {
          resolve(JSON.parse(raw.toString()));
        } catch (error) {
          reject(error);
        }
      });
      socket.once('error', reject);
    });
  }

  function hello(
    deviceId: string,
    auth: { mode: 'pair'; pairingCode: string } | { mode: 'token'; deviceToken: string },
    capabilities: string[] = ['rpc.v1'],
  ) {
    return {
      v: YSRP_VERSION,
      type: 'hello',
      auth,
      client: { deviceId, deviceName: 'Test client', platform: 'web', appVersion: 'test' },
      capabilities,
      subscriptions: ['state.changed'],
    };
  }
});
