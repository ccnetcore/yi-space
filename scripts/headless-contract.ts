import assert from 'node:assert/strict';
import { execFile, fork, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { WebSocket, WebSocketServer } from 'ws';
import { CLIENT_VERSION } from '../src/shared/client-identity';
import { codexVendorPath, loadHeadlessConfig, setListenEnabled } from '../src/main/headless-config';
import { loadCredentialKey, safeStorage } from '../src/main/headless-platform';

const entry = resolve('dist/headless/headless.js');
const cli = resolve('dist/headless/headless-cli.js');
const root = mkdtempSync(join(tmpdir(), 'yispace-headless-'));
const configPath = join(root, 'host.yaml');
const dataDir = join(root, 'data');
const env: NodeJS.ProcessEnv = {
  ...process.env,
  XDG_CONFIG_HOME: root,
  YISPACE_DATA_DIR: dataDir,
  YISPACE_CONFIG: configPath,
  YISPACE_ADMIN_SOCKET:
    process.platform === 'win32'
      ? `\\\\.\\pipe\\yispace-test-${randomBytes(12).toString('hex')}`
      : join(root, 'control.sock'),
};
delete env.DISPLAY;
delete env.WAYLAND_DISPLAY;

function command(args: string[], input?: object | string) {
  return new Promise<string>((done, reject) => {
    const child = execFile(
      process.execPath,
      [cli, ...args],
      { env, cwd: root, timeout: 8000 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr || error.message));
        else done(stdout.trim());
      },
    );
    child.stdin!.end(typeof input === 'string' ? input : input ? JSON.stringify(input) : '');
  });
}

