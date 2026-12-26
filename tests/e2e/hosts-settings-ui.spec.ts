import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('redesigned settings modal, host profile avatar/name, and grouped connection modes work smoothly', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace-hosts-ui-'));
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

    // Skip onboarding -> dismiss initial learning challenge popup
    await page.getByRole('button', { name: '使用 API Key 登录', exact: true }).click();
    await page.getByRole('button', { name: '跳过登录，直接进入' }).click();
    await expect(page.getByRole('button', { name: '聊天', exact: true })).toBeVisible();
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '后续我再研究看看' }).click();

    // Verify Git menu item is removed from main navigation
    await expect(page.locator('nav').getByRole('button', { name: 'Git', exact: true })).toHaveCount(0);

    // Open redesigned settings menu & modal
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await expect(page.getByRole('button', { name: '设置', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '关于与更新', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '问题与反馈', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '设置', exact: true }).click();

    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(settings).toBeVisible();

    // Verify 外观 is first and active by default, 通知 is below 外观, and 学习清单 is at bottom-left
    const sidebarTabs = await settings.locator('aside .settings-sidebar-nav button').allTextContents();
    expect(sidebarTabs).toEqual(['外观', '通知', '模型供应商', 'AI 工具管理', 'YiSpace 主机', 'SSH 管理', '数据管理', '日志', '关于与更新']);
    await expect(settings.locator('aside .settings-sidebar-nav button').first()).toHaveClass(/selected/);
    await expect(settings.locator('aside').getByRole('button', { name: '学习清单', exact: true })).toBeVisible();

    // Verify 默认目录 moved into 数据管理, and 问题与反馈 moved into 关于与更新
    await settings.locator('aside').getByRole('button', { name: '数据管理', exact: true }).click();
    await expect(settings.getByLabel('新联系人的默认工作目录')).toBeVisible();
    await settings.locator('aside').getByRole('button', { name: '关于与更新', exact: true }).click();
    await expect(settings.getByRole('heading', { name: '问题与反馈' })).toBeVisible();

    // Verify fixed height across all sidebar tabs including 通知 and 学习清单
    const heights: number[] = [];
    for (const name of ['外观', '通知', '模型供应商', 'AI 工具管理', 'YiSpace 主机', 'SSH 管理', '数据管理', '日志', '关于与更新', '学习清单']) {
      await settings.locator('aside').getByRole('button', { name, exact: true }).click();
      const box = (await settings.boundingBox())!;
      heights.push(Math.round(box.height));
    }
    expect(new Set(heights).size).toBe(1);

    // Go to YiSpace 主机 tab
    await settings.locator('aside').getByRole('button', { name: 'YiSpace 主机', exact: true }).click();
    await expect(settings.getByText('本机信息')).toBeVisible();
    await expect(settings.getByText('连接方式')).toBeVisible();

    // Verify 2 grouped rows (2 direct tabs in row 1, 3 service tabs in row 2) with equal widths per row
    const tabMetrics = await settings.locator('.host-mode-tab').evaluateAll((els) =>
      els.map((el) => {
        const rect = el.getBoundingClientRect();
        return { text: el.textContent?.trim() ?? '', width: Math.round(rect.width), top: Math.round(rect.top) };
      }),
    );
    expect(tabMetrics).toHaveLength(5);
    expect(new Set(tabMetrics.map((m) => m.top)).size).toBe(2);
    expect(Math.abs(tabMetrics[0].width - tabMetrics[1].width)).toBeLessThanOrEqual(2);
    expect(Math.abs(tabMetrics[2].width - tabMetrics[3].width)).toBeLessThanOrEqual(2);
    expect(Math.abs(tabMetrics[3].width - tabMetrics[4].width)).toBeLessThanOrEqual(2);
    await expect(settings.getByRole('tab', { name: /连接其他YiSpace主机/ })).toContainText('未连接');
    await expect(settings.getByRole('tab', { name: /开放当前YiSpace主机/ })).toContainText('未开启');
    await expect(settings.getByRole('tab', { name: /YiSpace Web/ })).toContainText('未连接');

    // Test all 5 connection modes + animated diagrams
    const modeExpectations: Array<[string, string, boolean]> = [
      ['连接其他YiSpace主机', '主动直连其他 YiSpace 主机', true],
      ['开放当前YiSpace主机', '开放当前主机供其他设备连接', true],
      ['YiSpace Web', '用浏览器访问这台电脑的 YiSpace', true],
      ['YiSpace Nat', '双端家用网络 Nat 桥接穿透', false],
      ['YiSpace Cloud', '直连官方云端托管 YiSpace', false],
    ];
    for (const [tabLabel, headline, available] of modeExpectations) {
      await settings.getByRole('tab', { name: new RegExp(tabLabel) }).click();
      await expect(settings.getByText(headline)).toBeVisible();
      await expect(settings.locator('.host-diagram-svg')).toBeVisible();
      if (!available) {
        await expect(settings.getByText(`${tabLabel}模式即将开放`)).toBeVisible();
      }
    }

    // Verify redesigned YiSpace Web progressive form (default URL, aligned inputs, quick paste, security settings)
    await settings.getByRole('tab', { name: /YiSpace Web/ }).click();
    await expect(settings.getByText('服务配置')).toBeVisible();
    await expect(settings.getByText('Web 登录安全设置', { exact: true })).toHaveCount(0);
    await expect(settings.getByRole('button', { name: '联系我们' })).toBeVisible();
    await expect(settings.getByLabel('服务地址')).toHaveValue('https://yispace.chat');

    // Verify 服务地址 and Web 服务授权码 input boxes are vertically aligned
    const serviceOriginBox = (await settings.getByLabel('服务地址').boundingBox())!;
    const serviceInviteBox = (await settings.locator('.host-web-input-wrap').first().boundingBox())!;
    expect(Math.abs(serviceOriginBox.y - serviceInviteBox.y)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(serviceOriginBox.height - serviceInviteBox.height)).toBeLessThanOrEqual(1.5);

    // Quick manual paste is hidden until toggled, then auto-fills & reveals Web 登录安全设置
    await expect(settings.getByLabel('粘贴授权链接')).toHaveCount(0);
    await settings.getByRole('button', { name: '手动粘贴' }).click();
    await settings.getByLabel('粘贴授权链接').fill('yispace://web?url=https%3A%2F%2Fyispace.chat&code=TestAuthCode123456');
    await expect(settings.getByText('已自动识别服务地址与授权码')).toBeVisible();
    await expect(settings.getByLabel('服务地址')).toHaveValue('https://yispace.chat');
    await expect(settings.getByLabel('Web 服务授权码')).toHaveValue('TestAuthCode123456');
    await expect(settings.getByText('Web 登录安全设置', { exact: true })).toBeVisible();

    // Verify 登录用户名 and 登录密码 input boxes are vertically aligned
    const usernameBox = (await settings.getByLabel('登录用户名').boundingBox())!;
    const passwordWrapBox = (await settings.locator('.host-web-account-grid .host-web-input-wrap').boundingBox())!;
    expect(Math.abs(usernameBox.y - passwordWrapBox.y)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(usernameBox.height - passwordWrapBox.height)).toBeLessThanOrEqual(1.5);

    const initialPwd = await settings.locator('.host-web-password-input').inputValue();
    expect(initialPwd.length).toBeGreaterThanOrEqual(12);
    expect(initialPwd).toMatch(/[A-Z]/);
    expect(initialPwd).toMatch(/[a-z]/);
    expect(initialPwd).toMatch(/[^A-Za-z0-9\s]/);
    await settings.getByRole('button', { name: '重新生成密码' }).click();
    const regeneratedPwd = await settings.locator('.host-web-password-input').inputValue();
    expect(regeneratedPwd).not.toBe(initialPwd);
    expect(regeneratedPwd.length).toBeGreaterThanOrEqual(12);

    // Edit local host name + built-in avatar
    await settings.getByRole('button', { name: '修改信息' }).click();
    const profileModal = page.getByRole('dialog', { name: '修改本机信息' });
    await expect(profileModal).toBeVisible();
    await profileModal.getByLabel('主机名称').fill('书房主力机');
    await profileModal.getByRole('button', { name: '选择台式主机头像' }).click();
    await profileModal.getByRole('button', { name: '保存修改' }).click();
    await expect(profileModal).toHaveCount(0);
    await expect(settings.getByText('书房主力机')).toBeVisible();

    // Switch to 开放当前YiSpace主机, toggle ON, verify status badge & hyphenated pairing code
    await settings.getByRole('tab', { name: /开放当前YiSpace主机/ }).click();
    const hostSwitch = settings.getByRole('switch', { name: '开放当前 YiSpace 主机' });
    await expect(hostSwitch).toBeVisible();
    await expect(hostSwitch).toHaveAttribute('aria-checked', 'false');
    await hostSwitch.click();
    await expect(hostSwitch).toHaveAttribute('aria-checked', 'true');
    await expect(settings.getByRole('tab', { name: /开放当前YiSpace主机/ })).toContainText('已开启');
    await expect(settings.getByRole('button', { name: '生成配对码' })).toBeVisible();
    await settings.getByRole('button', { name: '生成配对码' }).click();
    await expect(settings.locator('.host-pair-code-display')).toBeVisible();
    await expect(settings.locator('.host-pair-ticket-qr img')).toBeVisible();
    const pairCodeText = (await settings.locator('.host-pair-code-display').innerText()).trim();
    expect(pairCodeText).toMatch(/^[A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4}){4}$/);

    // Copy pair string, switch to 连接其他YiSpace主机 & test Pair Modal auto-parsing
    await settings.getByRole('button', { name: '一键复制配对口令' }).click();
    await settings.getByRole('tab', { name: /连接其他YiSpace主机/ }).click();
    await settings.getByRole('button', { name: '配对其他YiSpace主机' }).first().click();
    const pairModal = page.getByRole('dialog', { name: '配对其他YiSpace主机' });
    await expect(pairModal).toBeVisible();
    await pairModal.getByRole('button', { name: '从剪贴板粘贴' }).click();
    await expect(pairModal.getByText('已自动识别主机地址与配对码')).toBeVisible();
    await expect(pairModal.getByLabel('20 位配对码')).toHaveValue(pairCodeText);
    const plainCode = pairCodeText.replace(/-/g, '');
    await pairModal.getByPlaceholder('粘贴配对口令', { exact: false }).fill(
      `yispace://pair?url=${encodeURIComponent('wss://example.org:17788/yispace/ws')}&code=${plainCode}`,
    );
    await expect(pairModal.getByLabel('主机地址')).toHaveValue('wss://example.org:17788');
    await expect(pairModal.getByLabel('20 位配对码')).toHaveValue(pairCodeText);
    await pairModal.getByRole('button', { name: '取消' }).click();

    // Verify zero horizontal overflow inside settings content
    const hasHorizontalOverflow = await settings.locator('.settings-content').evaluate((el) => el.scrollWidth > el.clientWidth + 2);
    expect(hasHorizontalOverflow).toBe(false);

    // Check appearance tab & light theme switch
    await settings.locator('aside').getByRole('button', { name: '外观', exact: true }).click();
    await settings.getByLabel('外观', { exact: true }).selectOption('light');
    await settings.getByRole('button', { name: '应用外观', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // Verify Model Provider action buttons layout (Save button is not stretched oversized)
    await settings.locator('aside').getByRole('button', { name: '模型供应商', exact: true }).click();
    const saveBtnBox = (await settings.getByRole('button', { name: '保存配置', exact: true }).boundingBox())!;
    const testBtnBox = (await settings.getByRole('button', { name: '测试连接', exact: true }).boundingBox())!;
    const applyAllBtnBox = (await settings.getByRole('button', { name: '应用到全部 AI 伙伴', exact: true }).boundingBox())!;
    expect(saveBtnBox.width).toBeLessThan(200);
    expect(Math.abs(saveBtnBox.y - testBtnBox.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(testBtnBox.y - applyAllBtnBox.y)).toBeLessThanOrEqual(2);

    // Close settings modal and test OS protocol deep links (yispace://web?... & yispace://pair?...)
    await settings.getByRole('button', { name: '关闭面板' }).click();
    await expect(settings).toHaveCount(0);

    await app.evaluate(({ app: electronApp }) => {
      electronApp.emit(
        'second-instance',
        {} as Electron.Event,
        ['YiSpace.exe', 'yispace://web?url=https%3A%2F%2Fyispace.chat&code=NBKnsAlXrFdOWQL11jLO0aSfWPypOUIn'],
        process.cwd(),
      );
    });
    await expect(settings).toBeVisible();
    await expect(settings.getByLabel('服务地址')).toHaveValue('https://yispace.chat');
    await expect(settings.getByLabel('Web 服务授权码')).toHaveValue('NBKnsAlXrFdOWQL11jLO0aSfWPypOUIn');
    await expect(settings.getByText('Web 登录安全设置', { exact: true })).toBeVisible();

    await app.evaluate(({ app: electronApp }) => {
      electronApp.emit(
        'second-instance',
        {} as Electron.Event,
        ['YiSpace.exe', 'yispace://pair?url=ws%3A%2F%2F192.168.1.3%3A17788%2Fyispace%2Fws&code=MS3D-KY6A-89BB-TUGF-L4AQ'],
        process.cwd(),
      );
    });
    const deepPairModal = page.getByRole('dialog', { name: '配对其他YiSpace主机' });
    await expect(deepPairModal).toBeVisible();
    await expect(deepPairModal.getByLabel('主机地址')).toHaveValue('192.168.1.3:17788');
    await expect(deepPairModal.getByLabel('20 位配对码')).toHaveValue('MS3D-KY6A-89BB-TUGF-L4AQ');
    await deepPairModal.getByRole('button', { name: '取消' }).click();
    await settings.getByRole('button', { name: '关闭面板' }).click();
    await expect(settings).toHaveCount(0);

    await page.getByRole('button', { name: '切换 YiSpace 空间' }).click();
    const switchMenu = page.locator('.host-switch-menu');
    await expect(switchMenu).toBeVisible();
    await expect(switchMenu.getByText('书房主力机')).toBeVisible();
    await expect(switchMenu.getByRole('menuitem', { name: '配对其他YiSpace主机', exact: true })).toBeVisible();
    await expect(switchMenu.getByRole('menuitem', { name: '主机与多端设置', exact: true })).toBeVisible();
    const menuBox = (await switchMenu.boundingBox())!;
    expect(menuBox.width).toBeGreaterThanOrEqual(220);
    expect(menuBox.width).toBeLessThanOrEqual(340);

    expect(consoleErrors).toEqual([]);
  } finally {
    await app.close();
  }
});