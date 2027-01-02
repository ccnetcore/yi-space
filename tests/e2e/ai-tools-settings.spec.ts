import { launchTestElectron } from './launch-electron';
import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/shared/types';

const readSettings = (page: Page) =>
  page.evaluate(async () => (await window.yispace.call<Snapshot>('snapshot')).settings);

async function openSettings(page: Page) {
  await page.getByRole('button', { name: '设置菜单', exact: true }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  return page.getByRole('dialog', { name: '设置', exact: true });
}

async function skipLogin(page: Page) {
  await page.getByRole('button', { name: '使用 API Key 登录', exact: true }).click();
  await page.getByRole('button', { name: '跳过登录，直接进入' }).click();
  await expect(page.getByRole('button', { name: '聊天', exact: true })).toBeVisible();
  await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '后续我再研究看看' }).click();
}

test('AI 工具管理 detects real tools and persists each ACP field independently of appearance', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace-ai-tools-real-'));
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const launch = () => launchTestElectron({ args: [resolve('.')], env });
  let app = await launch();

  try {
    const page = await app.firstWindow();
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1120, height: 760 });
    });

    await skipLogin(page);
    const initial = await readSettings(page);
    const nextTitle = !(initial.acpAutoTitle ?? true);
    const nextTheme = initial.theme === 'light' ? 'dark' : 'light';
    const settings = await openSettings(page);
    await settings.getByLabel('外观', { exact: true }).selectOption(nextTheme);

    const aiToolsTab = settings.locator('aside').getByRole('button', { name: 'AI 工具管理', exact: true });
    await expect(aiToolsTab).toBeVisible();
    await expect(settings.locator('aside').getByRole('button', { name: '桌面端工具', exact: true })).toHaveCount(0);
    await aiToolsTab.click();

    await expect(settings.locator('h2.settings-page-title')).toHaveText('AI 工具管理');
    const autoTitle = settings.getByRole('switch', { name: '自动命名 ACP 会话' });
    await expect(settings.getByRole('button', { name: '保存默认配置' })).toHaveCount(0);
    await expect(settings.getByText(/仅用于新建的 ACP 会话.*default/)).toBeVisible();
    await expect(autoTitle).toBeChecked({ checked: !nextTitle });
    await autoTitle.click();
    await expect(autoTitle).toBeChecked({ checked: nextTitle });
    await expect.poll(async () => (await readSettings(page)).acpAutoTitle).toBe(nextTitle);

    const recheckBtn = settings.getByRole('button', { name: '重新检测', exact: true });
    await expect(recheckBtn).toBeEnabled({ timeout: 25000 });

    const codexCard = settings.locator('section.ai-tool-card[aria-label="Codex"]');
    const claudeCard = settings.locator('section.ai-tool-card[aria-label="Claude Code"]');
    const agyCard = settings.locator('section.ai-tool-card[aria-label="Antigravity CLI"]');

    await expect(codexCard.locator('.ai-tool-logo svg')).toBeVisible();
    await expect(claudeCard.locator('.ai-tool-logo svg')).toBeVisible();
    await expect(agyCard.locator('.ai-tool-logo svg')).toBeVisible();

    const detected = await page.evaluate(() =>
      window.yispace.call<
        Record<string, { cli: boolean; adapter: boolean; cliVersion?: string; adapterVersion?: string }>
      >('terminal.acp.checkAll'),
    );
    expect(detected.codex).toBeDefined();
    expect(detected.claudeCode).toBeDefined();
    expect(detected.antigravity).toBeDefined();
    if (detected.codex.cli && detected.codex.cliVersion) {
      await expect(codexCard).toContainText(`v${detected.codex.cliVersion}`);
    }
    if (detected.claudeCode.cli && detected.claudeCode.cliVersion) {
      await expect(claudeCard).toContainText(`v${detected.claudeCode.cliVersion}`);
    }
    if (detected.antigravity.cli && detected.antigravity.cliVersion) {
      await expect(agyCard).toContainText(`v${detected.antigravity.cliVersion}`);
    }

    // No horizontal overflow inside settings content
    const overflowX = await settings.locator('.settings-content').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflowX).toBeLessThanOrEqual(1);

    const model = settings.getByLabel('Codex默认模型 ID');
    await model.fill('  gpt-5.4  ');
    await expect.poll(async () => (await readSettings(page)).desktopAcpDefaults?.codex?.model).toBe('gpt-5.4');
    await expect(model).toHaveValue('  gpt-5.4  ');
    await model.press('Tab');
    await expect(model).toHaveValue('gpt-5.4');
    await settings.getByLabel('Codex默认思考等级').selectOption('high');
    const expected = {
      acpAutoTitle: nextTitle,
      desktopAcpDefaults: { ...initial.desktopAcpDefaults, codex: { model: 'gpt-5.4', reasoningEffort: 'high' } },
    };
    await expect.poll(() => readSettings(page)).toMatchObject({ ...expected, theme: initial.theme });

    await settings.locator('aside').getByRole('button', { name: '外观', exact: true }).click();
    await settings.getByRole('button', { name: '应用外观' }).click();
    await expect(settings.getByText('设置已保存')).toBeVisible();
    expect(await readSettings(page)).toMatchObject({ ...expected, theme: nextTheme });

    await app.close();
    app = await launch();
    const reopened = await app.firstWindow();
    await expect(reopened.getByRole('button', { name: '聊天', exact: true })).toBeVisible();
    expect(await readSettings(reopened)).toMatchObject({ ...expected, theme: nextTheme });

    expect(consoleErrors).toEqual([]);
  } finally {
    await app.close();
  }
});

