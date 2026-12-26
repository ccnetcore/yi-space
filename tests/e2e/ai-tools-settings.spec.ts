import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('AI 工具管理 detects real local tools, logos, versions and saves ACP defaults', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace-ai-tools-real-'));
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });

  try {
    const page = await app.firstWindow();
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1120, height: 760 });
    });

    await page.getByRole('button', { name: '使用 API Key 登录', exact: true }).click();
    await page.getByRole('button', { name: '跳过登录，直接进入' }).click();
    await expect(page.getByRole('button', { name: '聊天', exact: true })).toBeVisible();
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '后续我再研究看看' }).click();

    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();

    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(settings).toBeVisible();

    const aiToolsTab = settings.locator('aside').getByRole('button', { name: 'AI 工具管理', exact: true });
    await expect(aiToolsTab).toBeVisible();
    await expect(settings.locator('aside').getByRole('button', { name: '桌面端工具', exact: true })).toHaveCount(0);
    await aiToolsTab.click();

    await expect(settings.locator('h2.settings-page-title')).toHaveText('AI 工具管理');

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

    // Save ACP defaults
    await settings.getByLabel('Codex默认模型 ID').fill('gpt-5.4');
    await settings.getByLabel('Codex默认思考等级').selectOption('high');
    await settings.getByRole('button', { name: '保存默认配置', exact: true }).click();
    await expect(settings.getByText('设置已保存')).toBeVisible();

    expect(consoleErrors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('AI 工具管理 supports installing ACP plugins and upgrading CLIs with progress bar feedback', async () => {
  test.setTimeout(90000);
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
    const handle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel, listener) => handle(channel, async (event, method, payload) => {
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
  const app = await launchTestElectron({ args: [boot], env });

  try {
    const page = await app.firstWindow();
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1120, height: 760 });
    });

    await page.getByRole('button', { name: '使用 API Key 登录', exact: true }).click();
    await page.getByRole('button', { name: '跳过登录，直接进入' }).click();
    await expect(page.getByRole('button', { name: '聊天', exact: true })).toBeVisible();
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '后续我再研究看看' }).click();

    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();

    const settings = page.getByRole('dialog', { name: '设置', exact: true });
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