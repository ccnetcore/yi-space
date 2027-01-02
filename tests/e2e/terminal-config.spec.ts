import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, delimiter } from 'node:path';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';

test('quick configuration filters the catalog and round-trips local engine settings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace quick config '));
  const workspace = join(root, 'workspace');
  const bin = join(root, 'bin');
  mkdirSync(workspace);
  mkdirSync(bin);
  const engines = [
    { engine: 'codex', cli: 'codex', protocol: 'Responses', file: 'auth.json' },
    { engine: 'claudeCode', cli: 'claude', protocol: 'Messages', file: '.claude.json' },
    { engine: 'antigravity', cli: 'agy', protocol: 'GenerateContent', file: '.env' },
  ] as const;
  const store = new Store(join(root, 'data'));
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.settings.learning = { accepted: true };
    for (const { engine, cli } of engines) {
      writeFileSync(join(bin, cli + '.cmd'), '@echo off\r\necho fixture-cli 1.0.0\r\n');
      state.terminals.push({
        id: engine,
        name: '配置测试-' + engine,
        engine,
        workspace,
        extraArgs: '',
        createdAt: 1,
        updatedAt: 1,
        ...(engine === 'antigravity' && { acpModel: 'previous-model', acpModelExplicit: true }),
      });
    }
  });
  store.close();
  const catalog = engines.map(({ protocol }) => ({ modelApiType: protocol, modelId: 'fixture-' + protocol }));
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(
    bootstrap,
    `require('electron').app.setAsDefaultProtocolClient = () => false;
    global.fetch = async () => Response.json(${JSON.stringify(catalog)});
    const pty = require(${JSON.stringify(resolve('node_modules/node-pty'))});
    pty.spawn = (file, args, options) => {
      global.launchedModel = options.env.GEMINI_MODEL;
      let exit;
      return { onData() {}, onExit(listener) { exit = listener; }, kill() { exit({ exitCode: 0 }); }, resize() {}, write() {} };
    };
    require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        ![
          'PATH',
          'ELECTRON_RUN_AS_NODE',
          'CODEX_HOME',
          'CLAUDE_CONFIG_DIR',
          'GEMINI_HOME',
          'GOOGLE_GEMINI_BASE_URL',
          'GEMINI_API_KEY',
          'GEMINI_MODEL',
        ].includes(key.toUpperCase()),
    ),
  ) as Record<string, string>;
  const app = await launchTestElectron({
    args: [bootstrap],
    env: {
      ...env,
      Path: bin + delimiter + process.env.PATH,
      YISPACE_DATA_DIR: join(root, 'data'),
      CODEX_HOME: join(root, 'codex'),
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      GEMINI_HOME: join(root, 'gemini'),
    },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const group = page.locator('.project-toggle').first();
    if ((await group.getAttribute('aria-expanded')) === 'false') await group.click();
    for (const { engine, protocol, file } of engines) {
      await page
        .locator('.workbench-item')
        .filter({ hasText: '配置测试-' + engine })
        .click();
      if (engine === 'antigravity') {
        await expect
          .poll(async () => {
            const snapshot = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
            return snapshot.terminalProcesses.find((proc) => proc.id === engine)?.command;
          })
          .toContain('previous-model');
      }
      await page.getByRole('tab', { name: '配置文件' }).click();
      await expect(page.locator('.terminal-config-list')).toContainText(file);
      const open = page.getByRole('button', { name: '快捷配置' });
      await open.click();
      const dialog = page.getByRole('dialog', { name: /· 快捷配置/ });
      const url = dialog.getByLabel('Base URL');
      const key = dialog.getByLabel('API Key', { exact: true });
      const model = dialog.getByRole('combobox', { name: '模型 ID' });
      await expect(url).toHaveValue(engine === 'codex' ? 'https://yxai.chat/v1' : 'https://yxai.chat');
      await expect(key).toHaveAttribute('type', 'password');
      await url.fill('https://example.test/' + engine);
      await key.fill('fixture-only-' + engine);
      await model.fill('fixture-');
      await expect(page.getByRole('option', { name: /^fixture-/ })).toHaveCount(1);
      await page.getByRole('option', { name: 'fixture-' + protocol }).click();
      await dialog.getByRole('button', { name: '保存', exact: true }).click();
      if (engine === 'antigravity') {
        const launchedModel = () => app.evaluate(() => (globalThis as any).launchedModel);
        expect(await launchedModel()).toBeUndefined();
        await page.getByRole('button', { name: '立即重启' }).click();
        await expect.poll(launchedModel).toBe('fixture-' + protocol);
        const snapshot = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
        expect(snapshot.terminalProcesses.find((proc) => proc.id === engine)?.command).not.toContain(
          'previous-model',
        );
      } else {
        await page.getByRole('button', { name: '稍后生效' }).click();
      }
      await open.click();
      await expect(url).toHaveValue('https://example.test/' + engine);
      await expect(key).toHaveValue('fixture-only-' + engine);
      await expect(model).toHaveValue('fixture-' + protocol);
      await dialog.getByRole('button', { name: '取消' }).click();
    }
    expect(
      JSON.parse(readFileSync(join(root, 'claude', '.claude.json'), 'utf8')).hasCompletedOnboarding,
    ).toBe(true);
    expect(readFileSync(join(root, 'gemini', 'antigravity-cli', '.env'), 'utf8')).toContain(
      'GEMINI_MODEL=fixture-GenerateContent',
    );
  } finally {
    await app.close();
  }
});

test('terminal parameters and configuration editing use isolated files and optional restart', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace terminal configuration '));
  const workspace = join(root, 'workspace');
  const bin = join(root, 'bin');
  const settings = join(root, 'codex-settings');
  mkdirSync(workspace);
  mkdirSync(bin);
  writeFileSync(join(bin, 'codex.cmd'), '@echo off\r\necho CODEX_CONFIG_FIXTURE %*\r\n');
  const store = new Store(join(root, 'data'));
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.settings.learning = { accepted: true };
    state.terminals.push({
      id: 'config-fixture',
      name: '配置测试终端',
      engine: 'codex',
      workspace,
      extraArgs: '--model first',
      createdAt: 1,
      updatedAt: 1,
    });
  });
  store.close();
  // Avoid changing the installed client's protocol registration during this isolated UI test.
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(
    bootstrap,
    `require('electron').app.setAsDefaultProtocolClient = () => false;
    global.fetch = async () => Response.json([]);
    require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => key.toUpperCase() !== 'PATH' && key !== 'ELECTRON_RUN_AS_NODE',
    ),
  ) as Record<string, string>;
  env.Path = bin + delimiter + (process.env.Path || process.env.PATH || '');
  env.YISPACE_DATA_DIR = join(root, 'data');
  env.CODEX_HOME = settings;
  const app = await launchTestElectron({ args: [bootstrap], env });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow, clipboard }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1100, height: 760 });
      (globalThis as any).fixtureClipboard = '';
      clipboard.read = async () => [];
      clipboard.readText = async () => (globalThis as any).fixtureClipboard;
      clipboard.writeText = async (text: string) => {
        (globalThis as any).fixtureClipboard = text;
      };
    });
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const group = page.locator('.project-toggle').first();
    if ((await group.getAttribute('aria-expanded')) === 'false') await group.click();
    await page.locator('.workbench-item').filter({ hasText: '配置测试终端' }).click();
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await expect.poll(async () => (await snapshot()).terminalProcesses[0]?.status).toBe('running');
    const buffer = () =>
      page.evaluate(() => window.yispace.call<{ data: string }>('terminal.buffer', 'config-fixture'));
    await expect.poll(async () => (await buffer()).data).toContain('CODEX_CONFIG_FIXTURE');
    await page.getByRole('button', { name: '设置菜单' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
    const size = page.getByRole('slider', { name: /^终端字体大小/ });
    await size.fill('20');
    await page.getByRole('button', { name: '应用外观' }).click();
    await expect.poll(async () => (await snapshot()).settings.terminalFontSize).toBe(20);
    await page.getByRole('button', { name: '关闭面板' }).click();
    await expect(page.locator('.xterm-rows')).toHaveCSS('font-size', '20px');
    await page.getByRole('button', { name: '全选终端内容', exact: true }).click();
    await page.getByRole('button', { name: '复制终端选中内容', exact: true }).click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).fixtureClipboard))
      .toContain('CODEX_CONFIG_FIXTURE');
    await app.evaluate(() => {
      (globalThis as any).fixtureClipboard = 'Write-Output ("CLIP" + "_PASTE_OK")';
    });
    await page.getByRole('button', { name: '粘贴到终端', exact: true }).click();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await buffer()).data).toContain('CLIP_PASTE_OK');
    expect((await buffer()).data.match(/CLIP_PASTE_OK/g)).toHaveLength(1);
    await page.getByRole('button', { name: '全选终端内容', exact: true }).click();
    await page.locator('.xterm-screen').click({ button: 'right', position: { x: 8, y: 8 } });
    await page.getByRole('menuitem', { name: '复制', exact: false }).click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).fixtureClipboard))
      .toContain('CLIP_PASTE_OK');
    await app.evaluate(() => {
      (globalThis as any).fixtureClipboard = 'Write-Output ("MENU" + "_PASTE_OK")';
    });
    await page.locator('.xterm-screen').click({ button: 'right', position: { x: 8, y: 8 } });
    await page.getByRole('menuitem', { name: '粘贴', exact: false }).click();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await buffer()).data).toContain('MENU_PASTE_OK');
    expect((await snapshot()).terminalProcesses[0].command).toBe('codex --yolo --no-daemon');

    await page.getByRole('tab', { name: '配置文件', exact: true }).click();
    await expect(page.locator('.terminal-config-list')).toContainText('config.toml');
    await expect(page.locator('.terminal-config-list')).toContainText('auth.json');
    expect(existsSync(settings)).toBe(false);
    await page.locator('.terminal-config-list button').filter({ hasText: 'config.toml' }).click();
    await page.getByLabel('config.toml 内容').fill('model = "fixture"\n');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: '编辑 config.toml', exact: true }).getByRole('status'),
    ).toContainText('保存时将自动创建');
    expect(existsSync(join(settings, 'config.toml'))).toBe(false);
    await page.getByRole('button', { name: '创建并保存', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '配置已保存', exact: true })).toBeVisible();
    expect(readFileSync(join(settings, 'config.toml'), 'utf8')).toBe('model = "fixture"\n');
    await page.getByRole('button', { name: '稍后生效', exact: true }).click();
    expect((await snapshot()).terminalProcesses[0].command).toBe('codex --yolo --no-daemon');

    await page.locator('.terminal-config-list button').filter({ hasText: 'auth.json' }).click();
    await page.getByLabel('auth.json 内容').fill('{"OPENAI_API_KEY":"fixture-only"}');
    await page.screenshot({ path: test.info().outputPath('terminal-config-editor.png') });
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('button', { name: '创建并保存', exact: true }).click();
    await page.getByRole('button', { name: '立即重启', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '配置已保存', exact: true })).toHaveCount(0);
    expect((await snapshot()).terminalProcesses[0].command).toBe('codex --yolo --no-daemon');
    expect(readFileSync(join(settings, 'auth.json'), 'utf8')).toContain('fixture-only');
    await page.getByRole('button', { name: '快捷配置' }).click();
    const quick = page.getByRole('dialog', { name: 'Codex · 快捷配置' });
    await expect(quick.getByLabel('Base URL')).toHaveValue('https://yxai.chat/v1');
    await expect(quick.getByLabel('API Key', { exact: true })).toHaveValue('fixture-only');
    await expect(quick.getByRole('combobox', { name: '模型 ID' })).toHaveValue('fixture');
    await quick.getByRole('button', { name: '取消' }).click();
    await page.getByRole('tab', { name: '文件', exact: true }).click();
    await expect(page.locator('.tree-scroll')).toBeVisible();
    await page.evaluate(() => window.yispace.call('terminal.stop', 'config-fixture'));
  } finally {
    await app.close();
  }
});
