import { expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/main/store';
import { LocalTools } from '../src/main/local-tools';
import { TerminalManager } from '../src/main/terminal-manager';
import { workRuntimes } from '../src/main/work-engine-runtime';
import { TerminalSession } from '../src/main/terminal-session';
import { compareListOrder } from '../src/shared/list-order';
import type { TerminalRecord } from '../src/shared/workbench';

const fixture = vi.hoisted(() => ({ scripts: [] as string[], posixArgs: [] as string[], kills: 0, output: (_data: string) => {} }));
vi.mock('node-pty', () => ({
  spawn: (_file: string, args: string[]) => {
    if (args[0] === '-c') fixture.posixArgs = args;
    else fixture.scripts.push(Buffer.from(args[args.length - 1], 'base64').toString('utf16le'));
    return {
      cols: 100,
      rows: 30,
      write() {},
      resize() {},
      onData(listener: (data: string) => void) { fixture.output = listener; },
      onExit() {},
      kill() {
        fixture.kills++;
      },
    };
  },
}));

it('starts with Codex, then restarts the saved session with the fixed flags even when legacy arguments exist', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-terminal-launch-'));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  tools.inspect = async () => ({
    windows: true,
    powershell: 'powershell',
    codex: 'C:\\fixture\\codex.cmd',
    git: '',
    npm: '',
  });
  const manager = new TerminalManager(store, tools);
  try {
    const record = (await manager.call('terminal.save', {
      name: 'fixture',
      engine: 'codex',
      workspace,
      extraArgs: '--model first --yolo --no-daemon --no-alt-screen',
    })) as TerminalRecord;
    await manager.call('terminal.open', { id: record.id });
    expect(fixture.scripts[0]).toContain("& 'C:\\fixture\\codex.cmd'");
    expect(fixture.scripts[0]).not.toContain("'resume'");
    expect(fixture.scripts[0]).not.toContain("'--model'");
    expect(fixture.scripts[0]).not.toContain('sqlite_home=');
    expect(fixture.scripts[0].match(/'--yolo'/g)).toHaveLength(1);
    expect(fixture.scripts[0].match(/'--no-daemon'/g)).toHaveLength(1);
    expect(fixture.scripts[0].match(/'--no-alt-screen'/g)).toHaveLength(1);
    store.mutate((s) => {
      s.terminals[0].sessionId = '00000000-0000-0000-0000-000000000001';
    });
    await manager.call('terminal.save', {
      id: record.id,
      name: 'fixture',
      engine: 'codex',
      workspace,
      extraArgs: `--model second --profile '$(Write-Output literal)' --yolo --no-daemon --no-alt-screen`,
    });
    expect(manager.states()[0].command).toBe('codex --yolo --no-daemon');
    await manager.call('terminal.restart', record.id);
    expect(fixture.kills).toBe(1);
    expect(fixture.scripts[1]).toContain("'resume' '00000000-0000-0000-0000-000000000001'");
    expect(fixture.scripts[1]).not.toContain('Write-Output literal');
    expect(fixture.scripts[1].match(/'--no-daemon'/g)).toHaveLength(1);
    expect(fixture.scripts[1].match(/'--no-alt-screen'/g)).toHaveLength(1);
    expect(manager.states()[0].command).toContain('codex resume');
    const restored = (await manager.call('terminal.save', {
      name: '首次恢复',
      engine: 'codex',
      workspace,
      sessionId: '00000000-0000-0000-0000-000000000002',
      extraArgs: '--yolo --no-daemon',
    })) as TerminalRecord;
    await manager.call('terminal.open', { id: restored.id });
    expect(fixture.scripts[2]).toContain("'resume' '00000000-0000-0000-0000-000000000002'");
    expect(fixture.scripts[2].match(/'resume'/g)).toHaveLength(1);
    expect(fixture.scripts[2].match(/'--no-daemon'/g)).toHaveLength(1);
    await manager.call('terminal.save', {
      id: restored.id,
      name: 'renamed',
      engine: 'codex',
      workspace,
      sessionId: undefined,
    });
    expect(store.state.terminals.find((t) => t.id === restored.id)?.sessionId).toBe(restored.sessionId);
    await expect(
      manager.call('terminal.save', { name: 'invalid', engine: 'codex', workspace, sessionId: 'id; evil' }),
    ).rejects.toThrow('会话 ID');
  } finally {
    manager.dispose();
    store.close();
  }
});

