import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';
import { LEARNING_TASKS } from '../../src/shared/learning';

test('auto-opens settings learning challenge until accepted, master-detail 1..12 layout without codes, 3 notification switches & bottom-right toasts', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace-learning-notify-'));
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;

  const launch = async () => {
    const instance = await launchTestElectron({ args: [resolve('.')], env });
    const win = await instance.firstWindow();
    await instance.evaluate(({ BrowserWindow, shell }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1180, height: 780 });
      shell.openExternal = (async (url: string) => {
        (globalThis as any).lastExternalUrl = url;
      }) as any;
    });
    return { instance, win };
  };

  let { instance: app, win: page } = await launch();

  try {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Enter main page -> Settings modal automatically opens with 学习清单 selected
    await page.getByRole('button', { name: '使用 API Key 登录', exact: true }).click();
    await page.getByRole('button', { name: '跳过登录，直接进入' }).click();

    let settings = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(settings).toBeVisible();

    // Before accepting challenge: shows challenge gate only, NOT the task list
    const gate = settings.getByTestId('learning-challenge-gate');
    await expect(gate).toBeVisible();
    await expect(gate).toContainText('授人以鱼不如授人以渔');
    await expect(gate).toContainText('橙子老哥');
    await expect(gate).toContainText('神秘大奖');
    await expect(settings.getByTestId('learning-checklist-panel')).toHaveCount(0);
    await expect(settings.locator('[data-task-code]')).toHaveCount(0);

    // 2. Defer ("后续我再研究看看") -> closes Settings modal for current session, does NOT persist accepted
    await gate.getByRole('button', { name: '后续我再研究看看' }).click();
    await expect(settings).toHaveCount(0);

    // Relaunch YiSpace -> since user hasn't clicked "接受挑战", entering main page auto-opens Settings -> 学习清单 again!
    await app.close();
    ({ instance: app, win: page } = await launch());
    page.on('pageerror', (err) => pageErrors.push(err.message));

    settings = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(settings).toBeVisible();
    await expect(settings.getByTestId('learning-challenge-gate')).toBeVisible();
    await expect(settings.locator('[data-task-code]')).toHaveCount(0);

    // 3. Click "接受挑战" -> persists acceptance & reveals all 12 tasks in master-detail layout
    await settings.getByRole('button', { name: '接受挑战', exact: true }).click();
    const checklist = settings.getByTestId('learning-checklist-panel');
    await expect(checklist).toBeVisible();

    const snapAfterAccept = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(snapAfterAccept.settings.learning?.accepted).toBe(true);

    // Verify sequential 1..12 numbering on left master list and NO internal task codes ("YL-") displayed in UI
    expect(LEARNING_TASKS).toHaveLength(12);
    const indexTexts = await checklist.locator('.learning-item-index').allTextContents();
    expect(indexTexts.map((s) => s.trim())).toEqual([
      '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12',
    ]);
    await expect(settings).not.toContainText('YL-');

    // Clicking a task on the left updates the right detail pane (including novice #4 YL-104)
    const detailPane = checklist.getByTestId('learning-task-detail');
    await expect(detailPane.locator('.learning-detail-title')).toHaveText('开启通知与个性配色');
    await checklist.locator('[data-task-code="YL-104"]').click();
    await expect(detailPane.locator('.learning-detail-title')).toHaveText('终端切换与多窗口分屏');
    await expect(detailPane).toContainText('将 Codex 桌面端会话切换到终端模式');
    await expect(detailPane).toContainText('在工作区开启多窗口分屏布局');
    await checklist.locator('[data-task-code="YL-301"]').click();
    await expect(detailPane.locator('.learning-detail-title')).toHaveText('远程模式 Antigravity ACP API');
    await expect(detailPane).toContainText('新建远程模式 Antigravity CLI ACP API，发送消息');

    // Close Settings and relaunch YiSpace -> since already accepted, Settings modal must NOT auto-open!
    await settings.getByRole('button', { name: '关闭面板' }).click();
    await expect(settings).toHaveCount(0);

    await app.close();
    ({ instance: app, win: page } = await launch());
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await expect(page.getByRole('button', { name: '聊天', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog', { name: '设置', exact: true })).toHaveCount(0);

    // 4. Open Settings manually -> verify 3 independent notification switches & bottom-right in-app toast
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    settings = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(settings).toBeVisible();

    const learningEntryBtn = settings.locator('aside').getByRole('button', { name: '学习清单', exact: true });
    await settings.locator('aside').getByRole('button', { name: '通知', exact: true }).click();

    const masterCheckbox = settings.getByLabel('开启 YiSpace 通知');
    const agentCompleteCheckbox = settings.getByLabel('智能体任务完成通知');
    const scheduleCompleteCheckbox = settings.getByLabel('定时任务完成通知');
    const needsInputCheckbox = settings.getByLabel('智能体需要用户回答');

    await expect(masterCheckbox).not.toBeChecked();
    await expect(agentCompleteCheckbox).toBeChecked();
    await expect(scheduleCompleteCheckbox).toBeChecked();
    await expect(needsInputCheckbox).toBeChecked();

    // Enable master notification & toggle scheduledTaskComplete independently
    await masterCheckbox.check();
    await expect(masterCheckbox).toBeChecked();
    await scheduleCompleteCheckbox.uncheck();
    await expect(scheduleCompleteCheckbox).not.toBeChecked();
    await expect(agentCompleteCheckbox).toBeChecked();
    await expect(needsInputCheckbox).toBeChecked();

    const savedNotify = (await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'))).settings
      .notifications;
    expect(savedNotify).toEqual({
      enabled: true,
      agentTaskComplete: true,
      scheduledTaskComplete: false,
      agentNeedsInput: true,
    });
    await scheduleCompleteCheckbox.check();
    await expect(scheduleCompleteCheckbox).toBeChecked();

    // Test foreground notification -> pops up at BOTTOM-RIGHT of client window & auto-disappears
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].focus();
    });
    await settings.getByRole('button', { name: '测试通知', exact: true }).click();
    const inAppToast = page.getByTestId('yispace-inapp-toast');
    await expect(inAppToast).toBeVisible();
    await expect(inAppToast).toContainText('YiSpace 通知测试');

    const viewport =
      page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })));
    const toastBox = (await inAppToast.boundingBox())!;
    expect(toastBox.x + toastBox.width).toBeGreaterThan(viewport.width - 60);
    expect(toastBox.y + toastBox.height).toBeGreaterThan(viewport.height - 110);

    await expect(inAppToast).toHaveCount(0, { timeout: 7000 });

    // Test background OS notification
    const systemResult = await page.evaluate(async () =>
      window.yispace.call<{ delivered: string }>('notification.send', {
        title: '后台通知测试',
        body: '定时任务已完成',
        forceSystem: true,
      }),
    );
    expect(systemResult.delivered).toBe('system');

    // 5. Complete Task #1 (switch theme in 外观) -> triggers bottom-right celebration toast + fireworks without code & single-line "已完成" tag
    await settings.locator('aside').getByRole('button', { name: '外观', exact: true }).click();
    await settings.getByLabel('外观', { exact: true }).selectOption('light');

    const celebration = page.getByTestId('learning-celebration-toast');
    await expect(celebration).toBeVisible();
    await expect(celebration).toContainText('开启通知与个性配色');
    await expect(celebration).not.toContainText('YL-');
    await expect(page.locator('.learning-fireworks-canvas')).toBeVisible();

    const doneTagBox = (await celebration.locator('.learning-status-tag.done').boundingBox())!;
    expect(doneTagBox.height).toBeLessThanOrEqual(30);

    const celebBox = (await celebration.boundingBox())!;
    expect(celebBox.x + celebBox.width).toBeGreaterThan(viewport.width - 60);
    expect(celebBox.y + celebBox.height).toBeGreaterThan(viewport.height - 60);
    await celebration.getByRole('button', { name: '关闭喝彩提示' }).click();

    // 6. Complete out-of-order Task #11 (产品共创 · 提交真实反馈) & test "重新尝试" in right detail pane
    await settings.locator('aside').getByRole('button', { name: '关于与更新', exact: true }).click();
    await settings.getByRole('button', { name: '提交反馈' }).click();

    await expect(celebration).toBeVisible();
    await expect(celebration).toContainText('产品共创 · 提交真实反馈');
    await expect(celebration).not.toContainText('YL-');
    await celebration.getByRole('button', { name: '查看学习清单 →' }).click();

    const progressBar = settings.getByRole('progressbar', { name: '学习清单总进度' });
    await expect(progressBar).toHaveAttribute('aria-valuenow', '2');
    await expect(settings.getByTestId('learning-task-detail').locator('.learning-detail-title')).toHaveText(
      '产品共创 · 提交真实反馈',
    );
    await expect(settings.getByTestId('learning-task-detail')).toContainText('已完成');

    // Click "重新尝试" in right detail pane
    await settings.getByTestId('learning-task-detail').getByRole('button', { name: '重新尝试' }).click();
    await expect(progressBar).toHaveAttribute('aria-valuenow', '1');
    await expect(settings.getByTestId('learning-task-detail')).toContainText('进行中 0/2');

    // Re-complete Task #11
    await settings.locator('aside').getByRole('button', { name: '关于与更新', exact: true }).click();
    await settings.getByRole('button', { name: '提交反馈' }).click();
    await expect(celebration).toBeVisible();
    await celebration.getByRole('button', { name: '关闭喝彩提示' }).click();

    // 7. Complete all 12 tasks & verify Mystery Grand Prize unlocks
    const allStepIds = LEARNING_TASKS.flatMap((t) => t.steps.map((s) => s.id));
    await page.evaluate(
      (steps) => window.yispace.call('learning.update', { type: 'steps', steps }),
      allStepIds,
    );
    await learningEntryBtn.click();
    await expect(progressBar).toHaveAttribute('aria-valuenow', '12');
    await expect(learningEntryBtn).toContainText('通关');

    const prizeBtn = settings.getByRole('button', { name: '获取神秘大奖', exact: true });
    await expect(prizeBtn).toBeVisible();
    await prizeBtn.click();
    const prizeDialog = page.getByRole('dialog', { name: '神秘大奖 · 通关荣誉' });
    await expect(prizeDialog).toBeVisible();
    await expect(prizeDialog.getByText('恭喜通关 YiSpace 全部试炼！')).toBeVisible();
    await expect(prizeDialog).toContainText('YiSpace Pro 套餐 20 元优惠券');
    await expect(prizeDialog).toContainText('有效期 7 天');
    await expect(prizeDialog).toContainText('凭编号购买 YiSpace Pro 套餐即可生效抵扣 20 元');

    const couponCodeEl = prizeDialog.getByTestId('learning-prize-coupon-code');
    await expect(couponCodeEl).toBeVisible();
    const firstCode = (await couponCodeEl.textContent())!.trim();
    expect(firstCode).toMatch(/^YS\d{10}[A-Z2-9]{4}$/);
    expect(firstCode).toHaveLength(16);

    await prizeDialog.getByRole('button', { name: '复制优惠码' }).click();
    await expect(prizeDialog.getByRole('button', { name: '已复制' })).toBeVisible();

    // Closing and reopening keeps the exact same persisted 16-char coupon code
    await prizeDialog.getByRole('button', { name: '太棒了，继续创造' }).click();
    await expect(prizeDialog).toHaveCount(0);
    await prizeBtn.click();
    await expect(page.getByTestId('learning-prize-coupon-code')).toHaveText(firstCode);

    const finalPrizeSnap = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(finalPrizeSnap.settings.learning?.prizeCoupon?.code).toBe(firstCode);

    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('completes novice task #4 (YL-104) by switching Codex desktop to terminal and splitting workspace windows', async () => {
  test.setTimeout(90000);
  const workspace = mkdtempSync(join(tmpdir(), 'YiSpace-learning-yl104-'));
  const data = join(workspace, 'data');
  const store = new Store(data);
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.settings.learning = { accepted: true };
    state.terminalProjects.push({ id: 'project', name: '新手分屏项目', workspace });
    state.terminals.push(
      { id: 'codex-a', name: 'Codex 主会话', workspace, projectId: 'project', engine: 'codex', mode: 'acp', createdAt: 1, updatedAt: 1 },
      { id: 'codex-b', name: 'Codex 副会话', workspace, projectId: 'project', engine: 'codex', mode: 'acp', createdAt: 2, updatedAt: 2 },
    );
    state.settings.terminalTabs = { ids: ['codex-a', 'codex-b'], selected: 'codex-a' };
  });
  store.close();

  const boot = join(workspace, 'boot.cjs');
  writeFileSync(
    boot,
    `const { app, ipcMain } = require('electron');
    app.setAsDefaultProtocolClient = () => false;
    const handle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel, listener) => handle(channel, (event, method, payload) => {
      if (channel === 'yispace:call' && ['terminal.acp.open', 'terminal.acp.state'].includes(method)) {
        return { ok: true, value: { entries: [], queued: [], queuePaused: false, permissions: [], working: false, connected: true } };
      }
      if (channel === 'yispace:call' && method === 'terminal.switch') {
        return { ok: true, value: { id: payload.id, name: 'Codex 主会话', workspace: ${JSON.stringify(workspace)}, projectId: 'project', engine: 'codex', mode: payload.mode, createdAt: 1, updatedAt: Date.now() } };
      }
      return listener(event, method, payload);
    });
    require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );

  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [boot], env });

  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ width: 1280, height: 820 }));
    const page = await app.firstWindow();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const panes = page.locator('.dock-group');
    await expect(panes).toHaveCount(1);

    // Step 1: Switch Codex desktop session to terminal mode
    await page.getByRole('button', { name: '切换到终端', exact: true }).click();
    await expect.poll(async () => {
      const snap = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
      return Boolean(snap.settings.learning?.completedSteps?.codex_switch_terminal);
    }).toBe(true);

    // Step 2: Split second tab to create multi-window layout -> completes YL-104!
    await page.getByRole('tab', { name: /Codex 副会话/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '向右分屏' }).click();
    await expect(panes).toHaveCount(2);

    const celebration = page.getByTestId('learning-celebration-toast');
    await expect(celebration).toBeVisible();
    await expect(celebration).toContainText('终端切换与多窗口分屏');

    const finalSnap = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(finalSnap.settings.learning?.completedSteps?.codex_switch_terminal).toBeTruthy();
    expect(finalSnap.settings.learning?.completedSteps?.workspace_multi_window).toBeTruthy();
    expect(finalSnap.settings.learning?.completedTasks?.['YL-104']).toBeTruthy();
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
  }
});