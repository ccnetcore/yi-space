import { expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import { RemoteAcpHistory } from '../../src/main/remote-acp-history';
import { launchTestElectron } from './launch-electron';

test('left-aligns ACP conversation navigation items and supports grouped project archive & restore', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-acp-archive-nav-'));
  const data = join(root, 'data');
  const alphaDir = join(root, 'alpha-project');
  const betaDir = join(root, 'beta-project');
  mkdirSync(alphaDir);
  mkdirSync(betaDir);

  const now = Date.now();
  const store = new Store(data);
  store.mutate((s) => {
    s.settings.onboarded = true;
    s.terminalProjects.push(
      { id: 'proj-alpha', name: '项目 Alpha', workspace: alphaDir, listOrder: 0 },
      { id: 'proj-beta', name: '项目 Beta', workspace: betaDir, listOrder: 1 },
    );
    s.terminals.push(
      {
        id: 'acp-alpha-1',
        name: 'Alpha 多端协议',
        engine: 'antigravity',
        mode: 'acp',
        projectId: 'proj-alpha',
        workspace: alphaDir,
        remoteEndpoint: 'https://example.invalid/acp',
        listOrder: 0,
        createdAt: now - 3000,
        updatedAt: now - 3000,
      },
      {
        id: 'acp-alpha-2',
        name: 'Alpha 接口联调',
        engine: 'codex',
        mode: 'acp',
        projectId: 'proj-alpha',
        workspace: alphaDir,
        listOrder: 1,
        createdAt: now - 2000,
        updatedAt: now - 2000,
      },
      {
        id: 'acp-beta-1',
        name: 'Beta 归档排查',
        engine: 'claudeCode',
        mode: 'terminal',
        projectId: 'proj-beta',
        workspace: betaDir,
        listOrder: 0,
        createdAt: now - 1000,
        updatedAt: now - 1000,
      },
    );
    s.settings.terminalTabs = { ids: ['acp-alpha-1'], selected: 'acp-alpha-1' };
  });
  store.close();

  const historyDir = join(data, 'terminal-state', 'acp-alpha-1');
  mkdirSync(historyDir, { recursive: true });
  const history = new RemoteAcpHistory(join(historyDir, 'history.sqlite'));
  history.save({
    id: 'turn-1',
    kind: 'user',
    text: '目前当前项目，git完成了 bbb91363dc1843ea5a365e401fdf5ef082ba46 这个长提交说明，用来验证多行换行时左侧对齐情况',
    createdAt: now - 4000,
  });
  history.save({
    id: 'turn-2',
    kind: 'user',
    text: '短输入左对齐测试',
    createdAt: now - 3000,
  });
  history.save({
    id: 'turn-3',
    kind: 'user',
    text: '另一条比较长的对话内容，确认编号列和正文列与上方保持一致左对齐显示',
    createdAt: now - 2000,
  });
  history.close();

  const app = await launchTestElectron({
    args: [resolve('dist/main/index.js')],
    env: {
      ...process.env,
      YISPACE_DATA_DIR: data,
      HTTP_PROXY: 'http://127.0.0.1:1',
      HTTPS_PROXY: 'http://127.0.0.1:1',
      NO_PROXY: 'localhost,127.0.0.1',
    },
  });

  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();

    const navToggle = page.locator('.acp-turn-nav-toggle');
    await expect(navToggle).toBeVisible({ timeout: 15000 });
    await navToggle.click();

    const nav = page.locator('.acp-turn-nav');
    await expect(nav).toBeVisible();
    const alignment = await nav.evaluate((el) => {
      const buttons = Array.from(el.querySelectorAll('button'));
      return buttons.map((btn) => {
        const small = btn.querySelector('small')!;
        const span = btn.querySelector('span')!;
        return {
          justify: getComputedStyle(btn).justifyContent,
          smallLeft: Math.round(small.getBoundingClientRect().left),
          spanLeft: Math.round(span.getBoundingClientRect().left),
        };
      });
    });
    expect(alignment).toHaveLength(3);
    for (const row of alignment) {
      expect(row.justify).toBe('flex-start');
      expect(row.smallLeft).toBe(alignment[0].smallLeft);
      expect(row.spanLeft).toBe(alignment[0].spanLeft);
    }
    await navToggle.click();

    const alphaToggle = page.locator('.project-toggle', { hasText: '项目 Alpha' });
    if ((await alphaToggle.getAttribute('aria-expanded')) !== 'true') await alphaToggle.click();
    const first = page.locator('.project-session', { hasText: 'Alpha 多端协议' });
    const sidebar = page.locator('.terminal-page .workbench-list');
    const batch = sidebar.getByRole('button', { name: '批量归档' });
    const confirmArchive = sidebar.getByRole('button', { name: '确认归档' });
    const search = sidebar.getByLabel('搜索会话');
    await batch.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(confirmArchive).toBeDisabled();
    await sidebar.locator('.project-session', { hasText: 'Alpha 接口联调' }).click();
    await expect(sidebar.getByLabel('选择会话 Alpha 接口联调')).toBeChecked();
    await expect(sidebar.getByLabel('全选项目 项目 Alpha')).toHaveJSProperty('indeterminate', true);
    await expect(page.locator('.session-tab.current')).toContainText('Alpha 多端协议');
    await search.fill('Beta');
    await expect(sidebar.locator('.project-session')).toHaveCount(1);
    await sidebar.getByLabel('全选当前列表').check();
    await search.fill('');
    await expect(sidebar.getByText('已选 2 个')).toBeVisible();
    await expect(sidebar.getByLabel('选择会话 Alpha 多端协议')).not.toBeChecked();
    await expect(sidebar.getByLabel('选择会话 Beta 归档排查')).toBeChecked();
    await sidebar.screenshot({ path: test.info().outputPath('inline-archive.png') });
    await sidebar.getByRole('button', { name: '取消' }).click();
    await expect(batch).toBeVisible();
    await expect(sidebar.getByRole('checkbox')).toHaveCount(0);
    await page.locator('.session-tab.current').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '批量归档' }).click();
    await expect(sidebar.getByLabel('选择会话 Alpha 多端协议')).toBeChecked();
    await expect(sidebar.getByText('已选 1 个')).toBeVisible();
    await search.press('Escape');
    await expect(batch).toBeVisible();
    await first.click({ button: 'right' });
    await page.locator('.session-menu').getByRole('menuitem', { name: '归档', exact: true }).click();
    await expect(first).toHaveCount(0);
    await page.locator('.project-session', { hasText: 'Alpha 接口联调' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '批量归档' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(sidebar.getByLabel('选择会话 Alpha 接口联调')).toBeChecked();
    await sidebar.getByLabel('全选项目 项目 Beta').check();
    await expect(sidebar.getByLabel('全选当前列表')).toBeChecked();
    await confirmArchive.click();
    await expect(batch).toBeDisabled();
    await expect(page.locator('.project-session')).toHaveCount(0);
    await page.getByRole('button', { name: '设置菜单' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '数据管理', exact: true }).click();
    const archive = page.locator('.archive-data');
    await archive.locator('summary').click();
    await archive.getByRole('button', { name: /终端与桌面端/ }).click();
    await expect(archive.locator('.archive-project-group')).toHaveCount(2);
    await expect(archive.locator('.archive-row').filter({ hasText: 'Beta 归档排查' })).toContainText('终端 ·');
    await expect(archive.locator('.archive-row strong')).toHaveText([
      'Beta 归档排查',
      'Alpha 接口联调',
      'Alpha 多端协议',
    ]);
    await archive.getByLabel('搜索归档会话').fill('Beta');
    await expect(archive.locator('.archive-row')).toHaveCount(1);
    await archive.getByLabel('搜索归档会话').fill('');
    await archive.getByLabel('选择归档会话 Alpha 多端协议').check();
    await archive.getByRole('button', { name: '恢复所选会话' }).click();
    await expect(archive.locator('.archive-row')).toHaveCount(2);
    await archive.getByLabel('全选当前列表').check();
    await archive.getByRole('button', { name: '删除所选会话' }).click();
    const confirm = page.getByRole('dialog', { name: '删除归档会话？' });
    await expect(confirm).toContainText('这 2 个会话');
    await confirm.getByRole('button', { name: '确认删除' }).click();
    await expect(archive.getByText('暂无归档会话')).toBeVisible();
    await page.getByRole('button', { name: '关闭面板' }).click();
    if ((await alphaToggle.getAttribute('aria-expanded')) !== 'true') await alphaToggle.click();
    await first.click();
    await expect(navToggle).toBeVisible({ timeout: 15000 });
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
