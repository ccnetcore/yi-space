import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/shared/types';

test('supports zh-CN default, themed login top-right language menu, 4 locales (zh-CN/zh-TW/en-US/ja-JP), full coverage & persistence', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace-i18n-'));
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;

  const launch = async () => {
    const instance = await launchTestElectron({ args: [resolve('.')], env });
    const win = await instance.firstWindow();
    await instance.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1120, height: 760 });
    });
    return { instance, win };
  };

  let { instance: app, win: page } = await launch();

  try {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Default locale is Simplified Chinese (zh-CN)
    await expect(page.getByRole('button', { name: '使用意心 Ai 登录', exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');

    // Verify top-right custom themed pill dropdown sits in top-right quadrant and has all 4 locales
    const loginTrigger = page.getByRole('button', { name: '选择语言', exact: true });
    await expect(loginTrigger).toBeVisible();
    await expect(loginTrigger).toContainText('简体中文');
    const triggerBox = (await loginTrigger.boundingBox())!;
    const innerWidth = await page.evaluate(() => window.innerWidth);
    expect(triggerBox.x).toBeGreaterThan(innerWidth / 2);
    expect(triggerBox.y).toBeLessThan(140);

    await loginTrigger.click();
    const menu = page.getByRole('menu', { name: '选择语言', exact: true });
    await expect(menu).toBeVisible();
    const menuItems = await menu.getByRole('menuitemradio').allTextContents();
    expect(menuItems).toEqual(['简体中文', '繁體中文', 'English', '日本語']);

    // 2. Switch to English from Login page top-right menu
    await menu.getByRole('menuitemradio', { name: 'English', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
    await expect(page.getByRole('button', { name: 'Sign in with YiXin AI', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Skip sign in', exact: true })).toBeVisible();

    // Verify Login page has no stray Chinese outside the language pill trigger
    const loginText = await page.locator('.login-entry').innerText();
    expect(loginText).not.toMatch(/[\u4e00-\u9fff]/);

    // 3. Skip login -> Learning Quest gate opens automatically in English with ZERO stray Chinese!
    await page.getByRole('button', { name: 'Skip sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Chats', exact: true })).toBeVisible();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(settings).toBeVisible();
    const learningGateText = await settings.getByTestId('learning-challenge-gate').innerText();
    expect(learningGateText).not.toMatch(/[\u4e00-\u9fff]/);

    // 4. Verify Model Provider tab (including Context Limit, Custom Model IDs, Retries & hints) has ZERO stray Chinese!
    await settings.locator('aside').getByRole('button', { name: 'Model Provider', exact: true }).click();
    await expect(settings.getByText('Context Display Limit (tokens)')).toBeVisible();
    await expect(settings.getByText('Custom Model IDs (one per line)')).toBeVisible();
    await expect(settings.getByText('Model Request Retry Count')).toBeVisible();
    const providerText = await settings.locator('.settings-content').innerText();
    expect(providerText).not.toMatch(/[\u4e00-\u9fff]/);

    // 5. Verify Notifications tab (including all multi-line descriptions) has ZERO stray Chinese!
    await settings.locator('aside').getByRole('button', { name: 'Notifications', exact: true }).click();
    await expect(settings.getByLabel('Enable YiSpace Notifications')).toBeVisible();
    const notifyText = await settings.locator('.settings-content').innerText();
    expect(notifyText).not.toMatch(/[\u4e00-\u9fff]/);

    // 6. Switch to Japanese (ja-JP) in Settings -> Appearance
    await settings.locator('aside').getByRole('button', { name: 'Appearance', exact: true }).click();
    await settings.getByLabel('Language', { exact: true }).selectOption('ja-JP');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja-JP');
    await expect(page.getByRole('dialog', { name: '設定', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '外観を適用', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'チャット', exact: true })).toBeVisible();

    // 7. Switch to Traditional Chinese (zh-TW) in Settings -> Appearance
    await page.getByRole('dialog', { name: '設定', exact: true }).getByLabel('言語', { exact: true }).selectOption('zh-TW');
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-TW');
    await expect(page.getByRole('button', { name: '套用外觀', exact: true })).toBeVisible();

    // 8. Switch back to Simplified Chinese (zh-CN) -> verify exact restoration
    await page.getByRole('dialog', { name: '設定', exact: true }).getByLabel('語言', { exact: true }).selectOption('zh-CN');
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(page.getByRole('dialog', { name: '设置', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '应用外观', exact: true })).toBeVisible();

    // 9. Switch to ja-JP and verify persistence across restart
    await page.getByRole('dialog', { name: '设置', exact: true }).getByLabel('语言', { exact: true }).selectOption('ja-JP');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja-JP');
    const snap = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(snap.settings.locale).toBe('ja-JP');

    await app.close();
    ({ instance: app, win: page } = await launch());
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await expect(page.locator('html')).toHaveAttribute('lang', 'ja-JP');
    await expect(page.getByRole('button', { name: 'チャット', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog', { name: '設定', exact: true })).toBeVisible();
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
  }
});