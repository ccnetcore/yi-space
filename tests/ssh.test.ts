import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Store } from '../src/main/store';
import type { Plugins } from '../src/main/plugins/manager';
import type { SshProfile, SshServer } from '../src/shared/ssh';
import type { TerminalRecord } from '../src/shared/workbench';
import { Capabilities } from '../src/main/capabilities';
import {
  cleanSshServers,
  discoverSsh,
  shellLaunch,
  sshAcpLaunch,
  sshArguments,
  sshCall,
} from '../src/main/ssh';
import { remoteCallDenial } from '../src/main/remote/remote-call-policy';
import { runFile } from '../src/main/local-tools';
import { pairingScript } from '../src/renderer/ssh-pairing';

const sandbox = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => sandbox.home,
}));
vi.mock('../src/main/local-tools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/local-tools')>()),
  runFile: vi.fn(),
}));
vi.mock('electron', () => ({ dialog: {}, shell: {}, safeStorage: {} }));

const data: SshProfile = {
  name: '测试',
  avatar: 'cloud',
  host: 'example.org',
  port: 2222,
  username: 'dev',
  identity: 'id_ed25519',
};
let store: Store;
let folder: string;
beforeEach(() => {
  sandbox.home = mkdtempSync(join(tmpdir(), 'yispace ssh '));
  folder = join(sandbox.home, '.ssh');
  mkdirSync(folder);
  writeFileSync(join(folder, data.identity), 'fixture-not-a-key');
  const state = {
    settings: {},
    plugins: [],
    conversations: [{ id: 'chat' }],
    agents: [],
    terminals: [
      { id: 'acp', engine: 'codex' },
      { id: 'limited', remoteEndpoint: 'fixture', remotePermission: 'workspace' },
    ],
  };
  store = {
    state,
    root: sandbox.home,
    mutate: (fn: (value: typeof state) => unknown) => fn(state),
  } as unknown as Store;
});
afterEach(() => {
  vi.resetAllMocks();
  rmSync(sandbox.home, { recursive: true, force: true });
});

test('discovery reads only inert direct host fields and does not export file contents', async () => {
  for (const file of ['team key', 'team key.pub', 'known_hosts', 'missing.pub', 'authorized_keys'])
    writeFileSync(join(folder, file), 'fixture-not-a-key');
  writeFileSync(
    join(folder, 'config'),
    [
      'Host sample',
      ' HostName example.org',
      ' Port=2222',
      ' User dev',
      ' IdentityFile "~/.ssh/team key"',
      'Host *',
      ' User ignored',
      'Host missing',
      ' IdentityFile ~/.ssh/missing',
      'Host proxy',
      ' ProxyJump fixture',
      'Host unsafe',
      ' HostName -flag',
      'Match exec "exit"',
      ' User ignored',
    ].join('\n'),
  );
  const result = await discoverSsh();
  expect(result.keys).toEqual(['id_ed25519', 'team key']);
  expect(result.profiles).toEqual([{ ...data, avatar: 'server', name: 'sample', identity: 'team key' }]);
  expect(JSON.stringify(result)).not.toContain('fixture-not-a-key');
  expect((await discoverSsh(join(sandbox.home, 'empty'))).keys).toEqual([]);
});

test('history lists only distinct direct endpoints, without host keys or invented credentials', async () => {
  writeFileSync(join(folder, 'config'), 'Host stage\n  HostName stage.example.org\n  Port 2222\n');
  writeFileSync(
    join(folder, 'known_hosts'),
    [
      '# local history',
      '[STAGE.example.org]:2222 ssh-rsa AAAA',
      'stage.example.org,192.0.2.4 ssh-ed25519 BBBB comment',
      '192.0.2.4 ecdsa-sha2-nistp256 CCCC',
      '[192.0.2.4]:2200 ssh-ed25519 DDDD',
      '[2001:db8::1]:2222 ssh-ed25519 EEEE',
      '2001:db8::1 ssh-ed25519 FFFF',
      '@revoked disabled.example.org ssh-ed25519 GGGG',
      '@cert-authority *.example.org ssh-ed25519 HHHH',
      '|1|salt|hash ssh-ed25519 IIII',
      '*.example.org,!excluded,-option ssh-ed25519 JJJJ',
      '[bad]:65536 ssh-ed25519 KKKK',
      'invalid entry',
    ].join('\r\n'),
  );
  const result = await discoverSsh();
  expect(result.knownHosts).toEqual([
    { host: 'stage.example.org', port: 22 },
    { host: '192.0.2.4', port: 22 },
    { host: '192.0.2.4', port: 2200 },
    { host: '2001:db8::1', port: 2222 },
    { host: '2001:db8::1', port: 22 },
  ]);
  rmSync(join(folder, data.identity));
  const noKeys = await discoverSsh();
  expect(noKeys.keys).toEqual([]);
  expect(noKeys.knownHosts).toContainEqual({ host: '192.0.2.4', port: 22 });
});