it('passes the Linux executable and workspace as literal PTY arguments', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-posix-'));
  const workspace = join(root, "Linux 目录 ' $HOME");
  mkdirSync(workspace);
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  const codex = '/opt/CLI tools/codex';
  tools.inspect = async () => ({ windows: false, powershell: '', posixShell: '/bin/bash', codex, git: '', npm: '' });
  const manager = new TerminalManager(store, tools);
  try {
    const record = await manager.call('terminal.save', { name: 'Linux', engine: 'codex', workspace }) as TerminalRecord;
    await manager.call('terminal.open', { id: record.id });
    const args = fixture.posixArgs;
    expect(args[0]).toBe('-c');
    expect(args[1]).toContain('"$@"');
    expect(args[1]).not.toContain(workspace);
    expect(args.slice(2, 5)).toEqual(['/bin/bash', expect.stringMatching(/^YiSpace-exit-/), codex]);
    expect(args[args.indexOf('-C') + 1]).toBe(record.workspace);
  } finally {
    await manager.dispose();
    store.close();
  }
});

it('follows the live title across /new and refuses a thread owned by another Work record', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-terminal-title-'));
  const store = new Store(root);
  const codexHome = join(root, 'codex-home');
  const sqliteHome = join(root, 'codex-state');
  mkdirSync(codexHome);
  const tools = new LocalTools();
  const environment = { ...tools.env(), CODEX_HOME: codexHome, CODEX_SQLITE_HOME: sqliteHome };
  tools.env = () => ({ ...environment });
  tools.inspect = async () => ({ windows: true, powershell: 'powershell', codex: 'codex.cmd', git: '', npm: '' });
  const manager = new TerminalManager(store, tools);
  const first = 'a0000001-0000-4000-b000-000000000001';
  const next = 'a0000002-0000-4000-b000-000000000002';
  const other = 'a0000003-0000-4000-b000-000000000003';
  const sessionDirectory = join(codexHome, 'sessions', '2026', '12', '11');
  mkdirSync(sessionDirectory, { recursive: true });
  for (const uuid of [first, next, other])
    writeFileSync(join(sessionDirectory, `rollout-2026-12-11T08-00-00-${uuid}.jsonl`), '');
  const save = (name: string, sessionId?: string) =>
    manager.call('terminal.save', { name, sessionId, engine: 'codex', workspace: root }) as Promise<TerminalRecord>;
  try {
    await save('原记录', other);
    await expect(save('重复', other.toUpperCase())).rejects.toThrow('原记录');
    const record = await save('当前记录', first);
    const privateState = join(root, 'terminal-state', record.id);
    mkdirSync(privateState, { recursive: true });
    const staleDb = new DatabaseSync(join(privateState, 'state_5.sqlite'));
    staleDb.exec("CREATE TABLE backfill_state (status TEXT); INSERT INTO backfill_state VALUES ('running')");
    staleDb.close();
    await manager.call('terminal.open', { id: record.id });
    expect(fixture.scripts[fixture.scripts.length - 1]).not.toContain('sqlite_home=');
    expect(workRuntimes.codex.acpEnvironment(record, tools.env(), privateState).CODEX_SQLITE_HOME)
      .toBe(sqliteHome);
    const saved = () => store.state.terminals.find(t => t.id === record.id)!.sessionId;
    fixture.output('Example: codex resume ' + other + '\r\n');
    expect(saved()).toBe(first);
    fixture.output('\x1b]0;' + next.slice(0, 18));
    fixture.output(next.slice(18, 29) + '...\x07');
    expect(saved()).toBe(next);
    const legacyDb = new DatabaseSync(join(privateState, 'state_5.sqlite'), { readOnly: true });
    expect(legacyDb.prepare('SELECT status FROM backfill_state').get()?.status).toBe('running');
    legacyDb.close();
    fixture.output('\x1b]0;' + other.slice(0, 29) + '...\x07');
    expect(manager.states().find(t => t.id === record.id)).toMatchObject({ status: 'exited', error: expect.stringContaining('原记录') });
    expect(saved()).toBe(next);
    expect(store.state.terminals.filter(t => t.sessionId === other)).toHaveLength(1);
  } finally {
    await manager.dispose();
    store.close();
  }
});

