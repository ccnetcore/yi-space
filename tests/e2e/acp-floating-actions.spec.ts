import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestElectron } from './launch-electron';

test('ACP top-right floating actions stay compact on hover and adjust content width with persistence', async () => {
  const data = await mkdtemp(join(tmpdir(), 'YiSpace acp floating '));
  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.YISPACE_TEST_EXECUTABLE;

  const mockRemote = async (app: Awaited<ReturnType<typeof launchTestElectron>>) => {
    await app.evaluate(() => {
      const original = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        if (String(input).startsWith('https://yxai.chat/acp/api/sessions')) {
          return Response.json({
            sessionId: crypto.randomUUID(),
            historyStorage: 'client',
            currentModelId: 'gemini-4-neon-acp',
            models: [],
          });
        }
        if (String(input).startsWith('https://yxai.chat/')) return Response.json([]);
        return original(input, init);
      };
    });
  };

  let app = await launchTestElectron({ executablePath, args: executablePath ? [] : [resolve('.')], env });
  try {
    await mockRemote(app);
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setSize(1600, 960);
    });
    await page.getByText('跳过登录，直接进入').click();
    await page.getByTitle('终端与桌面端', { exact: true }).click();
    await page.evaluate((workspace) => window.yispace.call('terminal.project.create', { name: '宽度测试项目', workspace }), data);
    await page.getByTitle('新增或恢复会话').click();
    const picker = page.getByRole('dialog', { name: /新增会话/ });
    await picker.getByRole('group', { name: '远程模式', exact: true }).getByRole('button').click();
    await picker.getByRole('button', { name: '启动', exact: true }).click();
    const form = page.getByRole('dialog');
    await form.getByLabel('API Key').fill(randomUUID());
    await form.getByRole('button', { name: '连接并打开' }).click();
    await expect(form).toHaveCount(0);

    const workspaceView = page.locator('.acp-workspace:visible');
    const transcriptWrap = workspaceView.locator('.acp-transcript-wrap');
    const actions = workspaceView.locator('.acp-session-actions');
    const column = workspaceView.locator('.acp-transcript > .acp-column');

    await expect(actions).toBeVisible();

    // Floating actions must not consume a dedicated row above .acp-transcript-wrap
    const layout = await workspaceView.evaluate((ws) => {
      const wsRect = ws.getBoundingClientRect();
      const wrapRect = ws.querySelector('.acp-transcript-wrap')!.getBoundingClientRect();
      const actionsEl = ws.querySelector('.acp-session-actions')!;
      const actionsRect = actionsEl.getBoundingClientRect();
      const style = getComputedStyle(actionsEl);
      return {
        wsTop: wsRect.top,
        wrapTop: wrapRect.top,
        actionsTop: actionsRect.top,
        actionsRightGap: wsRect.right - actionsRect.right,
        position: style.position,
      };
    });
    expect(layout.position).toBe('absolute');
    expect(Math.abs(layout.wrapTop - layout.wsTop)).toBeLessThanOrEqual(1);
    expect(layout.actionsRightGap).toBeGreaterThanOrEqual(8);
    expect(layout.actionsRightGap).toBeLessThanOrEqual(32);

    // Compact resting labels are 2 chars each
    const shortLabels = await actions.locator('.acp-action-short').allTextContents();
    expect(shortLabels).toEqual(['新建', '清屏', '导出', '宽度']);

    // Hovering 新建 keeps button and bar width stable without expanding extra text
    const newChatBtn = workspaceView.getByRole('button', { name: '新建对话' });
    const restBox = await newChatBtn.boundingBox();
    const restBarBox = await actions.boundingBox();
    expect(restBox).toBeTruthy();
    expect(restBarBox).toBeTruthy();
    await newChatBtn.hover();
    const hoverBox = await newChatBtn.boundingBox();
    const hoverBarBox = await actions.boundingBox();
    expect(Math.abs(hoverBox!.width - restBox!.width)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(hoverBarBox!.width - restBarBox!.width)).toBeLessThanOrEqual(0.5);

    // Measure default column width
    await expect(workspaceView).toHaveAttribute('data-content-width', 'default');
    const defaultWidth = (await column.boundingBox())!.width;

    // Hovering 宽度 opens the secondary menu without changing button width
    const widthBtn = workspaceView.getByRole('button', { name: '调整内容宽度：默认' });
    const restWidthBtnBox = await widthBtn.boundingBox();
    await widthBtn.hover();
    const widthMenu = workspaceView.getByRole('menu', { name: '内容区宽度' });
    await expect(widthMenu).toBeVisible();
    const hoverWidthBtnBox = await widthBtn.boundingBox();
    expect(Math.abs(hoverWidthBtnBox!.width - restWidthBtnBox!.width)).toBeLessThanOrEqual(0.5);
    await expect(widthMenu.getByRole('menuitemradio', { name: '默认' })).toHaveAttribute('aria-checked', 'true');

    // Switch to 较宽
    await widthMenu.getByRole('menuitemradio', { name: '较宽' }).click();
    await expect(widthMenu).toHaveCount(0);
    await expect(workspaceView).toHaveAttribute('data-content-width', 'wide');
    await expect.poll(async () => (await column.boundingBox())!.width).toBeGreaterThan(defaultWidth + 40);
    const wideWidth = (await column.boundingBox())!.width;

    // Switch to 占满
    await workspaceView.getByRole('button', { name: '调整内容宽度：较宽' }).click();
    await expect(widthMenu).toBeVisible();
    await widthMenu.getByRole('menuitemradio', { name: '占满' }).click();
    await expect(widthMenu).toHaveCount(0);
    await expect(workspaceView).toHaveAttribute('data-content-width', 'full');
    await expect.poll(async () => (await column.boundingBox())!.width).toBeGreaterThan(wideWidth + 40);
    const fullWidth = (await column.boundingBox())!.width;
    const transcriptWidth = (await workspaceView.locator('.acp-transcript').boundingBox())!.width;
    expect(fullWidth).toBeGreaterThan(transcriptWidth - 20);

    // Persists across app restart
    await app.close();
    app = await launchTestElectron({ executablePath, args: executablePath ? [] : [resolve('.')], env });
    await mockRemote(app);
    const restored = await app.firstWindow();
    await restored.getByTitle('终端与桌面端', { exact: true }).click();
    const restoredWorkspace = restored.locator('.acp-workspace:visible');
    await expect(restoredWorkspace).toHaveAttribute('data-content-width', 'full');
    await expect(restoredWorkspace.getByRole('button', { name: '调整内容宽度：占满' })).toBeVisible();
  } finally {
    await app.close();
  }
});