test('pairing uses a dedicated key, validated form values and strict key-only verification', () => {
  for (const windows of [true, false]) {
    const script = pairingScript({ ...data, host: '2001:db8::5' }, windows);
    expect(script).toContain('2001:db8::5');
    expect(script).toContain("'dev'");
    expect(script).toContain('2222');
    expect(script).toContain('id_yispace_ed25519');
    expect(script).not.toContain('id_ed25519');
    expect(script).toContain('ssh-keygen -t ed25519');
    expect(script).toContain('$SSH_KEY.pub');
    expect(script).toContain('authorized_keys');
    expect(script).toContain('StrictHostKeyChecking=ask');
    expect(script).toContain('StrictHostKeyChecking=yes');
    expect(script).toContain('PasswordAuthentication=no');
    expect(script).toContain('BatchMode=yes');
    expect(script).toContain('Permission denied (password)');
    expect(script).toContain('PubkeyAuthentication yes');
    expect(script).toContain('ssh-agent');
    for (const invalid of [
      { host: '-x' },
      { host: 'x; exit' },
      { username: "dev'" },
      { username: '' },
      { port: 0 },
      { port: 1.5 },
    ])
      expect(pairingScript({ ...data, ...invalid }, windows)).toBe('');
  }
});

test('config applies global defaults without treating wildcard or Match blocks as hosts', async () => {
  writeFileSync(
    join(folder, 'config'),
    [
      'User dev',
      'Host one two',
      ' User ignored',
      'Host *',
      ' Port 2200',
      'Match all',
      ' HostName ignored',
    ].join('\n'),
  );
  const { profiles } = await discoverSsh();
  expect(profiles.map((item) => [item.host, item.port, item.username])).toEqual([
    ['one', 2200, 'dev'],
    ['two', 2200, 'dev'],
  ]);
});

test('profile updates, sanitization and deletion never store passwords or key contents', async () => {
  const saved = (await sshCall(store, 'ssh.save', data)) as SshServer;
  await expect(sshCall(store, 'ssh.save', { ...data, password: 'forbidden' })).rejects.toThrow();
  await expect(sshCall(store, 'ssh.save', { ...data, privateKey: 'forbidden' })).rejects.toThrow();
  await expect(sshCall(store, 'ssh.save', data)).rejects.toThrow('名称已存在');
  expect(cleanSshServers([{ ...saved, password: 'forbidden' }])).toEqual([saved]);
  const edited = { ...saved, name: '更新', avatar: 'database' };
  await sshCall(store, 'ssh.save', edited);
  expect(store.state.settings.sshServers).toEqual([edited]);
  expect(JSON.stringify(store.state)).not.toContain('fixture-not-a-key');
  await sshCall(store, 'ssh.delete', saved.id);
  expect(store.state.settings.sshServers).toEqual([]);
  expect(() => shellLaunch(store, { kind: 'ssh', serverId: saved.id })).toThrow('已删除');
  expect((await discoverSsh()).keys).toContain(data.identity);
  for (const method of ['ssh.discover', 'ssh.save', 'ssh.delete', 'ssh.test', 'ssh.setIdleTimeout'])
    expect(remoteCallDenial(method, {})).toBeTruthy();
});

test('idle timeout is a global setting independent of SSH profiles', async () => {
  await sshCall(store, 'ssh.setIdleTimeout', 45);
  const saved = (await sshCall(store, 'ssh.save', data)) as SshServer;
  expect(store.state.settings.sshIdleTimeoutMinutes).toBe(45);
  expect(cleanSshServers([{ ...saved, idleTimeoutMinutes: 10 }])).toEqual([saved]);
  await expect(sshCall(store, 'ssh.save', { ...saved, idleTimeoutMinutes: 10 })).rejects.toThrow();
  for (const minutes of [1, 10080, 0]) {
    await sshCall(store, 'ssh.setIdleTimeout', minutes);
    expect(store.state.settings.sshIdleTimeoutMinutes).toBe(minutes);
    expect(store.state.settings.sshServers).toEqual([saved]);
  }
  for (const minutes of [-1, 1.5, 10081, '0'])
    await expect(sshCall(store, 'ssh.setIdleTimeout', minutes)).rejects.toThrow('空闲时长');
  expect(store.state.settings.sshIdleTimeoutMinutes).toBe(0);
});

