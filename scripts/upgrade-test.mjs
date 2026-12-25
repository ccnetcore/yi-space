/** Actual local NSIS upgrade, isolated product identity and data. Never a production update claim. */
import { launchTestElectron } from '../tests/e2e/launch-electron.ts';
import { generate } from 'selfsigned';
import { createServer } from 'node:https';
import { spawn } from 'node:child_process';
import { createReadStream, readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { resolve, join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { CodexRuntime } from '../dist-test/codex-runtime.cjs';

const root = resolve('.local/升级 验证');
mkdirSync(root, { recursive: true });
const oldDir = join(root, 'old');
const newDir = join(root, 'new');
const oldInstallDir = join(root, '安装 YiSpaceUpgradeTest');
const installDir = join(process.env.ProgramW6432 ?? process.env.ProgramFiles, 'YiSpaceUpgradeTest');
const dataDir = join(root, '用户 数据');
const fixtureEntry = 'upgrade-fixture.cjs';
const fixtureGuid = 'b65a17f7-fc7f-5e69-942c-7e2969a7a39f';
const env = { ...process.env, YISPACE_DATA_DIR: dataDir };
delete env.ELECTRON_RUN_AS_NODE;
function run(executable, args, extra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: 'pipe', windowsHide: true, env, ...extra });
    let output = '';
    child.stdout?.on('data', (data) => {
      output += data.toString();
      if (output.length > 12000) output = output.slice(-12000);
    });
    child.stderr?.on('data', (data) => {
      output += data.toString();
    });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve(output) : reject(new Error(`${basename(executable)} exited ${code}\n${output}`)),
    );
  });
}
async function build(version, destination) {
  const installer = join(destination, `YiSpace-${version}-x64-setup.exe`);
  if (process.argv.includes('--reuse') && existsSync(installer)) return installer;
  console.log(`Building isolated upgrade fixture ${version}`);
  // Explorer can relaunch the updated app without inheriting the test runner's environment.
  // Keep every fixture launch on test data and leave the production URL handler with its current owner.
  writeFileSync(join(root, fixtureEntry), [
    "const { app } = require('electron');",
    `process.env.YISPACE_DATA_DIR = ${JSON.stringify(dataDir)};`,
    'app.setAsDefaultProtocolClient = () => false;',
    "if (process.argv.includes('--updated')) app.quit();",
    "else require('./dist/main/index.js');",
  ].join('\n'));
  const { build: config } = JSON.parse(readFileSync('package.json', 'utf8'));
  const fixtureConfig = join(root, 'fixture-builder.json');
  writeFileSync(fixtureConfig, JSON.stringify({
    ...config, protocols: [], files: [...config.files, { from: root, to: '.', filter: [fixtureEntry] }],
  }));
  await run(process.execPath, [
    'node_modules/electron-builder/out/cli/cli.js',
    '--win',
    'nsis',
    '--x64',
    '--publish',
    'never',
    `--config=${fixtureConfig}`,
    `--config.extraMetadata.main=${fixtureEntry}`,
    `--config.extraMetadata.version=${version}`,
    '--config.extraMetadata.name=yispace-upgrade-fixture',
    '--config.appId=cn.yispace.upgrade-fixture',
    `--config.nsis.guid=${fixtureGuid}`,
    `--config.nsis.perMachine=${destination === newDir}`,
    '--config.productName=YiSpaceUpgradeTest',
    '--config.nsis.shortcutName=YiSpaceUpgradeTest',
    `--config.nsis.uninstallDisplayName=YiSpaceUpgradeTest ${version}`,
    `--config.directories.output=${destination}`,
    '--config.nsis.createDesktopShortcut=false',
    '--config.nsis.createStartMenuShortcut=false',
  ]);
  return installer;
}
const waitFor = async (predicate, timeout = 60000) => {
  const at = Date.now();
  while (!(await predicate())) {
    if (Date.now() - at > timeout) throw new Error('Upgrade fixture timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
};
let application;
let server;
let runtime;
let installedFixture = false;
try {
  if ([oldInstallDir, installDir].some(dir => existsSync(join(dir, 'YiSpaceUpgradeTest.exe'))))
    throw new Error('An upgrade fixture is still installed. Remove YiSpaceUpgradeTest before running again.');
  const oldInstaller = await build('0.0.9', oldDir);
  const newInstaller = await build('0.1.0', newDir);
  const certificate = generate([{ name: 'commonName', value: 'localhost' }], {
    keySize: 2048,
    algorithm: 'sha256',
    days: 1,
    extensions: [
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
        ],
      },
    ],
  });
  let broken = false;
  let corrupt = false;
  let requests = 0;
  const manifest = readFileSync(join(newDir, 'latest.yml'), 'utf8');
  if (!/^\s+isAdminRightsRequired:\s+true\s*$/m.test(manifest))
    throw new Error('The machine-wide fixture must advertise elevation to the old updater');
  server = createServer({ key: certificate.private, cert: certificate.cert }, (req, res) => {
    requests++;
    const path = decodeURIComponent(new URL(req.url, 'https://localhost').pathname);
    if (broken) {
      res.writeHead(503);
      res.end('fixture unavailable');
      return;
    }
    if (path.endsWith('/releases.atom')) {
      res.setHeader('Content-Type', 'application/atom+xml');
      res.end(
        '<feed><entry><title>Upgrade fixture</title><link href="https://github.com/ccnetcore/yi-space/releases/tag/v0.1.0"/><content>Isolated upgrade fixture.</content></entry></feed>',
      );
      return;
    }
    if (path.endsWith('/releases/latest')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ tag_name: 'v0.1.0' }));
      return;
    }
    if (basename(path) === 'latest.yml') {
      res.setHeader('Content-Type', 'text/yaml');
      res.end(
        corrupt
          ? manifest.replace(/sha512: .*/g, `sha512: ${Buffer.alloc(64).toString('base64')}`)
          : manifest,
      );
      return;
    }
    const file = join(newDir, basename(path));
    if (!existsSync(file)) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader('Content-Length', statSync(file).size);
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `https://127.0.0.1:${server.address().port}`;
  console.log('Installing old fixture in Chinese + space path');
  // NSIS requires /D last and unquoted in its raw command line. The validated test directory has no quotes.
  if (oldInstallDir.includes('"')) throw new Error('Invalid fixture path');
  await run(oldInstaller, ['/S', '/currentuser', `/D=${oldInstallDir}`], { windowsVerbatimArguments: true });
  installedFixture = true;
  const oldExe = join(oldInstallDir, 'YiSpaceUpgradeTest.exe');
  const exe = join(installDir, 'YiSpaceUpgradeTest.exe');
  await waitFor(() => existsSync(oldExe));
  application = await launchTestElectron({ executablePath: oldExe, args: ['--ignore-certificate-errors'], env });
  let page = await application.firstWindow();
  await page.waitForSelector('.onboarding, .app-shell');
  const call = (method, input) =>
    page.evaluate(({ method, input }) => window.yispace.call(method, input), { method, input });
  let snapshot = await call('snapshot');
  if (snapshot.appVersion !== '0.0.9' || snapshot.dataRoot !== dataDir)
    throw new Error('Old fixture version or isolated data path is incorrect');
  await call('data.clear', { confirmation: '清除 YiSpace 本地记录' });
  await call('onboard.skip');
  const agent = await call('agent.save', {
    name: '升级保留联系人',
    avatar: '🌿',
    description: 'upgrade fixture',
    personality: '保留此记录',
    model: '',
    workspace: '',
    memoryEnabled: true,
  });
  const conversation = await call('conversation.direct', agent.id);
  const memory = await call('memory.save', {
    agentId: agent.id,
    conversationId: conversation.id,
    text: '升级应保留这条记忆',
    source: 'upgrade fixture',
    enabled: true,
  });
  const keyProbe = await application.evaluate(({ safeStorage }) =>
    Array.from(safeStorage.encryptString('test-key-for-same-Windows-account')));
  writeFileSync(join(agent.workspace, '用户工作.txt'), 'must survive upgrade');
  // Redirect only this isolated fixture's GitHub requests. Production has no source override.
  await application.evaluate(({ app }, { fixtureUrl, oldDirectory }) => {
    // Released per-user clients pass /D=<old directory> to the new NSIS installer.
    const requireFromApp = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json');
    requireFromApp('electron-updater').autoUpdater.installDirectory = oldDirectory;
    const { getNetSession } = requireFromApp('electron-updater/out/electronHttpExecutor');
    getNetSession().webRequest.onBeforeRequest(
      { urls: ['https://github.com/ccnetcore/yi-space/*'] },
      (details, callback) => {
        const request = new URL(details.url);
        callback({ redirectURL: `${fixtureUrl}${request.pathname}${request.search}` });
      },
    );
  }, { fixtureUrl: url, oldDirectory: oldInstallDir });
  await waitFor(async () => (await call('snapshot')).update.status !== 'checking');
  await call('update.source', 'github');
  broken = true;
  let downloadFailure = false;
  try {
    const result = await call('update.check');
    downloadFailure = result.status === 'error';
  } catch {
    downloadFailure = true;
  }
  if (!downloadFailure || !requests || !(await call('snapshot')).agents.some(entry => entry.id === agent.id))
    throw new Error('Unavailable source broke the old application');
  broken = false;
  corrupt = true;
  await call('update.check');
  let checksumRejected = false;
  try {
    const result = await call('update.download');
    checksumRejected = result.status === 'error';
  } catch {
    checksumRejected = true;
  }
  if (!checksumRejected) throw new Error('Corrupt SHA512 metadata was not rejected');
  corrupt = false;
  await call('update.check');
  await call('update.download');
  snapshot = await call('snapshot');
  if (snapshot.update.status !== 'downloaded') throw new Error('Update did not download and validate');
  console.log('HTTPS download + SHA512 passed; installing update through actual updater');
  // Prevent the updater's new process from competing for Playwright's debug port; relaunch below after replacement.
  await call('update.install');
  // NSIS writes the uninstaller after all application files have been extracted.
  await waitFor(() => existsSync(exe) && existsSync(join(installDir, 'Uninstall YiSpaceUpgradeTest.exe')) &&
    !existsSync(oldExe), 120000);
  await application.close().catch(() => {});
  application = undefined;
  application = await launchTestElectron({ executablePath: exe, args: ['--ignore-certificate-errors'], env });
  page = await application.firstWindow();
  await page.waitForSelector('.onboarding, .app-shell');
  snapshot = await call('snapshot');
  await run('reg.exe', ['query', 'HKLM\\Software\\' + fixtureGuid, '/f', installDir, '/d', '/e', '/reg:64']);
  const recoveredKey = await application.evaluate(({ safeStorage }, bytes) =>
    safeStorage.decryptString(Buffer.from(bytes)), keyProbe);
  if (
    snapshot.appVersion !== '0.1.0' ||
    snapshot.dataRoot !== dataDir || recoveredKey !== 'test-key-for-same-Windows-account' ||
    !snapshot.agents.some(entry => entry.id === agent.id) ||
    !snapshot.conversations.some(entry => entry.id === conversation.id) ||
    !snapshot.memories.some(entry => entry.id === memory.id && entry.text === memory.text) ||
    readFileSync(join(agent.workspace, '用户工作.txt'), 'utf8') !== 'must survive upgrade'
  )
    throw new Error('Version/data preservation check failed');
  runtime = new CodexRuntime({
    executable: join(installDir, 'resources/codex/x86_64-pc-windows-msvc/bin/codex.exe'),
    home: join(root, '打包 运行时'),
    cwd: join(root, '打包 工作目录'),
    model: 'fixture',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: 'fixture-only',
    instructions: 'Do not request a model.',
  });
  await runtime.initialize();
  await runtime.close();
  runtime = undefined;
  const versions = await application.evaluate(() => process.versions);
  const report = {
    at: new Date().toISOString(),
    fixture: true,
    productionUpdateVerified: false,
    oldVersion: '0.0.9',
    newVersion: snapshot.appVersion,
    https: true,
    requests,
    checksumRejected,
    unavailableSourceHandled: downloadFailure,
    downloadAndInstall: true,
    machineInstallationRegistered: true,
    conversationPreserved: true,
    credentialDecryptsWithOriginalAccount: true,
    contactsPreserved: true,
    memoriesPreserved: true,
    workFilesPreserved: true,
    bundledRuntimeStarts: true,
    chineseAndSpaceInstallPath: true,
    versions,
    installerSha256: createHash('sha256').update(readFileSync(newInstaller)).digest('hex'),
  };
  mkdirSync('docs/verification', { recursive: true });
  writeFileSync('docs/verification/upgrade.json', JSON.stringify(report, null, 2));
  console.log(report);
  await call('app.quit');
  await application.close().catch(() => {});
  application = undefined;
} finally {
  await runtime?.close();
  await application?.close().catch(() => {});
  if (server) {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  if (installedFixture) {
    for (const dir of [installDir, oldInstallDir]) {
      const uninstaller = join(dir, 'Uninstall YiSpaceUpgradeTest.exe');
      if (existsSync(uninstaller)) {
        await run(uninstaller, ['/S', dir === installDir ? '/allusers' : '/currentuser']);
        // NSIS may hand off to an elevated copy and exit before that copy finishes.
        await waitFor(() => !existsSync(join(dir, 'YiSpaceUpgradeTest.exe')), 120000);
      }
    }
  }
}