async function verifyWeb(keyFile: string) {
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/web/server' });
  await once(relay, 'listening');
  const address = relay.address();
  assert(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const secret = randomBytes(24).toString('hex');
  const setup = { origin, username: 'contract', invite: secret, password: `Test!${secret}` };
  const savedPath = join(dataDir, 'config', 'headless-web.json');
  const keys: string[] = [];
  const space = 'a'.repeat(24);
  const license = { status: 'active', expiresAt: Date.now() + 86400000, maxDevices: 3 };
  let publisher: WebSocket | undefined;
  relay.on('connection', (socket) => {
    socket.on('message', (data) => {
      const frame = JSON.parse(data.toString());
      if (frame.type !== 'publish') return;
      if (frame.invite === 'full')
        return socket.send(
          JSON.stringify({ type: 'denied', reason: 'device_limit', onlineDevices: 3, maxDevices: 3 }),
        );
      if (frame.invite !== secret) return socket.send(JSON.stringify({ type: 'denied' }));
      assert.equal(frame.username, setup.username);
      assert(frame.verifier && !frame.password);
      publisher = socket;
      keys.push(frame.key);
      socket.send(JSON.stringify({ type: 'ready', space, license }));
    });
  });
  try {
    writeFileSync(
      configPath,
      JSON.stringify({ hostName: 'contract', credentialKeyFile: keyFile, listen: { enabled: false } }),
    );
    await withHost([], async () => {
      await assert.rejects(command(['login', '--reuse']), /没有可复用/);
      await assert.rejects(command(['login', '--stdin'], '  '), /API Key/);
      const login = await command(['login', '--stdin'], secret + '\n');
      assert(!login.includes(secret));
      assert.equal(JSON.parse(login).configured, true);
      await assert.rejects(command(['web', 'setup', '--stdin'], { ...setup, invite: 'bad' }), /拒绝连接/);
      await assert.rejects(
        command(['web', 'setup', '--stdin'], { ...setup, invite: 'full' }),
        /最大在线主机数量（3\/3）/,
      );
      assert(!existsSync(savedPath));
      const online = JSON.parse(await command(['web', 'setup', '--stdin'], setup));
      assert.equal(online.status, 'online');
      const webStatus = JSON.parse(await command(['web', 'status']));
      assert.deepEqual(webStatus.license, license);
      assert.equal(webStatus.validUntil, new Date(license.expiresAt).toISOString());
      assert.equal(online.workAccess, false);
      assert.equal(online.password, undefined);
      assert.equal(await command(['web', 'url']), `${origin}/web/user/${space}/`);
      assert(publisher);
      const response = await exchange(publisher, {
        type: 'req',
        id: 'chats',
        action: { method: 'chat.list' },
      });
      assert.equal(response.type, 'res');
      assert.equal(response.id, 'chats');
      assert.equal(response.ok, true);
      assert.equal(response.result.hostName, 'contract');
      assert(Array.isArray(response.result.chats));
      assert.equal(JSON.parse(await command(['web', 'work', 'enable'])).workAccess, true);
      const changed = JSON.parse(await command(['web', 'password']));
      assert(changed.password && changed.password !== setup.password);
      const saved = readFileSync(savedPath, 'utf8');
      for (const value of [changed.password, secret, keys[0]]) assert(!saved.includes(value));
      if (process.platform !== 'win32') assert.equal(statSync(savedPath).mode & 0o777, 0o600);
    });
    await withHost([], async () => {
      const status = JSON.parse(await command(['status', '--json']));
      assert.equal(status.ws.enabled, false);
      assert.equal(status.web.status, 'online');
      assert.equal(JSON.parse(await command(['login', 'status'])).configured, true);
      assert.equal(JSON.parse(await command(['login', '--reuse'])).configured, true);
      assert.equal(status.web.workAccess, true);
      assert.equal(new Set(keys).size, 1);
      assert(!JSON.stringify(status).includes(secret));
      assert.equal(JSON.parse(await command(['web', 'work', 'disable'])).workAccess, false);
      assert.equal(JSON.parse(await command(['web', 'disable'])).status, 'stopped');
    });
    writeFileSync(
      configPath,
      JSON.stringify({ credentialKeyFile: keyFile, listen: { enabled: true, port: await unusedPort() } }),
    );
    await withHost([], async () => {
      assert.equal(JSON.parse(await command(['web', 'status'])).enabled, false);
      await command(['web', 'enable']);
      assert.equal(JSON.parse(await command(['web', 'status'])).status, 'online');
      assert(publisher);
      const disconnected = once(publisher, 'close');
      publisher.send(
        JSON.stringify({ type: 'license', license: { status: 'expired', expiresAt: Date.now() } }),
      );
      await disconnected;
      const expired = JSON.parse(await command(['web', 'status']));
      assert.equal(expired.enabled, false);
      assert.equal(expired.status, 'expired');
      assert.match(expired.error, /YiSpace Web授权码已到期/);
      assert.equal(JSON.parse(await command(['ws', 'status'])).enabled, true);
      await command(['web', 'forget']);
      assert(!existsSync(savedPath));
    });
  } finally {
    for (const client of relay.clients) client.terminate();
    relay.close();
    await once(relay, 'close');
  }
}

async function unusedPort() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert(address && typeof address === 'object');
  probe.close();
  await once(probe, 'close');
  return address.port;
}

async function withHost(
  args: string[],
  inspect: (ready: { listen: false | { host: string; port: number }; pairingFile?: string }) => Promise<void>,
) {
  const child = fork(entry, args, { silent: true, env, execArgv: [], cwd: root });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 30000);
  const exited = once(child, 'exit');
  let errors = '';
  child.stderr!.on('data', (data) => {
    errors += data;
  });
  const lines = createInterface({ input: child.stdout! });
  try {
    const [line] = await Promise.race([
      once(lines, 'line'),
      exited.then(() => {
        throw new Error(`Host exited before ready: ${errors}`);
      }),
    ]);
    const ready = JSON.parse(line);
    assert.equal(ready.event, 'headless.ready');
    assert.equal(ready.dataDir, dataDir);
    assert.equal(ready.code, undefined);
    await inspect(ready);
  } finally {
    lines.close();
    if (child.connected) {
      if (process.platform === 'win32') child.disconnect();
      else child.kill('SIGTERM');
    }
    const [code] = await exited;
    clearTimeout(timeout);
    assert.equal(code, 0, errors);
  }
}

