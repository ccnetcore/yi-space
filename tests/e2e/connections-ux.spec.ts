import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/shared/types';

test('connections real brand logos, no-scroll empty state, and guided QQ Bot setup', async () => {
  test.setTimeout(60000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace connections ux '));
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });

  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await app.evaluate(({ BrowserWindow, shell }) => {
      const fixture = `import { EventEmitter } from 'node:events';
        export class QQBot extends EventEmitter {
          async start() { globalThis.fixtureBot = this; this.emit('ready'); }
          stop() { this.removeAllListeners(); }
          async sendText() {}
        }`;
      process.getBuiltinModule('module')!.registerHooks({
        resolve(specifier, context, next) {
          return specifier === '@tencent-connect/qqbot-nodejs'
            ? { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(fixture) }
            : next(specifier, context);
        },
      });
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1200, height: 740 });
      (globalThis as any).openedLinks = [];
      shell.openExternal = (async (url: string) => {
        (globalThis as any).openedLinks.push(url);
      }) as any;
    });

    await page.evaluate(async () => {
      await window.yispace.call('onboard.skip');
      const agent = await window.yispace.call<{ id: string }>('agent.save', { name: 'QQ 测试伙伴' });
      await window.yispace.call('conversation.direct', agent.id);
    });

    await page.getByRole('button', { name: '连接', exact: true }).click();
    await expect(page.getByRole('heading', { name: '让对话，自然连接。' })).toBeVisible();

    // 1. Verify real vector brand logos (WeChat, Feishu, QQ) are rendered as SVGs
    const marks = page.locator('.connection-welcome .connection-mark svg');
    await expect(marks).toHaveCount(3);
    const svgHtml = await marks.evaluateAll((nodes) => nodes.map((n) => n.outerHTML));
    expect(svgHtml[0]).toContain('#07C160'); // WeChat official green
    expect(svgHtml[1]).toContain('#00E5C4'); // Feishu teal wing
    expect(svgHtml[1]).toContain('#3370FF'); // Feishu royal blue wing
    expect(svgHtml[2]).toContain('#EB2A2F'); // QQ penguin red scarf
    expect(svgHtml[2]).toContain('#FCAF17'); // QQ penguin yellow beak/feet
    expect(await page.locator('.connection-welcome .qqbot-mark').innerText()).toBe('');

    // 2. Verify empty state fits cleanly with ZERO vertical or horizontal scrollbar at desktop & compact sizes
    const content = page.locator('.connection-content');
    const checkNoScroll = async () =>
      content.evaluate((el) => ({
        vOverflow: el.scrollHeight - el.clientHeight,
        hOverflow: el.scrollWidth - el.clientWidth,
      }));
    const desktopMetrics = await checkNoScroll();
    expect(desktopMetrics.vOverflow).toBeLessThanOrEqual(1);
    expect(desktopMetrics.hOverflow).toBeLessThanOrEqual(1);

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 960, height: 620 });
    });
    await page.waitForTimeout(150);
    const compactMetrics = await checkNoScroll();
    expect(compactMetrics.vOverflow).toBeLessThanOrEqual(1);
    expect(compactMetrics.hOverflow).toBeLessThanOrEqual(1);

    // Restore standard size for modal checks
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1200, height: 740 });
    });

    // Check AddConnection modal also uses real SVG logos
    await page.getByRole('button', { name: '新增连接', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '新增连接' });
    await expect(modal.locator('.connection-mark svg')).toHaveCount(3);

    // 3. Guided QQ Bot creation flow pointing to https://q.qq.com/qqbot/dashboard
    await modal.getByRole('button', { name: /QQ 机器人.*机器人/ }).click();
    await expect(modal.getByText('前往 QQ 机器人管理端创建 AppID 与密钥')).toBeVisible();
    await expect(modal.getByText('https://q.qq.com/qqbot/dashboard')).toBeVisible();

    await modal.getByRole('button', { name: '打开管理端' }).click();
    expect(await app.evaluate(() => (globalThis as any).openedLinks)).toContain('https://q.qq.com/qqbot/dashboard');

    await modal.getByRole('button', { name: '复制' }).click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('https://q.qq.com/qqbot/dashboard');

    // Inline validation on invalid AppID
    const appIdInput = modal.getByLabel('QQ 机器人 AppID');
    const secretInput = modal.getByLabel('QQ 机器人 AppSecret');
    const nextBtn = modal.getByRole('button', { name: '下一步', exact: true });
    await appIdInput.fill('abc123');
    await expect(modal.getByText('AppID 应为纯数字')).toBeVisible();
    await expect(nextBtn).toBeDisabled();

    // Valid AppID + AppSecret + visibility toggle
    await appIdInput.fill('102030405');
    await expect(modal.getByText('AppID 应为纯数字')).toHaveCount(0);
    await secretInput.fill('secret-token-xyz');
    await expect(secretInput).toHaveAttribute('type', 'password');
    await modal.getByRole('button', { name: '显示密钥', exact: true }).click();
    await expect(secretInput).toHaveAttribute('type', 'text');
    await modal.getByRole('button', { name: '隐藏密钥', exact: true }).click();
    await expect(secretInput).toHaveAttribute('type', 'password');

    await expect(nextBtn).toBeEnabled();
    await nextBtn.click();

    // Step 2: session binding shows AppID summary & allows editing back
    await expect(modal.locator('.qqbot-credential-summary')).toContainText('102030405');
    await modal.getByRole('button', { name: /QQ 测试伙伴.*单聊/ }).click();
    await modal.getByRole('button', { name: '保存并连接 QQ 机器人' }).click();

    // Detail view shows AppID, dashboard link, and credential editor modal
    await expect(page.locator('.connection-appid')).toHaveText('102030405');
    await expect(page.getByRole('button', { name: 'QQ 机器人管理端', exact: true })).toBeVisible();

    await page.getByRole('button', { name: '修改 AppID / 密钥' }).click();
    const credModal = page.getByRole('dialog', { name: '修改 QQ 机器人凭据' });
    await expect(credModal.getByText('https://q.qq.com/qqbot/dashboard')).toBeVisible();
    await credModal.getByLabel('更新 QQ 机器人 AppID').fill('102099999');
    await credModal.getByRole('button', { name: '保存并重新连接' }).click();

    await expect(page.locator('.connection-appid')).toHaveText('102099999');
    const snap = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(snap.connections?.records[0]?.account).toBe('102099999');
    expect(JSON.stringify(snap)).not.toContain('secret-token-xyz');

    await page.getByRole('button', { name: '授权私聊' }).click();
    await page.getByTitle('复制授权口令').click();
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toMatch(/^\/bind [a-f0-9]{16}$/);
    const delivered = await app.evaluate(async ({ clipboard }) => {
      return (globalThis as any).fixtureBot.emit('message', {}, {
        kind: 'c2c', senderId: 'fixture-user', messageId: 'authorized', timestamp: new Date().toISOString(),
        content: await clipboard.readText(), replyTarget: { scope: 'c2c', targetId: 'fixture-user', msgId: 'authorized' },
      });
    });
    expect(delivered).toBe(true);
    const paired = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(paired.connections?.records[0]).toMatchObject({ activated: true, chatId: 'fixture-user', mode: 'p2p' });
    await expect(page.getByText('已授权私聊 · fixture-user')).toBeVisible();
    await expect(page.getByTitle('复制授权口令')).toHaveCount(0);
    await page.getByRole('button', { name: '解除授权并暂停' }).click();
    await expect(page.locator('.connection-state')).toHaveText('已暂停');

    // Verify remove modal copy is QQ-specific (not WeChat)
    await page.getByRole('button', { name: '移除连接', exact: true }).click();
    const removeModal = page.getByRole('dialog', { name: '移除连接' });
    await expect(removeModal).toContainText('QQ 机器人凭据');
    await expect(removeModal).not.toContainText('微信登录凭据');
    await removeModal.getByRole('button', { name: '取消' }).click();

    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
