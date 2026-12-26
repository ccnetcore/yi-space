import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

if (process.platform !== 'linux' || process.arch !== 'x64' || !process.versions.node.startsWith('24.'))
  throw new Error('Build the Linux host package on Linux x64 with Node.js 24');

const vendor = 'node_modules/@openai/codex-linux-x64/vendor';
const target = 'x86_64-unknown-linux-musl';
const adapter = 'node_modules/@agentclientprotocol/codex-acp/dist/index.js';
if (!readFileSync(adapter, 'utf8').includes('YISPACE_CHAT_ACP'))
  throw new Error('Missing YiSpace chat adapter patch. Run npm run postinstall before packaging.');

const output = resolve('.local/package');
mkdirSync(output, { recursive: true });
const staging = mkdtempSync(join(output, 'headless-build-'));
const name = 'yispace-headless-linux-x64';
const root = join(staging, name);
try {
  mkdirSync(root);
  for (const file of ['package.json', 'package-lock.json', 'THIRD_PARTY_NOTICES.md'])
    copyFileSync(file, join(root, file));
  execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: root,
    stdio: 'inherit',
  });
  execFileSync('npm', ['rebuild', 'node-pty', '--foreground-scripts'], { cwd: root, stdio: 'inherit' });
  execFileSync(
    process.execPath,
    [
      '-e',
      `
    const terminal = require('node-pty').spawn('/bin/sh', ['-c', 'printf PTY_OK']);
    let output = '';
    terminal.onData(data => { output += data; });
    terminal.onExit(({ exitCode }) => process.exit(exitCode === 0 && output.includes('PTY_OK') ? 0 : 1));
  `,
    ],
    { cwd: root, stdio: 'inherit', timeout: 10000 },
  );
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'yispace-headless',
        private: true,
        version,
        type: 'commonjs',
        main: 'dist/headless/headless.js',
        scripts: { start: 'node dist/headless/headless.js' },
      },
      null,
      2,
    ),
  );
  rmSync(join(root, 'package-lock.json'));
  for (const directory of ['dist/headless', 'assets/plugins', 'assets/licenses'])
    cpSync(directory, join(root, directory), { recursive: true });
  cpSync(vendor, join(root, 'codex'), { recursive: true });
  mkdirSync(join(root, 'codex-acp'));
  copyFileSync(adapter, join(root, 'codex-acp/index.mjs'));
  copyFileSync('node_modules/@agentclientprotocol/codex-acp/LICENSE', join(root, 'codex-acp/LICENSE'));
  copyFileSync('docs/linux-headless.md', join(root, 'README.md'));
  for (const file of ['yispace-headless', 'yispace', 'install.sh']) {
    const source = file === 'install.sh' ? 'scripts/install-linux.sh' : 'scripts/run-headless-linux.sh';
    writeFileSync(join(root, file), readFileSync(source, 'utf8').replaceAll('\r\n', '\n'));
    chmodSync(join(root, file), 0o755);
  }
  writeFileSync(join(root, 'node-version'), `${process.versions.node}\n`);
  const launcher = join(root, 'yispace-headless');
  const reported = execFileSync(join(root, 'yispace'), ['-v'], { encoding: 'utf8' }).trim();
  if (reported !== version) throw new Error('Linux CLI version mismatch');
  execFileSync('bash', ['-n', join(root, 'install.sh')]);
  execFileSync(join(root, 'codex', target, 'bin/codex'), ['--version'], { stdio: 'inherit' });
  execFileSync(launcher, ['--check-config'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, XDG_CONFIG_HOME: staging, YISPACE_CONFIG: '' },
  });
  const artifact = 'yispace-linux-x64';
  const archive = join(output, `${artifact}.tar.gz`);
  const metadata = ['--mode=u+rwX,go+rX,go-w', '--owner=0', '--group=0', '--numeric-owner'];
  execFileSync('tar', [...metadata, '-czf', archive, '-C', staging, name], { stdio: 'inherit' });
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(archive)) digest.update(chunk);
  const checksum = digest.digest('hex');
  writeFileSync(`${archive}.sha256`, `${checksum}  ${artifact}.tar.gz\n`);
  const installer = join(output, `${artifact}-install.sh`);
  const script = readFileSync(join(root, 'install.sh'), 'utf8');
  const marker = 'release_tag=\nrelease_sha256=\n';
  if (!script.includes(marker)) throw new Error('Missing Linux installer release metadata');
  writeFileSync(installer, script.replace(marker, `release_tag=v${version}\nrelease_sha256=${checksum}\n`));
  chmodSync(installer, 0o755);
  execFileSync('bash', ['-n', installer]);
  console.log(archive, `${archive}.sha256`, installer);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