it('keeps pinned terminal and ACP rows fixed through activity, but still permits manual ordering and unpinning', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-session-order-'));
  const store = new Store(root);
  const tools = new LocalTools();
  tools.inspect = async () => ({ windows: true, powershell: 'powershell', codex: 'codex', git: '', npm: '' });
  const manager = new TerminalManager(store, tools);
  const order = (id: string, position: 'pin' | 'first' | 'last') => manager.call('terminal.session.order', { id, position });
  const rows = (source: Store, pinned: boolean) => source.state.terminals
    .filter(row => !!row.pinned === pinned).sort(compareListOrder).map(row => row.id);
  const send = () => manager.call('terminal.acp.send', { id: 'desktop', text: 'hello' });
  try {
    store.mutate(state => {
      state.terminalProjects.push({ id: 'project', name: 'project', workspace: root });
      for (const id of ['legacy', 'shell', 'desktop']) {
        state.terminals.push({ id, name: id, projectId: 'project', workspace: root, engine: 'codex',
          mode: id === 'desktop' ? 'acp' : 'terminal', createdAt: 1, updatedAt: 1 });
      }
    });
    await manager.call('terminal.open', { id: 'shell' });
    (manager as any).acp.set('desktop', { state: { connected: true, queued: [] }, send: async () => {}, close: async () => {} });
    await order('shell', 'pin');
    await order('desktop', 'pin');
    await order('legacy', 'pin');
    store.mutate(state => { delete state.terminals[0].listOrder; });
    await manager.call('terminal.save', { id: 'legacy', name: 'renamed', workspace: root, engine: 'codex' });
    fixture.output('\x1b]7501;state=working:app=codex\x07');
    await manager.call('terminal.tab', { action: 'open', id: 'desktop' });
    await send();
    expect(rows(store, true)).toEqual(['legacy', 'desktop', 'shell']);

    await order('shell', 'first');
    expect(rows(store, true)).toEqual(['shell', 'legacy', 'desktop']);
    await order('legacy', 'last');
    expect(rows(store, true)).toEqual(['shell', 'desktop', 'legacy']);
    await manager.call('terminal.reorder', { id: 'legacy', targetId: 'shell' });
    await send();
    expect(rows(store, true)).toEqual(['legacy', 'shell', 'desktop']);

    await order('desktop', 'pin');
    await order('shell', 'pin');
    await expect(manager.call('terminal.reorder', { id: 'legacy', targetId: 'shell' })).rejects.toThrow('同一分组');
    expect(rows(store, false)).toEqual(['shell', 'desktop']);
    await send();
    expect(rows(store, false)).toEqual(['desktop', 'shell']);
    fixture.output('\x1b]7501;state=done:app=codex\x07');
    fixture.output('\x1b]7501;state=working:app=codex\x07');
    expect(rows(store, false)).toEqual(['shell', 'desktop']);
    await order('desktop', 'pin');
    await order('desktop', 'last');
    await send();
    await expect(manager.call('terminal.switch', { id: 'desktop', mode: 'terminal' }))
      .resolves.toMatchObject({ mode: 'terminal', pinned: true });
    fixture.output('\x1b]7501;state=working:app=codex\x07');
  } finally {
    (manager as any).acp.clear();
    await manager.dispose();
    store.close();
  }
  const reopened = new Store(root);
  try {
    expect(rows(reopened, true)).toEqual(['legacy', 'desktop']);
    expect(rows(reopened, false)).toEqual(['shell']);
  } finally { reopened.close(); }
});

