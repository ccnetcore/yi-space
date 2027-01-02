import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { generate } from 'selfsigned';
import { expect, it, vi } from 'vitest';
import { GitManager } from '../src/main/git-manager';
import { LocalTools } from '../src/main/local-tools';
import { Store } from '../src/main/store';
import type { GitRepository } from '../src/shared/workbench';

it('uses the right HTTPS account on the first push after A → B → A and surfaces rejection once', async () => {
  const cert = await generate([{ name: 'commonName', value: 'localhost' }], {
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: true },
      { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] },
    ],
  });
  const root = mkdtempSync(join(tmpdir(), 'yi-git-push-'));
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: root,
    USERPROFILE: root,
    GIT_CONFIG_GLOBAL: join(root, 'empty.gitconfig'),
    GIT_CONFIG_SYSTEM: join(root, 'fixture.gitconfig'),
    GIT_ALLOW_PROTOCOL: 'https',
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, windowsHide: true, encoding: 'utf8' }).trim();
  const attempts: string[] = [];
  let sharedAccount = false;
  let reject = false;
  const server = createServer({ key: cert.private, cert: cert.cert }, async (req, res) => {
    const match = /^\/(a|b)\.git\/(info\/refs\?service=git-receive-pack|git-receive-pack)$/.exec(
      req.url ?? '',
    );
    if (!match) return res.writeHead(404).end();
    const name = match[1];
    const auth = req.headers.authorization;
    const user = auth && Buffer.from(auth.slice(6), 'base64').toString().split(':')[0];
    if (user && req.method === 'GET') attempts.push(`${name}:${user}`);
    if (reject || user !== (sharedAccount ? 'shared' : `account-${name}`)) {
      return res
        .writeHead(401, { 'WWW-Authenticate': 'Basic realm="fixture"', 'Content-Type': 'text/plain' })
        .end('Failed to authenticate user');
    }
    const advertise = req.method === 'GET';
    res.setHeader('Content-Type', `application/x-git-receive-pack-${advertise ? 'advertisement' : 'result'}`);
    if (advertise) res.write('001f# service=git-receive-pack\n0000');
    const args = ['receive-pack', '--stateless-rpc', ...(advertise ? ['--advertise-refs'] : []), '.'];
    const cwd = join(root, `${name}.git`);
    res.end(execFileSync('git', args, { cwd, env, windowsHide: true, input: await buffer(req) }));
  });
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  vi.spyOn(tools, 'inspect').mockResolvedValue({
    windows: true,
    powershell: '',
    codex: '',
    npm: '',
    git: 'git',
  });
  vi.spyOn(tools, 'env').mockReturnValue(env);
  const manager = new GitManager(store, tools);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTPS fixture address');
    const host = `127.0.0.1:${address.port}`;
    const ca = join(root, 'ca.pem');
    writeFileSync(ca, cert.cert);
    git(root, 'config', '--file', env.GIT_CONFIG_SYSTEM, 'credential.helper', 'store --file="$HOME/shared"');
    git(
      root,
      'config',
      '--file',
      env.GIT_CONFIG_SYSTEM,
      'credential.https://other.invalid.useHttpPath',
      'true',
    );
    async function repository(name: string, remote: string) {
      const path = join(root, name);
      mkdirSync(path);
      git(root, 'init', '--quiet', '--bare', `${name}.git`);
      git(path, 'init', '--quiet', '-b', 'main');
      git(path, 'config', 'user.name', 'author');
      git(path, 'config', 'user.email', 'test@example.invalid');
      git(path, 'commit', '--allow-empty', '-m', name);
      if (process.platform === 'win32') git(path, 'config', 'http.sslBackend', 'openssl');
      git(path, 'config', 'http.sslCAInfo', ca);
      git(path, 'config', 'credential.helper', `store --file="$HOME/login-${name}"`);
      const login = `https://account-${name}:${randomUUID()}@${host}/${name}.git\n`;
      writeFileSync(join(root, `login-${name}`), login);
      git(path, 'remote', 'add', remote, `https://${host}/fetch-only.git`);
      git(path, 'remote', 'set-url', '--push', remote, `https://${host}/${name}.git`);
      const repo = (await manager.call('git.add', path)) as GitRepository;
      return (target?: string) => manager.call('git.action', { id: repo.id, action: 'push', remote: target });
    }
    const pushA = await repository('a', 'origin');
    const pushB = await repository('b', 'publish');
    git(join(root, 'b'), 'remote', 'add', 'origin', `https://${host}/a.git`);
    await pushA();
    await pushB('publish');
    await pushA();
    expect(attempts.splice(0)).toEqual(['a:account-a', 'b:account-b', 'a:account-a']);
    for (const name of ['a', 'b']) {
      const local = join(root, name);
      expect(git(join(root, `${name}.git`), 'rev-parse', 'main')).toBe(git(local, 'rev-parse', 'HEAD'));
      expect(git(local, 'config', '--local', '--name-only', '--list')).not.toContain('usehttppath');
    }
    reject = true;
    await expect(pushB()).rejects.toThrow(/Failed to authenticate user[\s\S]*Authentication failed/);
    expect(attempts.splice(0)).toEqual(['b:account-b']);

    reject = false;
    sharedAccount = true;
    writeFileSync(join(root, 'shared'), `https://shared:${randomUUID()}@${host}\n`);
    const local = join(root, 'a');
    git(local, 'config', `credential.https://${host}.useHttpPath`, 'false');
    await pushA();
    git(local, 'config', '--unset', `credential.https://${host}.useHttpPath`);
    git(local, 'config', 'credential.username', 'shared');
    await pushA();
    git(local, 'config', '--unset', 'credential.username');
    git(local, 'remote', 'set-url', '--push', 'origin', `https://shared@${host}/a.git`);
    await pushA();
    git(local, 'remote', 'set-url', '--push', 'origin', `https://${host}/a.git`);
    expect(attempts.splice(0)).toEqual(['a:shared', 'a:shared', 'a:shared']);
    for (const name of ['a', 'b']) git(join(root, name), 'config', '--unset', 'credential.helper');
    await pushA();
    await pushB();
    await pushA();
    expect(attempts.splice(0)).toEqual(['a:shared', 'b:shared', 'a:shared']);

    git(local, 'config', 'credential.helper', '');
    await expect(pushA()).rejects.toThrow(/terminal prompts disabled/);
    expect(attempts).toHaveLength(0);
    git(local, 'config', '--add', 'credential.helper', 'store --file="$HOME/shared"');
    await pushA();
    expect(attempts.splice(0)).toEqual(['a:shared']);
    git(local, 'config', '--unset-all', 'credential.helper');
    writeFileSync(env.GIT_CONFIG_SYSTEM, '');
    await expect(pushA()).rejects.toThrow(/terminal prompts disabled/);
    expect(attempts).toHaveLength(0);
    git(local, 'config', 'credential.helper', 'store --file="$HOME/empty"');
    git(local, 'config', '--add', 'credential.helper', 'store --file="$HOME/shared"');
    await pushA();
    expect(attempts.splice(0)).toEqual(['a:shared']);

    git(local, 'remote', 'set-url', '--push', 'origin', 'git@fixture.invalid:a.git');
    const ssh =
      'local_ssh() { printf "%s\\n" "$@" > "$HOME/ssh-args"; git receive-pack "$HOME/a.git"; }; local_ssh';
    vi.mocked(tools.env).mockReturnValue({
      ...env,
      GIT_ALLOW_PROTOCOL: 'ssh',
      GIT_SSH_COMMAND: ssh,
      GIT_SSH_VARIANT: 'ssh',
    });
    await pushA();
    expect(readFileSync(join(root, 'ssh-args'), 'utf8')).toContain('git@fixture.invalid');
    expect(attempts).toHaveLength(0);
  } finally {
    server.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
