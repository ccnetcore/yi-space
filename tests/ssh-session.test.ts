import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LocalTools } from '../src/main/local-tools';
import { Store } from '../src/main/store';
import { TerminalManager } from '../src/main/terminal-manager';
import type { TerminalRecord } from '../src/shared/workbench';

const fixture = vi.hoisted(() => ({
  output: (_data: string) => {},
  exit: (_code: number) => {},
  kill: vi.fn(),
  spawn: vi.fn(),
}));
vi.mock('electron', () => ({ dialog: {}, safeStorage: {} }));
vi.mock('node-pty', () => ({
  spawn: () => {
    fixture.spawn();
    let exited = false;
    let exit: (code: number) => void;
    return {
      write() {},
      resize() {},
      onData(listener: (data: string) => void) {
        fixture.output = listener;
      },
      onExit(listener: (event: { exitCode: number }) => void) {
        exit = (exitCode) => {
          exited = true;
          listener({ exitCode });
        };
        fixture.exit = exit;
      },
      kill() {
        fixture.kill();
        if (!exited) queueMicrotask(() => exit(0));
      },
    };
  },
}));
vi.mock('../src/main/ssh', async (original) => ({
  ...(await original<typeof import('../src/main/ssh')>()),
  shellLaunch: () => ({ file: 'ssh', args: [], command: 'SSH' }),
  sshAcpLaunch: async () => ({ file: process.execPath, args: ['-e', adapter], cwd: '/tmp' }),
}));

const adapter = `
  const send = payload => console.log(JSON.stringify({jsonrpc:'2.0', ...payload}));
  let prompt, first = true;
  require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const {id, method, params} = JSON.parse(line);
    require('node:fs').appendFileSync('events', method + ' ' + (params.sessionId ?? '') + '\\n');
    if (method === 'initialize') send({id, result:{protocolVersion:1, agentCapabilities:{loadSession:true}, authMethods:[]}});
    if (method === 'session/new') send({id, result:{sessionId:require('node:crypto').randomUUID()}});
    if (method === 'session/load') {
      if (first) send({id, error:{code:-32603, message:'session is already open'}});
      else send({id, result:{}});
      first = false;
    }
    if (method === 'session/prompt') {
      if (params.prompt[0].text === 'disconnect') process.exit(1);
      prompt = id;
    }
    if (method === 'session/cancel') send({id:prompt, result:{stopReason:'cancelled'}});
    if (method === 'session/close') send({id, result:{}});
  });
`;

let root: string;
let store: Store;
let manager: TerminalManager;
let record: TerminalRecord;
const minute = 60000;
const advance = (minutes: number) => vi.advanceTimersByTimeAsync(minutes * minute);
const configure = (idleTimeoutMinutes: number) =>
  store.mutate((state) => {
    state.settings.sshIdleTimeoutMinutes = idleTimeoutMinutes;
  });
const status = () => manager.states().find((item) => item.id === record.id);
const open = () => manager.call('terminal.open', { id: record.id });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  root = mkdtempSync(join(tmpdir(), 'yispace-ssh-session-'));
  store = new Store(join(root, 'data'));
  const serverId = randomUUID();
  record = {
    id: randomUUID(),
    name: 'SSH',
    engine: 'codex',
    workspace: root,
    mode: 'terminal',
    target: { kind: 'ssh', serverId },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  store.mutate((state) => {
    state.settings.sshServers = [
      {
        id: serverId,
        name: 'test',
        avatar: 'cloud',
        host: 'example.org',
        username: 'dev',
        port: 22,
        identity: 'id_test',
      },
    ];
    state.terminals.push(record);
    state.settings.terminalTabs = { ids: [record.id], selected: record.id };
  });
  manager = new TerminalManager(store, new LocalTools());
});