it('resolves only persisted native rollouts for each title, including compressed and reverted history', () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-native-title-'));
  const first = '01998abc-1234-7000-8000-111111111111';
  const second = '01998def-1234-7000-8000-222222222222';
  const duplicate = first.slice(0, 29) + '2222222';
  const firstSession = new TerminalSession('first-exit', root);
  const secondSession = new TerminalSession('second-exit', root);
  firstSession.observe('\x1b]0;' + first.slice(0, 29) + '...\x07');
  secondSession.observe('\x1b]0;' + second.slice(0, 29) + '...\x07');
  expect(firstSession.savedId()).toBeUndefined();
  expect(secondSession.savedId()).toBeUndefined();
  const sessions = join(root, 'sessions', '2026', '12', '11');
  const archived = join(root, 'archived_sessions');
  mkdirSync(sessions, { recursive: true });
  mkdirSync(archived);
  writeFileSync(join(sessions, `rollout-2026-12-11T10-00-00-${second}_${first}.jsonl`), '');
  expect(firstSession.savedId()).toBeUndefined();
  expect(secondSession.savedId()).toBe(second);
  writeFileSync(join(archived, `rollout-2026-12-10T10-00-00-${first}.jsonl.zst`), '');
  expect(firstSession.savedId()).toBe(first);
  const conflicting = join(sessions, `rollout-2026-12-11T10-00-00-${duplicate}.jsonl`);
  writeFileSync(conflicting, '');
  expect(firstSession.savedId()).toBeUndefined();
  rmSync(conflicting);
  expect(firstSession.savedId(first.toUpperCase())).toBe(first);
  firstSession.observe('\x1b]0;' + second.slice(0, 29) + '...\x07');
  expect(firstSession.savedId(first)).toBe(second);
});

it.each([undefined, 'custom-sqlite'])('inherits native Codex storage in both modes (%s)', sqliteSetting => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-storage-launch-'));
  const home = join(root, 'native-home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), `sqlite_home = ${JSON.stringify(join(root, 'config-state'))}\n`);
  const record: TerminalRecord = {
    id: 'record', name: 'Codex', engine: 'codex', workspace: root, createdAt: 1, updatedAt: 1,
    sessionId: '01998abc-1234-7000-8000-111111111111',
    acpModel: 'saved-model', acpReasoningEffort: 'high', acpPermission: 'read-only',
  };
  const environment: NodeJS.ProcessEnv = {
    CODEX_HOME: home,
    CODEX_CONFIG: JSON.stringify({ model: 'previous', other_setting: true }),
    ...(sqliteSetting && { CODEX_SQLITE_HOME: join(root, sqliteSetting) }),
  };
  const stateDir = join(root, 'terminal-state', record.id);
  const terminal = workRuntimes.codex.terminal(record, root, stateDir, environment);
  expect(terminal.args).toContain('resume');
  expect(terminal.args).toContain(record.sessionId);
  expect(terminal.args.join(' ')).not.toContain('sqlite_home');
  expect(terminal.environment?.CODEX_SQLITE_HOME).toBeUndefined();
  const acp = workRuntimes.codex.acpEnvironment(record, environment, stateDir);
  expect(acp.CODEX_HOME).toBe(home);
  expect(acp.CODEX_SQLITE_HOME).toBe(environment.CODEX_SQLITE_HOME);
  expect(acp.INITIAL_AGENT_MODE).toBe('read-only');
  expect(JSON.parse(acp.CODEX_CONFIG!)).toEqual({ model: 'saved-model', model_reasoning_effort: 'high',
    other_setting: true, features: { default_mode_request_user_input: true } });
});