async function exchange(socket: WebSocket, frame: object) {
  const reply = once(socket, 'message', { signal: AbortSignal.timeout(5000) });
  socket.send(JSON.stringify({ v: 1, ...frame }));
  const [message] = await reply;
  return JSON.parse(message.toString());
}

async function run() {
  assert.equal(await command(['-v']), CLIENT_VERSION);
  assert.equal(
    spawnSync(process.execPath, [entry, '--version'], { env, encoding: 'utf8' }).stdout.trim(),
    CLIENT_VERSION,
  );
  assert.match(await command(['--help']), /update --file/);
  await assert.rejects(command(['update']), /--file/);
  await assert.rejects(command(['pair']), /管理接口未运行/);
  assert(!existsSync(dataDir));
  const defaults = loadHeadlessConfig([], { XDG_CONFIG_HOME: root });
  assert.equal(defaults.config.listen.enabled, false);
  assert.equal(defaults.config.listen.host, '127.0.0.1');
  writeFileSync(configPath, 'hostName: test\n');
  assert(setListenEnabled(configPath, true));
  assert.equal(loadHeadlessConfig([], env).config.listen.enabled, true);
  writeFileSync(configPath, 'listen: { enabled: false, port: 12345, allowedIps: [127.0.0.1] } # keep\n');
  assert(setListenEnabled(configPath, true));
  assert(!setListenEnabled(configPath, true));
  assert(setListenEnabled(configPath, false));
  assert.match(readFileSync(configPath, 'utf8'), /# keep/);
  assert.deepEqual(loadHeadlessConfig([], env).config.listen, {
    host: '127.0.0.1',
    enabled: false,
    port: 12345,
    allowedIps: ['127.0.0.1'],
  });
  writeFileSync(configPath, 'listen: { host: 0.0.0.0 }');
  assert.equal(loadHeadlessConfig([], env).config.listen.host, '0.0.0.0');
  assert.throws(() => loadHeadlessConfig(['--pair'], { XDG_CONFIG_HOME: root }), /listen.enabled/);
  assert.throws(() => loadHeadlessConfig(['--config', join(root, 'missing')], env), /ENOENT/);
  assert.throws(() => loadHeadlessConfig(['--unknown'], env));
  assert.throws(() => loadHeadlessConfig(['--config=a', '--config=b'], env));
  for (const yaml of [
    'unknown: true',
    'listen: { extra: true }',
    'listen: { enabled: "false" }',
    'listen: { port: 0 }',
    'listen: { host: example.invalid }',
    'listen: { allowedIps: [] }',
    'listen: { allowedIps: [example.invalid] }',
    'listen: {}\nlisten: {}',
    '---\n{}\n---\n{}',
  ]) {
    writeFileSync(configPath, yaml);
    assert.throws(() => loadHeadlessConfig([], env), /Invalid/);
    assert.throws(() => setListenEnabled(configPath, true));
    assert.equal(readFileSync(configPath, 'utf8'), yaml);
  }
  const override = join(root, 'cli.yaml');
  writeFileSync(override, 'hostName: cli\n');
  const check = spawnSync(process.execPath, [entry, '--config', override, '--check-config'], {
    env,
    encoding: 'utf8',
  });
  assert.equal(check.status, 0, check.stderr);
  assert.equal(JSON.parse(check.stdout).hostName, 'cli');
  assert(!existsSync(dataDir));
  for (const [arch, target] of [
    ['x64', 'x86_64'],
    ['arm64', 'aarch64'],
  ]) {
    assert.equal(
      codexVendorPath(root, 'linux', arch),
      join(
        root,
        'node_modules',
        '@openai',
        `codex-linux-${arch}`,
        'vendor',
        `${target}-unknown-linux-musl`,
        'bin',
        'codex',
      ),
    );
  }
  assert.throws(() => codexVendorPath(root, 'linux', 'ia32'), /Unsupported/);
  assert.equal(safeStorage.isEncryptionAvailable(), false);
  assert.throws(() => safeStorage.encryptString('test'), /credentialKeyFile/);
  const keyFile = join(root, 'key');
  writeFileSync(keyFile, 'short', { mode: 0o600 });
  assert.throws(() => loadCredentialKey(keyFile), /32 raw bytes/);
  writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
  loadCredentialKey(keyFile);
  const encrypted = safeStorage.encryptString('test');
  assert.equal(safeStorage.decryptString(encrypted), 'test');
  encrypted[encrypted.length - 1] ^= 1;
  assert.throws(() => safeStorage.decryptString(encrypted));

  const port = await unusedPort();
  writeFileSync(configPath, `listen: { port: ${port} }`);
  await withHost([], async (ready) => {
    assert.equal(ready.listen, false);
    await assert.rejects(command(['pair']), /WS 未开启/);
    await assert.rejects(
      command(['web', 'setup', '--stdin'], {
        origin: 'https://example.invalid',
        username: 'demo',
        invite: 'invalid',
      }),
      /credentialKeyFile/,
    );
    assert(existsSync(join(dataDir, 'config', 'yispace.sqlite')));
    const probe = createServer();
    probe.listen(port, '127.0.0.1');
    await once(probe, 'listening');
    probe.close();
  });
  await verifyWeb(keyFile);
  rmSync(join(dataDir, 'config', 'credentials.bin'));
  writeFileSync(configPath, `hostName: contract\nlisten: { enabled: true, port: ${port} }`);
  const busy = createServer();
  busy.listen(port, '127.0.0.1');
  await once(busy, 'listening');
  try {
    const conflict = spawnSync(process.execPath, [entry], { env, encoding: 'utf8', timeout: 10000 });
    assert.equal(conflict.status, 1, conflict.stderr);
    assert.match(conflict.stderr, /EADDRINUSE/);
    assert(!conflict.stdout.includes('headless.ready'));
  } finally {
    busy.close();
    await once(busy, 'close');
  }
  let token: string | undefined;
  let hostId: string | undefined;
  writeFileSync(configPath, `listen: { enabled: true, port: ${port}, allowedIps: [192.0.2.1] }`);
  await withHost([], async () => {
    const denied = new WebSocket(`ws://127.0.0.1:${port}/yispace/ws`, { handshakeTimeout: 3000 });
    await assert.rejects(once(denied, 'open'), /ECONNRESET|socket hang up/);
  });
  writeFileSync(
    configPath,
    `hostName: contract\nlisten: { enabled: true, port: ${port}, allowedIps: [127.0.0.1] }`,
  );
  for (const pairing of [true, false]) {
    await withHost(pairing ? ['--pair'] : [], async (ready) => {
      assert(ready.listen && ready.listen.port === port);
      assert.equal(ready.listen.host, '127.0.0.1');
      assert.equal(!!ready.pairingFile, pairing);
      if (ready.pairingFile && process.platform !== 'win32')
        assert.equal(statSync(ready.pairingFile).mode & 0o777, 0o600);
      if (pairing) {
        const first = JSON.parse(readFileSync(ready.pairingFile!, 'utf8'));
        const next = JSON.parse(await command(['pair']));
        assert.notEqual(first.code, next.code);
        assert.equal(JSON.parse(await command(['pair', 'status'])).expiresAt, next.expiresAt);
        assert(!JSON.stringify(await command(['status', '--json'])).includes(next.code));
        assert.equal(JSON.parse(await command(['pair', 'cancel'])).active, false);
        assert(!existsSync(ready.pairingFile!));
        const invalid = new WebSocket(`ws://127.0.0.1:${port}/yispace/ws`);
        await once(invalid, 'open');
        try {
          const denied = await exchange(invalid, {
            type: 'hello',
            auth: { mode: 'pair', pairingCode: next.code },
            client: { deviceId: 'cancelled', deviceName: 'client', platform: 'cli', appVersion: '1' },
            capabilities: ['rpc.v1'],
            subscriptions: [],
          });
          assert.equal(denied.error.code, 'PAIR_CODE_INVALID');
        } finally {
          invalid.close();
        }
        const issued = JSON.parse(await command(['pair']));
        assert.deepEqual(issued, JSON.parse(readFileSync(ready.pairingFile!, 'utf8')));
      }
      const socket = new WebSocket(`ws://127.0.0.1:${port}/yispace/ws`);
      await once(socket, 'open');
      try {
        const auth = pairing
          ? { mode: 'pair', pairingCode: JSON.parse(readFileSync(ready.pairingFile!, 'utf8')).code }
          : { mode: 'token', deviceToken: token };
        const welcome = await exchange(socket, {
          type: 'hello',
          auth,
          client: { deviceId: 'contract', deviceName: 'client', platform: 'cli', appVersion: '1' },
          capabilities: ['rpc.v1'],
          subscriptions: [],
        });
        assert.equal(welcome.ok, true, JSON.stringify(welcome.error));
        assert.equal(welcome.host.hostName, 'contract');
        if (pairing) {
          assert.match(auth.pairingCode, /^[A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4}){4}$/);
          token = welcome.deviceToken;
          hostId = welcome.host.hostId;
          assert(
            token && !readFileSync(join(dataDir, 'config', 'headless-devices.json'), 'utf8').includes(token),
          );
          assert(!existsSync(ready.pairingFile!));
          assert.equal(JSON.parse(await command(['pair', 'status'])).active, false);
        } else {
          assert.equal(welcome.host.hostId, hostId);
          assert.equal(welcome.deviceToken, undefined);
        }
        const update = await exchange(socket, { type: 'req', id: 'update', method: 'update.check' });
        assert.equal(update.ok, false);
        assert.match(update.error.message, /桌面界面/);
        const snapshot = await exchange(socket, { type: 'req', id: 'snapshot', method: 'snapshot' });
        assert.equal(snapshot.ok, true);
        assert.equal(snapshot.result.dataRoot, dataDir);
        assert.equal(snapshot.result.appVersion, welcome.host.appVersion);
        assert(Array.isArray(snapshot.result.agents));
        const devices = JSON.parse(await command(['devices']));
        assert.equal(devices[0].id, 'contract');
        assert.equal(devices[0].online, true);
        assert.equal(devices[0].tokenHash, undefined);
        if (!pairing) {
          const closed = once(socket, 'close');
          await command(['devices', 'revoke', 'contract']);
          assert.equal((await closed)[0], 4003);
          assert.deepEqual(JSON.parse(await command(['devices'])), []);
        }
        if (process.platform === 'linux' && pairing) {
          const tools = await exchange(socket, { type: 'req', id: 'tools', method: 'tools.inspect' });
          assert.equal(tools.result.windows, false);
          assert(tools.result.posixShell && tools.result.codex && tools.result.adapter);
          const check = await exchange(socket, {
            type: 'req',
            id: 'check',
            method: 'terminal.acp.check',
            params: 'codex',
          });
          assert(check.result.cli && check.result.adapter);
        }
      } finally {
        socket.close();
      }
    });
  }
  console.log(
    'Passed: headless CLI, offline config, Web setup/restore/permissions/expiry, YSRP pairing/cancel/restart/revoke, snapshot.',
  );
}

void run()
  .finally(() => rmSync(root, { recursive: true, force: true }))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