test('rejects options, invalid destinations, traversal, public keys and nonexistent identities', () => {
  for (const invalid of [
    { host: '-p' },
    { host: 'host;exit' },
    { username: '-o' },
    { port: 65536 },
    { identity: '../id' },
    { identity: '..\\key' },
    { identity: 'id_test.pub' },
    { identity: 'absent' },
    { directory: 'relative' },
    { directory: '/a\nb' },
  ])
    expect(() => sshArguments({ ...data, ...invalid })).toThrow();
  expect(sshArguments({ ...data, host: '2001:db8::1' }).at(-1)).toBe('2001:db8::1');
});

test('probe, PTY and remote ACP share strict public-key authentication and safe argv', async () => {
  const server = (await sshCall(store, 'ssh.save', { ...data, directory: "/srv/app's files" })) as SshServer;
  vi.mocked(runFile).mockResolvedValue({ code: 0, stdout: "/srv/app's files\n", stderr: '' });
  await sshCall(store, 'ssh.test', data);
  const shell = shellLaunch(store, { kind: 'ssh', serverId: server.id });
  const acp = await sshAcpLaunch(server, { engine: 'codex' } as TerminalRecord);
  expect(shell.args[0]).toBe('-tt');
  expect(acp.args[0]).toBe('-T');
  for (const args of [shell.args, acp.args])
    expect(args).toEqual(expect.arrayContaining(['ServerAliveInterval=30', 'ServerAliveCountMax=3']));
  expect(acp.cwd).toBe(server.directory);
  expect(acp.args.at(-1)).toBe("cd '/srv/app'\\''s files' && exec 'codex-acp'");
  for (const args of [shell.args, acp.args, ...vi.mocked(runFile).mock.calls.map((call) => call[1])]) {
    expect(args).toEqual(
      expect.arrayContaining([
        '-F',
        'none',
        'PasswordAuthentication=no',
        'BatchMode=yes',
        'PreferredAuthentications=publickey',
        'KbdInteractiveAuthentication=no',
        'StrictHostKeyChecking=yes',
        'IdentitiesOnly=yes',
        'ForwardAgent=no',
        join(folder, data.identity),
      ]),
    );
  }
  if (process.platform === 'win32')
    expect(shellLaunch(store, { kind: 'powershell' }).args).toEqual(['-NoLogo']);
  vi.mocked(runFile).mockResolvedValue({
    code: 255,
    stdout: '',
    stderr: 'Bad permissions. Permission denied.',
  });
  await expect(sshCall(store, 'ssh.test', data)).rejects.toThrow('权限过宽');
  vi.mocked(runFile).mockResolvedValue({ code: 255, stdout: '', stderr: 'Host key verification failed.' });
  await expect(sshCall(store, 'ssh.test', data)).rejects.toThrow('指纹');
});

test('chat and desktop ACP disclose only selected host metadata, never private file contents', async () => {
  const saved = (await sshCall(store, 'ssh.save', data)) as SshServer;
  const capabilities = new Capabilities(store, {
    runtime: () => ({ pluginTools: [] }),
  } as unknown as Plugins);
  const id = 'ssh:' + saved.id;
  for (const context of [{ conversationId: 'chat' }, { terminalId: 'acp' }]) {
    expect(await capabilities.authorize(context, [id])).toEqual([saved.name]);
    expect(capabilities.resolve(context, [], '', '').hints).not.toContain(saved.host);
    const { hints } = capabilities.resolve(context, [id], '', '');
    expect(hints).toContain('dev@example.org:2222');
    expect(hints).toContain('PasswordAuthentication=no');
    expect(hints).not.toContain('fixture-not-a-key');
  }
  await expect(capabilities.authorize({ terminalId: 'limited' }, [id])).rejects.toThrow();
  await sshCall(store, 'ssh.delete', saved.id);
  await expect(capabilities.authorize({ conversationId: 'chat' }, [id])).rejects.toThrow();
});