async function launchMockTools() {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace-ai-tools-mock-'));
  const boot = join(root, 'boot.cjs');
  writeFileSync(
    boot,
    `const { app, ipcMain } = require('electron');
    app.setAsDefaultProtocolClient = () => false;
    const state = {
      codex: { cli: true, adapter: false, npm: true, cliVersion: '0.174.0' },
      claudeCode: { cli: false, adapter: false, npm: true },
      antigravity: { cli: true, adapter: true, npm: true, cliVersion: '1.6.3', adapterVersion: '1.6.3' },
    };
    globalThis.acpWrites = [];
    const handle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel, listener) => handle(channel, async (event, method, payload) => {
      if (channel === 'yispace:call' && method === 'settings.acp.update') {
        globalThis.acpWrites.push(payload);
        if (payload.model === 'delayed') await new Promise(resolve => { globalThis.releaseWrite = resolve; });
        if (payload.model === 'fail') return { ok: false, error: '模拟写入失败' };
      }
      if (channel === 'yispace:call' && method === 'terminal.acp.checkAll') {
        return { ok: true, value: structuredClone(state) };
      }
      if (channel === 'yispace:call' && method === 'terminal.acp.install') {
        await new Promise((r) => setTimeout(r, 450));
        if (payload.engine === 'codex' && payload.part === 'adapter') {
          state.codex.adapter = true;
          state.codex.adapterVersion = '2.14.0';
        } else if (payload.engine === 'codex' && payload.part === 'cli' && payload.upgrade) {
          state.codex.cliVersion = '0.175.0';
        } else if (payload.engine === 'antigravity' && payload.part === 'cli' && payload.upgrade) {
          state.antigravity.cliVersion = '1.7.0';
          state.antigravity.adapterVersion = '1.7.0';
        }
        return { ok: true, value: structuredClone(state[payload.engine]) };
      }
      return listener(event, method, payload);
    });
    require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  return launchTestElectron({ args: [boot], env });
}

test('AI 工具管理 keeps edits across slow writes, tab changes and closing the panel', async () => {
  const app = await launchMockTools();
  try {
    const page = await app.firstWindow();
    await skipLogin(page);
    const settings = await openSettings(page);
    const tab = settings.locator('aside').getByRole('button', { name: 'AI 工具管理', exact: true });
    await tab.click();
    const codex = settings.getByLabel('Codex默认模型 ID');
    const claude = settings.getByLabel('Claude Code默认模型 ID');
    const antigravity = settings.getByLabel('Antigravity CLI默认模型 ID');
    const effort = settings.getByLabel('Codex默认思考等级');
    const autoTitle = settings.getByRole('switch', { name: '自动命名 ACP 会话' });
    const initialTitle = (await readSettings(page)).acpAutoTitle ?? true;
    const writes = () => app.evaluate(() => (globalThis as any).acpWrites);

    await codex.fill('');
    await codex.pressSequentially('delayed');
    await codex.press('Enter');
    await expect.poll(writes).toEqual([{ engine: 'codex', model: 'delayed' }]);
    await codex.fill('latest');
    await claude.fill('claude-test');
    await settings.locator('aside').getByRole('button', { name: '外观', exact: true }).click();
    await tab.click();
    await expect(codex).toHaveValue('latest');
    await effort.selectOption('low');
    await effort.selectOption('high');
    await autoTitle.click();
    await autoTitle.click();
    await antigravity.fill('gemini-test');
    await antigravity.press('Escape');
    await expect(settings).toHaveCount(0);
    const expected = {
      codex: { model: 'default', reasoningEffort: 'high' },
      claudeCode: { model: 'claude-test', reasoningEffort: 'default' },
      antigravity: { model: 'gemini-test', reasoningEffort: 'default' },
    };
    await expect.poll(async () => (await readSettings(page)).desktopAcpDefaults).toEqual(expected);
    await expect.poll(writes).toEqual(
      expect.arrayContaining([
        { acpAutoTitle: !initialTitle },
        { acpAutoTitle: initialTitle },
        { engine: 'codex', reasoningEffort: 'high' },
      ]),
    );
    await openSettings(page);
    await tab.click();
    await expect(codex).toHaveValue('latest');
    await app.evaluate(() => (globalThis as any).releaseWrite());
    expected.codex.model = 'latest';
    await expect.poll(async () => (await readSettings(page)).desktopAcpDefaults).toEqual(expected);
    await expect(codex).toHaveValue('latest');
    await expect(autoTitle).toBeChecked({ checked: initialTitle });
    expect((await readSettings(page)).acpAutoTitle).toBe(initialTitle);
  } finally {
    await app.close();
  }
});

test('AI 工具管理 handles blank, invalid and failed model edits without changing sibling fields', async () => {
  const app = await launchMockTools();
  try {
    const page = await app.firstWindow();
    await skipLogin(page);
    const settings = await openSettings(page);
    await settings.locator('aside').getByRole('button', { name: 'AI 工具管理' }).click();
    const model = settings.getByLabel('Claude Code默认模型 ID');
    const current = async () => (await readSettings(page)).desktopAcpDefaults?.claudeCode;
    await model.fill('custom');
    await model.press('Enter');
    await expect.poll(current).toMatchObject({ model: 'custom' });
    await model.fill('x'.repeat(1025));
    await expect(model).toHaveAttribute('aria-invalid', 'true');
    await expect(settings.getByRole('alert')).toContainText('1024');
    await settings.getByLabel('Claude Code默认思考等级').selectOption('medium');
    await expect.poll(current).toEqual({ model: 'custom', reasoningEffort: 'medium' });
    await model.fill('fail');
    await model.press('Enter');
    await expect(settings.getByRole('alert')).toHaveText('保存失败，请重试');
    await expect(model).toHaveValue('custom');
    await model.fill('   ');
    await model.press('Tab');
    await expect.poll(current).toEqual({ model: 'default', reasoningEffort: 'medium' });
    await expect(model).toHaveValue('default');
    await expect(settings.getByRole('alert')).toHaveCount(0);

    const { workspaceRoot, concurrency, fontSize, theme, acpAutoTitle } = await readSettings(page);
    for (const patch of [
      { engine: 'unknown', model: 'custom' },
      { engine: 'claudeCode', model: '  ' },
      { engine: 'claudeCode', model: 'x'.repeat(1025) },
      { engine: 'claudeCode', model: 'custom', reasoningEffort: 'low' },
      { acpAutoTitle: !acpAutoTitle, theme: 'light' },
    ]) {
      await expect(page.evaluate((patch) => window.yispace.call('settings.acp.update', patch), patch)).rejects.toThrow();
    }
    await expect(
      page.evaluate((input) => window.yispace.call('settings.save', input), {
        workspaceRoot, concurrency, fontSize, theme, acpAutoTitle: !acpAutoTitle,
      }),
    ).rejects.toThrow();
    expect(await current()).toEqual({ model: 'default', reasoningEffort: 'medium' });
    expect((await readSettings(page)).acpAutoTitle).toBe(acpAutoTitle);
  } finally {
    await app.close();
  }
});

test('AI 工具管理 supports installing ACP plugins and upgrading CLIs with progress bar feedback', async () => {
  test.setTimeout(90000);
  const app = await launchMockTools();

  try {
    const page = await app.firstWindow();
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1120, height: 760 });
    });

    await skipLogin(page);
    const settings = await openSettings(page);
    await settings.locator('aside').getByRole('button', { name: 'AI 工具管理', exact: true }).click();

    const codexCard = settings.locator('section.ai-tool-card[aria-label="Codex"]');
    const claudeCard = settings.locator('section.ai-tool-card[aria-label="Claude Code"]');
    const agyCard = settings.locator('section.ai-tool-card[aria-label="Antigravity CLI"]');

    await expect(settings.locator('.ai-tools-summary-pill')).toHaveText('1 / 3 已就绪');
    await expect(codexCard).toContainText('待完善');
    await expect(codexCard).toContainText('v0.174.0');
    await expect(claudeCard).toContainText('未安装');
    await expect(agyCard).toContainText('已就绪');
    await expect(agyCard).toContainText('v1.6.3');
    await expect(agyCard).toContainText('已内置');

    // Install Codex ACP plugin -> verify InstallProgress bar & updated state
    await codexCard.getByRole('button', { name: '安装', exact: true }).click();
    await expect(codexCard.locator('progress[aria-label="codex-acp 安装进度"]')).toBeVisible();
    await expect(codexCard).toContainText('v2.14.0', { timeout: 5000 });
    await expect(codexCard).toContainText('已就绪');
    await expect(settings.locator('.ai-tools-summary-pill')).toHaveText('2 / 3 已就绪');

    // Upgrade Codex CLI -> verify upgrade progress bar & bumped version
    await codexCard.getByRole('button', { name: '升级', exact: true }).first().click();
    await expect(codexCard.locator('progress[aria-label="Codex CLI 升级进度"]')).toBeVisible();
    await expect(codexCard).toContainText('v0.175.0', { timeout: 5000 });

    // Upgrade Antigravity CLI -> verify upgrade progress bar & bumped built-in ACP version
    await agyCard.getByRole('button', { name: '升级', exact: true }).click();
    await expect(agyCard.locator('progress[aria-label="Antigravity CLI 升级进度"]')).toBeVisible();
    await expect(agyCard).toContainText('v1.7.0', { timeout: 5000 });

    expect(consoleErrors).toEqual([]);
  } finally {
    await app.close();
  }
});