afterEach(async () => {
  await manager.dispose();
  store.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

test('default SSH idle timer counts input and output, not buffer reads, resizes or remounts', async () => {
  await open();
  await advance(29);
  await manager.call('terminal.write', { id: record.id, data: 'codex\r' });
  await advance(29);
  fixture.output('working');
  await advance(29);
  await open();
  await manager.call('terminal.resize', { id: record.id, cols: 100, rows: 40 });
  expect(fixture.kill).not.toHaveBeenCalled();
  await advance(1);
  expect(status()).toMatchObject({ status: 'exited', error: expect.stringMatching(/空闲 30 分钟.*右下角/) });
  expect(await manager.call('terminal.buffer', record.id)).toMatchObject({ data: 'working' });
  await manager.call('terminal.restart', record.id);
  expect(status()).toMatchObject({ status: 'running', error: undefined });
  expect(fixture.spawn).toHaveBeenCalledTimes(2);
  expect(fixture.kill).toHaveBeenCalledTimes(1);
});

test('one global timeout applies to all open SSH hosts with independent activity clocks', async () => {
  const serverId = randomUUID();
  const otherId = randomUUID();
  store.mutate((state) => {
    const servers = state.settings.sshServers!;
    servers.push({ ...servers[0], id: serverId, host: 'other.example.org', name: 'other' });
    state.terminals.push({ ...record, id: otherId, target: { kind: 'ssh', serverId } });
  });
  configure(0);
  await open();
  await manager.call('terminal.open', { id: otherId });
  await advance(60);
  expect(fixture.kill).not.toHaveBeenCalled();
  await manager.call('terminal.write', { id: record.id, data: 'pwd\r' });
  configure(2);
  await advance(1);
  expect(status()?.status).toBe('running');
  expect(manager.states().find((item) => item.id === otherId)?.error).toContain('空闲 2 分钟');
  await advance(1);
  expect(status()?.error).toContain('空闲 2 分钟');
  expect(fixture.kill).toHaveBeenCalledTimes(2);
});

test('live settings, concurrent file operations and explicit stop control expiration', async () => {
  configure(0);
  await open();
  await advance(120);
  expect(status()?.status).toBe('running');
  let finish!: () => void;
  const transfer = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const upload = manager.withSshFiles(record.id, () => transfer);
  configure(2);
  await manager.withSshFiles(record.id, async () => true);
  await advance(3);
  expect(fixture.kill).not.toHaveBeenCalled();
  finish();
  await upload;
  await advance(1);
  expect(status()?.status).toBe('running');
  await advance(1);
  expect(status()?.error).toContain('空闲 2 分钟');
  await open();
  await manager.call('terminal.stop', record.id);
  await advance(5);
  expect(status()?.error).toBeUndefined();
  expect(fixture.kill).toHaveBeenCalledTimes(2);
});

test('unexpected exit is distinct from expiry, and restart replaces even a seemingly live PTY', async () => {
  await open();
  fixture.exit(255);
  await advance(31);
  expect(status()?.error).toMatch(/退出码 255.*右下角/);
  await manager.call('terminal.restart', record.id);
  await manager.call('terminal.restart', record.id);
  expect(fixture.spawn).toHaveBeenCalledTimes(3);
  expect(status()).toMatchObject({ status: 'running', error: undefined });
});

test('SSH ACP protects silent turns, closes on idle, and retries loading the same Codex thread', async () => {
  configure(1);
  store.mutate((state) => {
    state.terminals[0].mode = 'acp';
  });
  await manager.call('terminal.acp.open', record.id);
  await manager.call('terminal.acp.send', { id: record.id, text: 'work' });
  const sessionId = store.state.terminals[0].sessionId;
  expect(sessionId).toBeTruthy();
  await advance(10);
  expect(status()?.turnStatus).toBe('working');
  const changed = new Promise<void>((resolve) => {
    manager.on('work-update', () => {
      if (status()?.turnStatus !== 'working') resolve();
    });
  });
  await manager.call('terminal.acp.cancel', record.id);
  await changed;
  await advance(0.5);
  await manager.call('terminal.acp.state', record.id);
  await advance(0.5);
  await vi.waitFor(() => expect(status()?.error).toContain('空闲 1 分钟'));
  await manager.call('terminal.restart', record.id);
  expect(status()).toMatchObject({ status: 'running', error: undefined });
  const events = readFileSync(join(root, 'events'), 'utf8');
  expect(events).toContain(`session/close ${sessionId}`);
  expect(events.split(`session/load ${sessionId}`)).toHaveLength(3);
  expect(events.match(/session\/new/g)).toHaveLength(1);
});

test('lost SSH ACP transport releases its adapter without blocking restoration or unrelated local sessions', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  store.mutate((state) => {
    state.terminals[0].mode = 'acp';
  });
  await manager.call('terminal.acp.open', record.id);
  await manager.call('terminal.acp.send', { id: record.id, text: 'disconnect' });
  await vi.waitFor(() => expect(status()?.error).toContain('右下角'));
  await vi.waitFor(() => expect(manager.busy).toBe(false));
  const sessionId = store.state.terminals[0].sessionId;
  await manager.call('terminal.save', { name: 'local', engine: 'codex', workspace: root, sessionId });
  await manager.call('terminal.restart', record.id);
  expect(status()?.status).toBe('running');
  expect(readFileSync(join(root, 'events'), 'utf8')).toContain(`session/load ${sessionId}`);
});

test('manual SSH reconnect preserves queued prompts without sending them twice', async () => {
  configure(1);
  store.mutate((state) => {
    state.terminals[0].mode = 'acp';
  });
  await manager.call('terminal.acp.open', record.id);
  await manager.call('terminal.acp.send', { id: record.id, text: 'running' });
  await manager.call('terminal.acp.send', { id: record.id, text: 'queued' });
  await manager.call('terminal.restart', record.id);
  await advance(3);
  expect(await manager.call('terminal.acp.state', record.id)).toMatchObject({
    connected: true,
    working: false,
    queuePaused: true,
    queued: [{ text: 'queued' }],
  });
  expect(readFileSync(join(root, 'events'), 'utf8').match(/session\/prompt/g)).toHaveLength(1);
});
