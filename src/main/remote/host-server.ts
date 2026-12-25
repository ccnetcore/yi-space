import { createServer, type Server } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { z } from 'zod';
import {
  PAIRING_CODE_LENGTH,
  YSRP_PATH,
  YSRP_VERSION,
  YSRP_CONTROL_SESSIONS_CAPABILITY,
  formatPairingCode,
  normalizePairingCode,
  type AuthorizedDevice,
  type YsrpControlDecisionFrame,
  type YsrpControlRequestFrame,
  type YsrpControlRevokeFrame,
  type RemotePlatform,
} from '../../shared/remote-host';
import { ysrpClientFrameSchema } from '../../shared/ysrp-schema';
import { ControlSessions, type ControlApproval, type ControlTarget } from './control-sessions';
import { remoteCallDenial } from './remote-call-policy';

export interface RemoteHostEventHandlers {
  stateChanged: () => void;
  workUpdated: (id: string) => void;
  terminalData: (event: unknown) => void;
}

export interface RemoteHostApplication {
  isSignedOut(): boolean;
  call(method: string, params?: unknown): Promise<unknown>;
  subscribe(handlers: RemoteHostEventHandlers): void;
  logAuthenticationFailure(details: { error: string }): void;
}

export interface DeviceRecord extends AuthorizedDevice {
  tokenHash: string;
}

export interface HostServerOptions {
  application: RemoteHostApplication;
  controlSessions?: boolean;
  hostId: string;
  hostName: () => string;
  hostAvatar?: () => string | undefined;
  appVersion: string;
  devices: () => DeviceRecord[];
  saveDevices: (devices: DeviceRecord[]) => void;
}

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const subscriptions = new Set(['state.changed', 'work.updated', 'terminal.event']);
type Pairing = { code: string; expiresAt: number };

interface PendingPeerCall {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

interface ConnectionControlState {
  connectionId: string;
  deviceId: string;
  controls: ControlSessions;
  supportsControl: boolean;
  pendingCalls: Map<string, PendingPeerCall>;
}

export class RemoteHostServer extends EventEmitter {
  private http?: Server;
  private wss?: WebSocketServer;
  private pair?: Pairing;
  private readonly failedPairs = new Map<string, { count: number; blockedUntil: number }>();
  private readonly devicesBySocket = new Map<WebSocket, string>();
  private readonly controlsBySocket = new Map<WebSocket, ConnectionControlState>();
  private sequence = 0;
  status: 'stopped' | 'starting' | 'online' | 'error' = 'stopped';
  error?: string;

  constructor(private readonly options: HostServerOptions) {
    super();
    options.application.subscribe({
      stateChanged: this.broadcastState,
      workUpdated: this.broadcastWork,
      terminalData: this.broadcastTerminal,
    });
  }

  get listeningPort() {
    const address = this.http?.address();
    return address && typeof address === 'object' ? address.port : undefined;
  }

  generatePairingCode() {
    const raw = Array.from(randomBytes(PAIRING_CODE_LENGTH), (byte) => alphabet[byte % alphabet.length]).join('');
    const code = formatPairingCode(raw);
    this.pair = { code, expiresAt: Date.now() + 5 * 60_000 };
    return { code, expiresAt: this.pair.expiresAt };
  }

  get pairingExpiresAt() {
    return this.pair && this.pair.expiresAt > Date.now() ? this.pair.expiresAt : undefined;
  }

  cancelPairing() {
    this.pair = undefined;
  }

