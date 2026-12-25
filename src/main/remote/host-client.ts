import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import {
  YSRP_PATH,
  YSRP_VERSION,
  YSRP_CONTROL_SESSIONS_CAPABILITY,
  normalizePairingCode,
  type HostConnectionType,
  type HostContext,
  type RemoteConnectionStatus,
  type RemotePlatform,
  type YsrpControlDecisionFrame,
  type YsrpControlRequestFrame,
  type YsrpControlRevokeFrame,
  type YsrpServerFrame,
} from '../../shared/remote-host';
import { ControlSessions, type ControlApproval, type ControlTarget } from './control-sessions';
import { remoteCallDenial } from './remote-call-policy';
import { ysrpServerFrameSchema } from '../../shared/ysrp-schema';

export interface RemoteClientRecord {
  id: string;
  name: string;
  avatar?: string;
  connectionType?: HostConnectionType;
  url: string;
  deviceToken: string;
  hostId?: string;
  appVersion?: string;
  platform?: string;
}

export interface RemoteClientOptions {
  appVersion: string;
  deviceName: string;
  platform: RemotePlatform;
  onStatus: (
    status: RemoteConnectionStatus,
    details?: {
      attempt?: number;
      latencyMs?: number;
      error?: string;
      host?: { hostId: string; hostName: string; hostAvatar?: string; appVersion: string; platform: string };
    },
  ) => void;
  onEvent: (event: string, data: unknown) => void;
  applicationCall?: (method: string, params?: unknown) => Promise<unknown>;
  controlCapability?: boolean;
}

export interface WelcomeInfo {
  host: { hostId: string; hostName: string; hostAvatar?: string; appVersion: string; platform: string };
  deviceToken?: string;
}

interface PendingPeerCall {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export class RemoteHostClient extends EventEmitter {
  private socket?: WebSocket;
  private pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private readonly controls = new ControlSessions();
  private pendingControlCalls = new Map<string, PendingPeerCall>();
  private supportsControl = false;
  private reconnectTimer?: NodeJS.Timeout;
  private heartbeat?: NodeJS.Timeout;
  private attempt = 0;
  private stopped = false;
  private connecting?: Promise<WelcomeInfo>;
  private cancelHandshake?: (error: Error) => void;
  private subscriptions = ['state.changed', 'work.updated', 'terminal.event'];
  private lastSeq = 0;
  status: RemoteConnectionStatus = 'offline';
  latencyMs?: number;
  error?: string;
  host?: WelcomeInfo['host'];

  constructor(
    readonly record: RemoteClientRecord,
    private readonly options: RemoteClientOptions,
  ) {
    super();
  }

  setSubscriptions(subscriptions: string[]) {
    this.subscriptions = [...new Set(subscriptions)];
    if (this.status === 'online')
      void this.call('session.subscribe', { subscriptions: this.subscriptions }).catch(() => {});
  }

  async connect(pairingCode?: string): Promise<WelcomeInfo> {
    if (this.status === 'revoked' && !pairingCode) throw new Error('设备授权已被移除，请重新配对');
    if (!pairingCode && this.record.deviceToken.length < 20) {
      this.error = '本机凭证不可用，请重新配对';
      this.setStatus('revoked');
      throw new Error(this.error);
    }
    if (this.status === 'online' && this.socket?.readyState === WebSocket.OPEN)
      return { host: this.host!, deviceToken: this.record.deviceToken };
    if (this.connecting) return this.connecting;
    this.stopped = false;
    this.clearReconnect();
    const connection = this.open(pairingCode).finally(() => {
      if (this.connecting === connection) {
        this.connecting = undefined;
        this.cancelHandshake = undefined;
      }
    });
    this.connecting = connection;
    return connection;
  }

  call<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || this.status !== 'online')
      return Promise.reject(new Error(this.error ?? '远程主机未连接'));
    const id = `req_${randomUUID()}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`远程操作超时：${method}`));
      }, 5 * 60_000);
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      try {
        this.socket!.send(JSON.stringify({ v: YSRP_VERSION, type: 'req', id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  requestControl(target: ControlTarget, methods: readonly string[], ttlMs?: number) {
    if (!this.supportsControl || !this.socket || this.socket.readyState !== WebSocket.OPEN)
      throw new Error('远程主机不支持双向控制会话');
    const requestId = `control_${randomUUID()}`;
    const request = this.controls.request(
      { requestId, target, methods, ...(ttlMs === undefined ? {} : { ttlMs }) },
      'local',
    );
    if (!request) throw new Error('控制请求无效或已达到连接限制');
    this.socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'control.request',
      id: request.requestId,
      target: request.target,
      methods: [...request.methods],
      ttlMs: request.expiresAt - Date.now(),
    } satisfies YsrpControlRequestFrame));
    return request;
  }

  acceptControlRequest(requestId: string, approval: ControlApproval = {}) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || !this.supportsControl)
      throw new Error('远程主机连接已断开');
    const session = this.controls.accept(requestId, 'local', approval);
    if (!session) throw new Error('控制请求已过期或授权范围无效');
    this.socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'control.decision',
      id: requestId,
      accepted: true,
      sessionId: session.sessionId,
      methods: [...session.methods],
      ttlMs: session.expiresAt - Date.now(),
    } satisfies YsrpControlDecisionFrame));
    this.emit('control-change');
    return session;
  }

  rejectControlRequest(requestId: string, message = '控制请求已拒绝') {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || !this.supportsControl)
      return false;
    if (!this.controls.reject(requestId, 'local')) return false;
    this.socket.send(JSON.stringify({
      v: YSRP_VERSION,
      type: 'control.decision',
      id: requestId,
      accepted: false,
      error: { code: 'CONTROL_DENIED', message },
    } satisfies YsrpControlDecisionFrame));
    this.emit('control-change');
    return true;
  }

  revokeControlSession(sessionId: string, reason?: string) {
    if (!this.controls.revoke(sessionId)) return false;
    if (this.socket?.readyState === WebSocket.OPEN && this.supportsControl) {
      this.socket.send(JSON.stringify({
        v: YSRP_VERSION,
        type: 'control.revoke',
        sessionId,
        ...(reason ? { reason } : {}),
      } satisfies YsrpControlRevokeFrame));
    }
    this.emit('control-change');
    return true;
  }

  callPeer<T = unknown>(sessionId: string, method: string, params?: unknown) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || !this.supportsControl)
      return Promise.reject(new Error('远程主机不支持双向控制会话'));
    const denial = remoteCallDenial(method, params);
    if (denial) return Promise.reject(new Error(denial.message));
    if (!this.controls.authorize(sessionId, 'local', method))
      return Promise.reject(new Error('控制会话无效、已撤销或不允许此操作'));
    const id = `rpc_${randomUUID()}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingControlCalls.delete(id);
        reject(new Error(`远程操作超时：${method}`));
      }, 5 * 60_000);
      this.pendingControlCalls.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      this.socket!.send(JSON.stringify({ v: YSRP_VERSION, type: 'req', id, method, params, sessionId }));
    });
  }

  controlState() {
    return Object.freeze({
      supportsControl: this.supportsControl,
      requests: this.controls.pendingRequests(),
      sessions: this.controls.activeSessions(),
    });
  }

  updateRecord(record: Partial<RemoteClientRecord>) {
    Object.assign(this.record, record);
    this.stop(false);
  }

  stop(revokePending = false) {
    this.stopped = true;
    this.clearReconnect();
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    const error = new Error(revokePending ? '连接已关闭' : '远程主机地址已更新');
    this.cancelHandshake?.(error);
    this.cancelHandshake = undefined;
    this.connecting = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.controls.clear();
    this.supportsControl = false;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'Client stopped');
    this.rejectPending(error);
    this.rejectControlCalls(error);
    this.setStatus('offline');
  }

  context(activeHostId: string): HostContext {
    return {
      mode: 'remote',
      activeHostId,
      hostName: this.record.name || this.host?.hostName || '远程主机',
      avatar: this.record.avatar ?? this.host?.hostAvatar,
      connectionType: this.record.connectionType ?? 'direct',
      address: this.record.url,
      status: this.status,
      attempt: this.attempt || undefined,
      latencyMs: this.latencyMs,
      error: this.error,
    };
  }

  private open(pairingCode?: string): Promise<WelcomeInfo> {
    this.controls.clear();
    this.rejectControlCalls(new Error('控制连接已重置'));
    this.supportsControl = false;
    this.setStatus(this.attempt ? 'reconnecting' : 'connecting');
    this.options.onStatus(this.status, { attempt: this.attempt || undefined });
    const socket = new WebSocket(this.record.url, { handshakeTimeout: 10_000, maxPayload: 48 * 1024 * 1024 });
    this.socket = socket;
    return new Promise<WelcomeInfo>((resolve, reject) => {
      let settled = false;
      const fail = (error: Error) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      };
      this.cancelHandshake = fail;
      socket.on('open', () => {
        if (this.socket !== socket) return;
        socket.send(
          JSON.stringify({
            v: YSRP_VERSION,
            type: 'hello',
            auth: pairingCode
              ? { mode: 'pair', pairingCode: normalizePairingCode(pairingCode) }
              : { mode: 'token', deviceToken: this.record.deviceToken },
            client: {
              deviceId: this.record.id,
              deviceName: this.options.deviceName,
              platform: this.options.platform,
              appVersion: this.options.appVersion,
            },
            capabilities: [
              'rpc.v1',
              'snapshot.full',
              'terminal.pty',
              'attachment.base64',
              'fs.browse',
              ...(this.options.controlCapability ? [YSRP_CONTROL_SESSIONS_CAPABILITY] : []),
            ],
            subscriptions: this.subscriptions,
          }),
        );
      });
      socket.on('message', async (raw) => {
        if (this.socket !== socket) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw.toString());
        } catch {
          socket.close(4002, 'Invalid JSON');
          fail(new Error('远程主机返回了无效数据'));
          return;
        }
        const result = ysrpServerFrameSchema.safeParse(parsed);
        if (!result.success) {
          socket.close(4002, 'Protocol version mismatch');
          fail(new Error('远程主机返回的数据不符合 YSRP 协议'));
          return;
        }
        const frame: YsrpServerFrame = result.data;
        if (frame.type === 'welcome') {
          if (!frame.ok) {
            this.error = frame.error.message;
            if (frame.error.code === 'TOKEN_INVALID') this.setStatus('revoked');
            if (pairingCode || frame.error.code === 'TOKEN_INVALID') this.stopped = true;
            socket.close(4001, frame.error.code);
            fail(new Error(frame.error.message));
            return;
          }
          this.host = frame.host;
          this.supportsControl =
            !!this.options.controlCapability &&
            frame.capabilities.includes(YSRP_CONTROL_SESSIONS_CAPABILITY);
          if (frame.deviceToken) this.record.deviceToken = frame.deviceToken;
          this.lastSeq = 0;
          this.attempt = 0;
          this.error = undefined;
          this.setStatus('online');
          this.startHeartbeat(socket);
          if (!settled) {
            settled = true;
            resolve({ host: frame.host, deviceToken: frame.deviceToken });
          }
          return;
        }
        if (frame.type === 'pong') {
          this.latencyMs = Math.max(0, Date.now() - frame.ts);
          this.options.onStatus(this.status, { latencyMs: this.latencyMs });
          return;
        }
        if (frame.type === 'res') {
          const pending = this.pending.get(frame.id);
          const controlPending = this.pendingControlCalls.get(frame.id);
          if (pending) {
            clearTimeout(pending.timer);
            this.pending.delete(frame.id);
            if (frame.ok) pending.resolve(frame.result);
            else pending.reject(new Error(frame.error.message));
          } else if (controlPending) {
            clearTimeout(controlPending.timer);
            this.pendingControlCalls.delete(frame.id);
            if (frame.ok) controlPending.resolve(frame.result);
            else controlPending.reject(new Error(frame.error.message));
          }
          return;
        }
        if (
          frame.type === 'control.request' ||
          frame.type === 'control.decision' ||
          frame.type === 'control.revoke'
        ) {
          if (!this.supportsControl) {
            socket.close(4002, 'Control capability not negotiated');
            return;
          }
          if (frame.type === 'control.request') {
            const request = this.controls.request({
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
            this.emit('control-request', request);
            this.emit('control-change');
            return;
          }
          if (frame.type === 'control.decision') {
            if (frame.accepted) {
              const session = this.controls.confirm(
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
              this.controls.reject(frame.id, 'peer');
            }
            this.emit('control-change');
            return;
          }
          if (this.controls.revoke(frame.sessionId)) this.emit('control-change');
          return;
        }
        if (frame.type === 'req') {
          if (
            !this.supportsControl ||
            !frame.sessionId ||
            !this.controls.authorize(frame.sessionId, 'peer', frame.method)
          ) {
            socket.send(JSON.stringify({
              v: YSRP_VERSION,
              type: 'res',
              id: frame.id,
              ok: false,
              error: {
                code: 'PERMISSION_DENIED',
                message: '控制会话无效、已撤销或不允许此操作',
                retryable: false,
              },
            }));
            return;
          }
          const denial = remoteCallDenial(frame.method, frame.params);
          if (denial || !this.options.applicationCall) {
            socket.send(JSON.stringify({
              v: YSRP_VERSION,
              type: 'res',
              id: frame.id,
              ok: false,
              error: {
                code: denial?.code ?? 'METHOD_UNAVAILABLE',
                message: denial?.message ?? '此连接端未提供远程操作处理器',
                retryable: false,
              },
            }));
            return;
          }
          try {
            const result = await this.options.applicationCall(frame.method, frame.params);
            if (this.socket === socket && socket.readyState === WebSocket.OPEN)
              socket.send(JSON.stringify({ v: YSRP_VERSION, type: 'res', id: frame.id, ok: true, result }));
          } catch (error) {
            if (this.socket === socket && socket.readyState === WebSocket.OPEN)
              socket.send(JSON.stringify({
                v: YSRP_VERSION,
                type: 'res',
                id: frame.id,
                ok: false,
                error: {
                  code: 'REMOTE_CALL_FAILED',
                  message: error instanceof Error ? error.message : '远程调用失败',
                  retryable: false,
                },
              }));
          }
          return;
        }
        if (frame.type === 'event') {
          if (frame.seq <= this.lastSeq) return;
          this.lastSeq = frame.seq;
          this.options.onEvent(frame.event, frame.data);
          return;
        }
        if (frame.type === 'error' && frame.code === 'TOKEN_REVOKED') {
          this.error = frame.message;
          this.setStatus('revoked');
          this.stopped = true;
          this.rejectPending(new Error(frame.message));
        }
      });
      socket.on('error', (error) => {
        if (this.socket !== socket) return;
        this.error = error.message;
        fail(error);
      });
      socket.on('close', (code, reason) => {
        if (this.socket !== socket) return;
        if (this.heartbeat) clearInterval(this.heartbeat);
        this.heartbeat = undefined;
        this.controls.clear();
        this.supportsControl = false;
        this.rejectControlCalls(new Error('远程主机连接中断'));
        if (!settled) fail(new Error(reason.toString() || '远程主机连接失败'));
        if (this.socket === socket) this.socket = undefined;
        this.rejectPending(new Error('远程主机连接中断'));
        if (this.stopped) return;
        if (code === 4003 || (code === 4001 && this.status === 'revoked')) {
          this.stopped = true;
          this.setStatus('revoked');
          return;
        }
        this.attempt += 1;
        this.error = reason.toString() || `连接已关闭（${code}）`;
        this.setStatus('reconnecting');
        this.scheduleReconnect();
      });
    });
  }

  private startHeartbeat(socket: WebSocket) {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify({ v: YSRP_VERSION, type: 'ping', ts: Date.now() }));
    }, 25_000);
  }

  private scheduleReconnect() {
    this.clearReconnect();
    const delays = [1_000, 2_000, 5_000, 10_000, 30_000];
    const delay = delays[Math.min(this.attempt - 1, delays.length - 1)];
    this.options.onStatus(this.status, { attempt: this.attempt, error: this.error });
    this.reconnectTimer = setTimeout(() => {
      this.connect().catch((error: unknown) => {
        this.error = error instanceof Error ? error.message : String(error);
      });
    }, delay);
  }

  private clearReconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
  }

  private setStatus(status: RemoteConnectionStatus) {
    this.status = status;
    this.options.onStatus(status, {
      attempt: this.attempt || undefined,
      latencyMs: this.latencyMs,
      error: this.error,
      host: this.host,
    });
  }

  private rejectPending(error: Error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private rejectControlCalls(error: Error) {
    for (const pending of this.pendingControlCalls.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingControlCalls.clear();
  }
}

export function normalizeRemoteUrl(input: string) {
  let value = input.trim();
  if (!value) throw new Error('请输入 WebSocket 地址');
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(value)) value = `ws://${value}`;
  const url = new URL(value);
  if (!['ws:', 'wss:'].includes(url.protocol)) throw new Error('地址必须使用 ws:// 或 wss://');
  if (!url.pathname || url.pathname === '/') url.pathname = YSRP_PATH;
  if (url.pathname !== YSRP_PATH) throw new Error(`WebSocket 路径必须是 ${YSRP_PATH}`);
  url.hash = '';
  return url.toString();
}