  async start(port: number, host: '0.0.0.0' | '127.0.0.1' = '0.0.0.0', allowedIps?: readonly string[]) {
    await this.stop();
    this.status = 'starting';
    this.error = undefined;
    this.emit('status');
    const http = createServer((_request, response) => {
      response.writeHead(404);
      response.end();
    });
    if (allowedIps) http.on('connection', socket => {
      if (!socket.remoteAddress || !allowedIps.includes(socket.remoteAddress)) socket.destroy();
    });
    const wss = new WebSocketServer({ server: http, path: YSRP_PATH, maxPayload: 48 * 1024 * 1024 });
    this.http = http;
    this.wss = wss;
    wss.on('connection', (socket, request) =>
      this.handleConnection(socket, request.socket.remoteAddress ?? 'unknown'),
    );
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject);
      http.listen(port, host, () => {
        http.removeListener('error', reject);
        resolve();
      });
    })
      .then(() => {
        this.status = 'online';
        this.emit('status');
      })
      .catch((error: unknown) => {
        this.status = 'error';
        this.error = error instanceof Error ? error.message : String(error);
        this.http = undefined;
        this.wss = undefined;
        wss.close();
        http.close(() => {});
        this.emit('status');
        throw error;
      });
  }

  async stop() {
    const sockets = this.wss?.clients;
    this.pair = undefined;
    if (!this.http) {
      this.status = 'stopped';
      this.emit('status');
      return;
    }
    const openSockets = [...(sockets ?? [])];
    for (const socket of openSockets) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({
            v: YSRP_VERSION,
            type: 'event',
            seq: ++this.sequence,
            event: 'host.closing',
            data: null,
          }),
        );
      }
      if (socket.readyState < WebSocket.CLOSING) socket.close(1001, 'Host stopped');
    }
    const http = this.http;
    const wss = this.wss;
    this.http = undefined;
    this.wss = undefined;
    const terminateTimer = setTimeout(() => openSockets.forEach((socket) => socket.terminate()), 750);
    terminateTimer.unref();
    await new Promise<void>((resolve) => {
      if (!wss) {
        http.close(() => resolve());
        return;
      }
      wss.close(() => http.close(() => resolve()));
    });
    clearTimeout(terminateTimer);
    this.status = 'stopped';
    this.emit('status');
  }

  revoke(deviceId: string) {
    const next = this.options.devices().filter((device) => device.id !== deviceId);
    this.options.saveDevices(next);
    for (const [socket, id] of this.devicesBySocket) {
      if (id !== deviceId) continue;
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({
            v: YSRP_VERSION,
            type: 'error',
            code: 'TOKEN_REVOKED',
            message: '此设备的授权已被移除',
          }),
        );
        socket.close(4003, 'Token revoked');
      }
    }
    this.emit('status');
  }

  requestControl(connectionId: string, target: ControlTarget, methods: readonly string[], ttlMs?: number) {
    const socket = this.socketForConnection(connectionId);
    const state = socket && this.controlsBySocket.get(socket);
    if (!socket || !state?.supportsControl) throw new Error('对端不支持双向控制会话');
    const requestId = `control_${randomBytes(18).toString('base64url')}`;
    const request = state.controls.request(
      { requestId, target, methods, ...(ttlMs === undefined ? {} : { ttlMs }) },
      'local',
    );
    if (!request) throw new Error('控制请求无效或已达到连接限制');
    socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'control.request',
      id: request.requestId,
      target: request.target,
      methods: [...request.methods],
      ttlMs: request.expiresAt - Date.now(),
    } satisfies YsrpControlRequestFrame));
    return request;
  }

  acceptControlRequest(connectionId: string, requestId: string, approval: ControlApproval = {}) {
    const socket = this.socketForConnection(connectionId);
    const state = socket && this.controlsBySocket.get(socket);
    if (!socket || !state?.supportsControl || socket.readyState !== WebSocket.OPEN)
      throw new Error('控制连接已断开');
    const session = state.controls.accept(requestId, 'local', approval);
    if (!session) throw new Error('控制请求已过期或授权范围无效');
    socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'control.decision',
      id: requestId,
      accepted: true,
      sessionId: session.sessionId,
      methods: [...session.methods],
      ttlMs: session.expiresAt - Date.now(),
    } satisfies YsrpControlDecisionFrame));
    return session;
  }

  rejectControlRequest(connectionId: string, requestId: string, message = '控制请求已拒绝') {
    const socket = this.socketForConnection(connectionId);
    const state = socket && this.controlsBySocket.get(socket);
    if (!socket || !state?.supportsControl || !state.controls.reject(requestId, 'local')) return false;
    socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'control.decision',
      id: requestId,
      accepted: false,
      error: { code: 'CONTROL_DENIED', message },
    } satisfies YsrpControlDecisionFrame));
    return true;
  }

  revokeControlSession(connectionId: string, sessionId: string, reason?: string) {
    const socket = this.socketForConnection(connectionId);
    const state = socket && this.controlsBySocket.get(socket);
    if (!socket || !state?.controls.revoke(sessionId)) return false;
    if (state.supportsControl && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({
        v: YSRP_VERSION,
        type: 'control.revoke',
        sessionId,
        ...(reason ? { reason } : {}),
      } satisfies YsrpControlRevokeFrame));
    }
    this.emit('control-change', connectionId);
    return true;
  }

  callPeer<T = unknown>(connectionId: string, sessionId: string, method: string, params?: unknown) {
    const socket = this.socketForConnection(connectionId);
    const state = socket && this.controlsBySocket.get(socket);
    if (!socket || socket.readyState !== WebSocket.OPEN || !state?.supportsControl)
      return Promise.reject(new Error('对端不支持双向控制会话'));
    const denial = remoteCallDenial(method, params);
    if (denial) return Promise.reject(new Error(denial.message));
    if (!state.controls.authorize(sessionId, 'local', method))
      return Promise.reject(new Error('控制会话无效、已撤销或不允许此操作'));
    const id = `rpc_${randomBytes(18).toString('base64url')}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        state.pendingCalls.delete(id);
        reject(new Error(`远程操作超时：${method}`));
      }, 5 * 60_000);
      state.pendingCalls.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      socket.send(JSON.stringify({ v: YSRP_VERSION, type: 'req', id, method, params, sessionId }));
    });
  }

  private socketForConnection(connectionId: string) {
    return [...this.controlsBySocket].find(([, state]) => state.connectionId === connectionId)?.[0];
  }

  controlConnections() {
    return Object.freeze([...this.controlsBySocket.values()].map((state) => Object.freeze({
      connectionId: state.connectionId,
      deviceId: state.deviceId,
      supportsControl: state.supportsControl,
    })));
  }

  controlState(connectionId: string) {
    const socket = this.socketForConnection(connectionId);
    const state = socket && this.controlsBySocket.get(socket);
    if (!state) return undefined;
    return Object.freeze({
      supportsControl: state.supportsControl,
      requests: state.controls.pendingRequests(),
      sessions: state.controls.activeSessions(),
    });
  }

  authorizedDevices(): AuthorizedDevice[] {
    const online = new Set([...this.devicesBySocket.values()]);
    return this.options
      .devices()
      .map(({ tokenHash: _tokenHash, ...device }) => ({ ...device, online: online.has(device.id) }));
  }

  private handleConnection(socket: WebSocket, ip: string) {
    let deviceId: string | undefined;
    let authenticated = false;
    let subscribed = new Set<string>();
    const authTimer = setTimeout(() => socket.close(4001, 'Authentication timeout'), 10_000);
    socket.on('message', async (raw: RawData) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        socket.close(4002, 'Invalid JSON');
        return;
      }
      const result = ysrpClientFrameSchema.safeParse(parsed);
      if (!result.success) {
        socket.close(4002, 'Invalid frame');
        return;
      }
      const frame = result.data;
      if (!authenticated) {
        if (frame.type !== 'hello') {
          socket.close(4001, 'hello required');
          return;
        }
        let welcome: ReturnType<RemoteHostServer['authenticate']>;
        try {
          welcome = this.authenticate(frame, ip);
        } catch (error) {
          this.options.application.logAuthenticationFailure({
            error: error instanceof Error ? error.message : String(error),
          });
          socket.send(
            JSON.stringify({
              v: YSRP_VERSION,
              type: 'welcome',
              ok: false,
              error: { code: 'HOST_ERROR', message: '主机暂时无法完成设备授权' },
            }),
          );
          socket.close(4001, 'HOST_ERROR');
          return;
        }
        socket.send(JSON.stringify(welcome));
        if (!welcome.ok) {
          socket.close(4001, welcome.error?.code ?? 'AUTH_FAILED');
          return;
        }
        authenticated = true;
        clearTimeout(authTimer);
        deviceId = frame.client.deviceId;
        this.devicesBySocket.set(socket, deviceId);
        this.controlsBySocket.set(socket, {
          connectionId: randomBytes(18).toString('base64url'),
          deviceId,
          controls: new ControlSessions(),
          supportsControl:
            this.options.controlSessions !== false &&
            frame.capabilities.includes(YSRP_CONTROL_SESSIONS_CAPABILITY),
          pendingCalls: new Map(),
        });
        subscribed = new Set(frame.subscriptions.filter((event) => subscriptions.has(event)));
        (socket as WebSocket & { subscriptions?: Set<string> }).subscriptions = subscribed;
        this.emit('status');
        return;
      }
      if (frame.type === 'ping') {
        socket.send(JSON.stringify({ v: YSRP_VERSION, type: 'pong', ts: frame.ts }));
        return;
      }
      const controlState = this.controlsBySocket.get(socket);
      if (!controlState || !deviceId) return;
      if (frame.type === 'control.request') {
        if (!controlState.supportsControl) {
          socket.close(4002, 'Control capability not negotiated');
          return;
        }
        const request = controlState.controls.request({
          requestId: frame.id,
          target: frame.target,
          methods: frame.methods,
          ttlMs: frame.ttlMs,
        });
        if (!request) {
          socket.send(JSON.stringify({
            v: YSRP_VERSION,
            type: 'control.decision',
            id: frame.id,
            accepted: false,
            error: { code: 'CONTROL_INVALID', message: '控制请求无效或已过期' },
          } satisfies YsrpControlDecisionFrame));
          return;
        }
        this.emit('control-request', {
          connectionId: controlState.connectionId,
          deviceId,
          request,
        });
        this.emit('control-change', controlState.connectionId);
        return;
      }
      if (frame.type === 'control.decision') {
        if (!controlState.supportsControl) {
          socket.close(4002, 'Control capability not negotiated');
          return;
        }
        if (frame.accepted) {
          const session = controlState.controls.confirm(
            frame.id,
            frame.sessionId,
            frame.methods,
            Date.now() + frame.ttlMs,
          );
          if (!session) {
            socket.send(JSON.stringify({
              v: YSRP_VERSION,
              type: 'control.revoke',
              sessionId: frame.sessionId,
              reason: 'Invalid control decision',
            } satisfies YsrpControlRevokeFrame));
            return;
          }
        } else {
          controlState.controls.reject(frame.id, 'peer');
        }
        this.emit('control-change', controlState.connectionId);
        return;
      }
      if (frame.type === 'control.revoke') {
        if (!controlState.supportsControl) {
          socket.close(4002, 'Control capability not negotiated');
          return;
        }
        if (controlState.controls.revoke(frame.sessionId))
          this.emit('control-change', controlState.connectionId);
        return;
      }
      if (frame.type === 'res') {
        const pending = controlState.pendingCalls.get(frame.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        controlState.pendingCalls.delete(frame.id);
        if (frame.ok) pending.resolve(frame.result);
        else pending.reject(new Error(frame.error.message));
        return;
      }
      if (frame.type !== 'req') return;
      if (frame.method === 'session.subscribe') {
        const parsedSubscriptions = z
          .object({ subscriptions: z.array(z.string().max(80)).max(20) })
          .strict()
          .safeParse(frame.params);
        if (!parsedSubscriptions.success) {
          socket.send(
            JSON.stringify({
              v: YSRP_VERSION,
              type: 'res',
              id: frame.id,
              ok: false,
              error: { code: 'INVALID_PARAMS', message: '事件订阅格式无效', retryable: false },
            }),
          );
          return;
        }
        const selected = new Set(
          parsedSubscriptions.data.subscriptions.filter((event) => subscriptions.has(event)),
        );
        (socket as WebSocket & { subscriptions?: Set<string> }).subscriptions = selected;
        socket.send(
          JSON.stringify({ v: YSRP_VERSION, type: 'res', id: frame.id, ok: true, result: [...selected] }),
        );
        return;
      }
      if (
        (controlState.supportsControl && !frame.sessionId) ||
        (frame.sessionId && !controlState.controls.authorize(frame.sessionId, 'peer', frame.method))
      ) {
        socket.send(
          JSON.stringify({
            v: YSRP_VERSION,
            type: 'res',
            id: frame.id,
            ok: false,
            error: { code: 'PERMISSION_DENIED', message: '控制会话无效或不允许此操作', retryable: false },
          }),
        );
        return;
      }
      const denial = remoteCallDenial(frame.method, frame.params);
      if (denial) {
        socket.send(JSON.stringify({
          v: YSRP_VERSION,
          type: 'res',
          id: frame.id,
          ok: false,
          error: { ...denial, retryable: false },
        }));
        return;
      }
      try {
        const value = await this.options.application.call(frame.method, frame.params);
        if (socket.readyState === WebSocket.OPEN)
          socket.send(
            JSON.stringify({ v: YSRP_VERSION, type: 'res', id: frame.id, ok: true, result: value }),
          );
      } catch (error) {
        if (socket.readyState === WebSocket.OPEN)
          socket.send(
            JSON.stringify({
              v: YSRP_VERSION,
              type: 'res',
              id: frame.id,
              ok: false,
              error: {
                code: 'REMOTE_CALL_FAILED',
                message: error instanceof Error ? error.message : '远程调用失败',
                retryable: false,
              },
            }),
          );
      }
    });
    socket.on('close', () => {
      clearTimeout(authTimer);
      this.devicesBySocket.delete(socket);
      const controlState = this.controlsBySocket.get(socket);
      controlState?.controls.clear();
      if (controlState) {
        const error = new Error('控制连接已断开');
        for (const pending of controlState.pendingCalls.values()) {
          clearTimeout(pending.timer);
          pending.reject(error);
        }
        controlState.pendingCalls.clear();
      }
      this.controlsBySocket.delete(socket);
      if (deviceId) {
        const record = this.options.devices().find((device) => device.id === deviceId);
        if (record) {
          record.lastSeenAt = Date.now();
          this.options.saveDevices(this.options.devices());
        }
      }
      this.emit('status');
    });
    socket.on('error', () => {});
  }

  private authenticate(
    frame: Extract<z.infer<typeof ysrpClientFrameSchema>, { type: 'hello' }>,
    ip: string,
  ) {
    if (this.options.application.isSignedOut())
      return {
        v: YSRP_VERSION,
        type: 'welcome',
        ok: false,
        error: { code: 'HOST_SIGNED_OUT', message: '请先在主机登录 YiSpace' },
      };
    const now = Date.now();
    const attempts = this.failedPairs.get(ip);
    if (frame.auth.mode === 'pair' && attempts && attempts.blockedUntil > now) {
      return {
        v: YSRP_VERSION,
        type: 'welcome',
        ok: false,
        error: { code: 'PAIR_RATE_LIMITED', message: '配对尝试过多，请 5 分钟后重试' },
      };
    }
    let token: string | undefined;
    let device: DeviceRecord | undefined;
    if (frame.auth.mode === 'pair') {
      const candidate = normalizePairingCode(frame.auth.pairingCode);
      if (
        this.pair &&
        this.pair.expiresAt > now &&
        candidate.length > 0 &&
        this.safeEqual(this.hashToken(candidate), this.hashToken(normalizePairingCode(this.pair.code)))
      ) {
        this.pair = undefined;
        token = `yst_${randomBytes(32).toString('base64url')}`;
        device = {
          id: frame.client.deviceId,
          name: frame.client.deviceName,
          platform: frame.client.platform as RemotePlatform,
          appVersion: frame.client.appVersion,
          tokenHash: this.hashToken(token),
          createdAt: now,
          lastSeenAt: now,
          online: true,
        };
        this.options.saveDevices([
          ...this.options.devices().filter((item) => item.id !== device!.id),
          device,
        ]);
        this.failedPairs.delete(ip);
      } else {
        const next = { count: (attempts?.count ?? 0) + 1, blockedUntil: attempts?.blockedUntil ?? 0 };
        if (next.count >= 5) {
          next.count = 0;
          next.blockedUntil = now + 5 * 60_000;
        }
        this.failedPairs.set(ip, next);
        return {
          v: YSRP_VERSION,
          type: 'welcome',
          ok: false,
          error: {
            code: next.blockedUntil > now ? 'PAIR_RATE_LIMITED' : 'PAIR_CODE_INVALID',
            message: next.blockedUntil > now ? '配对尝试过多，请 5 分钟后重试' : '配对码无效或已过期',
          },
        };
      }
    } else {
      const tokenHash = this.hashToken(frame.auth.deviceToken);
      device = this.options.devices().find((item) => this.safeEqual(item.tokenHash, tokenHash));
      if (!device || device.id !== frame.client.deviceId)
        return {
          v: YSRP_VERSION,
          type: 'welcome',
          ok: false,
          error: { code: 'TOKEN_INVALID', message: '设备凭证无效或已撤销' },
        };
      device.name = frame.client.deviceName;
      device.platform = frame.client.platform;
      device.appVersion = frame.client.appVersion;
      device.lastSeenAt = now;
      this.options.saveDevices(this.options.devices());
    }
    return {
      v: YSRP_VERSION,
      type: 'welcome',
      ok: true,
      host: {
        hostId: this.options.hostId,
        hostName: this.options.hostName(),
        ...(this.options.hostAvatar?.() ? { hostAvatar: this.options.hostAvatar() } : {}),
        appVersion: this.options.appVersion,
        platform: process.platform,
      },
      ...(token ? { deviceToken: token } : {}),
      capabilities: [
        'rpc.v1',
        'snapshot.full',
        'terminal.pty',
        'attachment.base64',
        'fs.browse',
        ...(this.options.controlSessions === false ? [] : [YSRP_CONTROL_SESSIONS_CAPABILITY]),
      ],
    };
  }

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private safeEqual(left: string, right: string) {
    const a = Buffer.from(left, 'hex');
    const b = Buffer.from(right, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private send(event: string, data: unknown, subscription: string) {
    const frame = JSON.stringify({ v: YSRP_VERSION, type: 'event', seq: ++this.sequence, event, data });
    for (const [socket] of this.devicesBySocket) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      const state = (socket as WebSocket & { subscriptions?: Set<string> }).subscriptions;
      if (!state || state.has(subscription)) socket.send(frame);
    }
  }

  private readonly broadcastState = () => {
    if (this.options.application.isSignedOut()) {
      this.pair = undefined;
      for (const socket of this.devicesBySocket.keys()) socket.close(4001, 'HOST_SIGNED_OUT');
      return;
    }
    this.send('state.changed', null, 'state.changed');
  };
  private readonly broadcastWork = (id: string) => this.send('work.updated', id, 'work.updated');
  private readonly broadcastTerminal = (event: unknown) =>
    this.send('terminal.event', event, 'terminal.event');
}
