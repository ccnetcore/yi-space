import { expect, test as base, type Page } from '@playwright/test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestElectron } from './launch-electron';

const test = base.extend<{ desktop: Page }>({
  desktop: async ({}, use) => {
    const folder = await mkdtemp(join(tmpdir(), 'yispace-tooltip-'));
    const bootstrap = join(folder, 'bootstrap.cjs');
    await writeFile(
      bootstrap,
      `const {app}=require('electron');app.setPath('userData',${JSON.stringify(join(folder, 'profile'))});app.setAsDefaultProtocolClient=()=>false;require(${JSON.stringify(resolve('dist/main/index.js'))});`,
    );
    const env = { ...process.env, YISPACE_DATA_DIR: join(folder, 'data') } as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    const app = await launchTestElectron({ args: [bootstrap], env });
    try {
      await use(await app.firstWindow());
    } finally {
      await app.close();
    }
  },
});

test('long command details paint above the ACP composer without blocking input', async ({ desktop }) => {
  await expect(desktop.getByText('跳过登录，直接进入')).toBeVisible();
  await desktop.clock.install();
  await desktop.evaluate(() => {
    const fixture = document.createElement('section');
    fixture.style.cssText = 'position: absolute; left: 30%; top: 30%; width: 360px';
    fixture.innerHTML = `
      <div class="acp-operation-row"><span>运行命令</span></div>
      <div class="desktop-composer"><div class="composer-editor"><textarea placeholder="输入 @ 委派"></textarea></div></div>`;
    fixture.querySelector('span')!.title = 'Get-Content src/main/example.ts\n'.repeat(6);
    document.body.append(fixture);
  });
  await desktop.getByText('运行命令', { exact: true }).hover();
  await desktop.clock.runFor(600);
  const tooltip = desktop.locator('.desktop-title-tooltip');
  await expect(tooltip).toBeVisible();
  const input = desktop.getByPlaceholder('输入 @ 委派', { exact: true });
  const point = await input.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.y + 12 };
  });
  expect(
    await tooltip.evaluate((element, point) => {
      element.style.pointerEvents = 'auto';
      const top = document.elementFromPoint(point.x, point.y);
      element.style.removeProperty('pointer-events');
      return top === element;
    }, point),
  ).toBe(true);
  await desktop.mouse.click(point.x, point.y);
  await expect(input).toBeFocused();
  await expect(tooltip).toBeHidden();
});

test('desktop titlebar tooltip follows the theme and suppresses the native title under the pointer', async ({
  desktop,
}) => {
  await expect(desktop.getByText('跳过登录，直接进入')).toBeVisible();
  const button = desktop.getByRole('button', { name: '关闭到托盘', exact: true });
  const tooltip = desktop.locator('.desktop-title-tooltip');
  await expect(button).toHaveAttribute('title', '关闭到托盘');
  await button.locator('svg').hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText('关闭到托盘');
  await expect(button).toHaveAttribute('title', '');
  await expect(button).toHaveAccessibleName('关闭到托盘');
  await expect(button).not.toHaveAttribute('aria-description');

  for (const [theme, background, foreground] of [
    ['dark', 'rgb(31, 31, 31)', 'rgb(245, 245, 245)'],
    ['light', 'rgb(255, 255, 255)', 'rgb(26, 26, 26)'],
  ]) {
    await desktop.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await expect(tooltip).toHaveCSS('background-color', background);
    await expect(tooltip).toHaveCSS('color', foreground);
    await expect(tooltip).toHaveCSS('border-radius', '7px');
  }
  await desktop.mouse.move(0, 100);
  await expect(tooltip).toBeHidden();
  await expect(button).toHaveAttribute('title', '关闭到托盘');
});

test('plain titles handle nested hits, updates, viewport edges, hover persistence and activation', async ({
  desktop,
}) => {
  await expect(desktop.getByText('跳过登录，直接进入')).toBeVisible();
  await desktop.clock.install();
  const title = `Paths\n${'long-file-name/'.repeat(20)}`;
  await desktop.evaluate((value) => {
    const trigger = document.createElement('button');
    trigger.id = 'tooltip-fixture';
    trigger.title = value;
    trigger.setAttribute('aria-label', 'Test action');
    trigger.style.cssText = 'position: fixed; bottom: 1px; right: 1px; z-index: 1500';
    trigger.innerHTML = '<span title="">skip</span><span style="margin: 0 12px">show</span>';
    trigger.onclick = () => (trigger.dataset.clicks = String(Number(trigger.dataset.clicks ?? 0) + 1));
    document.body.append(trigger);
  }, title);
  const trigger = desktop.locator('#tooltip-fixture');
  const tooltip = desktop.locator('.desktop-title-tooltip');
  await trigger.getByText('skip').hover();
  await desktop.clock.runFor(600);
  await expect(tooltip).toBeHidden();
  await expect(trigger).toHaveAttribute('title', title);
  await trigger.getByText('show').hover();
  await desktop.clock.runFor(600);
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText(title);
  await expect(trigger).toHaveAccessibleDescription(title);
  await expect(trigger).toHaveAttribute('title', '');
  await desktop.keyboard.press('Escape');
  await desktop.clock.runFor(600);
  await expect(tooltip).toBeHidden();
  await expect(trigger).toHaveAttribute('title', '');
  await desktop.mouse.move(0, 100);
  await trigger.getByText('show').hover();
  await desktop.clock.runFor(600);
  await expect(tooltip).toBeVisible();

  const bounds = (await tooltip.boundingBox())!;
  const anchor = (await trigger.boundingBox())!;
  const width = await desktop.evaluate(() => innerWidth);
  expect(bounds.x).toBeGreaterThanOrEqual(8);
  expect(bounds.y).toBeGreaterThanOrEqual(8);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 7);
  expect(bounds.y + bounds.height).toBeLessThan(anchor.y);
  await desktop.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await expect(tooltip).toBeVisible();
  await trigger.getByText('show').hover();
  await trigger.evaluate((element) => element.setAttribute('title', '<updated>'));
  await expect(tooltip).toHaveText('<updated>');
  await expect(tooltip.locator('updated')).toHaveCount(0);
  await expect(trigger).toHaveAttribute('title', '');
  await trigger.getByText('show').click();
  await trigger.getByText('show').click();
  await expect(trigger).toHaveAttribute('data-clicks', '2');
  await desktop.clock.runFor(600);
  await expect(tooltip).toBeHidden();
  await expect(trigger).toHaveAttribute('title', '<updated>');

  await desktop.mouse.move(0, 100);
  await trigger.evaluate((element: HTMLButtonElement) => {
    element.disabled = true;
  });
  await trigger.getByText('show').hover();
  await desktop.clock.runFor(600);
  await expect(tooltip).toBeVisible();
  await trigger.evaluate((element) => element.setAttribute('title', ''));
  await expect(tooltip).toBeHidden();
  await expect(trigger).not.toHaveAttribute('aria-description');
  await desktop.mouse.move(0, 100);
  await expect(trigger).toHaveAttribute('title', '');
  await trigger.evaluate((element) => {
    element.setAttribute('title', 'Back again');
    element.removeAttribute('aria-label');
    element.replaceChildren();
  });
  await trigger.hover();
  await desktop.clock.runFor(600);
  await expect(tooltip).toHaveText('Back again');
  await expect(tooltip).toBeVisible();
  await expect(trigger).toHaveAccessibleName('Back again');
  await trigger.evaluate((element) => element.remove());
  await expect(tooltip).toBeHidden();
});

test('keyboard focus shows a tooltip without interfering with dialog Escape', async ({ desktop }) => {
  await desktop.getByText('跳过登录，直接进入').click();
  await desktop.getByRole('button', { name: '设置菜单' }).click();
  await desktop.locator('.nav-menu').getByText('设置', { exact: true }).click();
  const dialog = desktop.getByRole('dialog', { name: '设置', exact: true });
  const close = dialog.getByRole('button', { name: '关闭面板' });
  const tooltip = desktop.locator('.desktop-title-tooltip');
  await desktop.mouse.move(0, 100);
  await dialog.locator('.settings-sidebar').getByRole('button').last().focus();
  await desktop.keyboard.press('Tab');
  await expect(close).toBeFocused();
  expect(await close.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText('关闭面板');
  await expect(close).toHaveAccessibleName('关闭面板');
  await expect(close).toHaveAttribute('title', '关闭面板');
  await desktop.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(tooltip).toBeHidden();
});

async function openContactsRail(desktop: Page) {
  await desktop.getByText('跳过登录，直接进入').click();
  const rail = desktop.locator('.rail');
  await rail.getByRole('button', { name: '通讯录' }).click();
  await desktop.clock.install();
  return {
    rail,
    terminal: rail.getByRole('button', { name: '终端与桌面端' }),
    tasks: rail.getByRole('button', { name: '任务', exact: true }),
    tooltip: desktop.locator('.desktop-title-tooltip'),
  };
}

test('rail tooltips follow direct terminal/task switches without exposing a second native title', async ({
  desktop,
}) => {
  const { rail, terminal, tasks, tooltip } = await openContactsRail(desktop);
  await terminal.locator('svg').hover();
  await desktop.clock.runFor(500);
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText('终端与桌面端');
  await expect(terminal).toHaveAttribute('title', '');
  const first = (await tooltip.boundingBox())!;
  const column = (await rail.boundingBox())!;

  await tasks.locator('svg').hover({ position: { x: 12, y: 3 } });
  await expect(tasks).toHaveAttribute('title', '');
  await expect(terminal).toHaveAttribute('title', '终端与桌面端');
  await desktop.clock.runFor(500);
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText('任务');
  await expect(tasks).toHaveAccessibleName('任务');
  const second = (await tooltip.boundingBox())!;
  const anchor = (await tasks.boundingBox())!;
  expect(first.x).toBeGreaterThanOrEqual(column.x + column.width);
  expect(second.x).toBe(first.x);
  expect(second.y + second.height / 2).toBeCloseTo(anchor.y + anchor.height / 2, 0);
  await desktop.mouse.move(second.x + 3, second.y + second.height / 2, { steps: 8 });
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText('任务');

  await terminal.hover();
  await desktop.clock.runFor(500);
  await expect(tooltip).toHaveText('终端与桌面端');
  await expect(tasks).toHaveAttribute('title', '任务');
  await desktop.keyboard.press('Escape');
  await desktop.clock.runFor(500);
  await expect(tooltip).toBeHidden();
  await expect(terminal).toHaveAttribute('title', '');
  await tasks.click();
  await expect(tasks).toHaveClass(/active/);
  await desktop.clock.runFor(500);
  await expect(tooltip).toBeHidden();
  await expect(tasks).toHaveAttribute('title', '');
  await expect(terminal).toHaveAttribute('title', '终端与桌面端');
  await desktop.mouse.move(0, 100);
  await expect(tasks).toHaveAttribute('title', '任务');
});

test('rail keyboard and mouse hand off the tooltip without reviving a stale trigger', async ({ desktop }) => {
  const { terminal, tasks, tooltip } = await openContactsRail(desktop);
  await desktop.mouse.move(0, 100);
  await desktop.keyboard.press('Tab');
  await expect(terminal).toBeFocused();
  await desktop.clock.runFor(500);
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText('终端与桌面端');
  await expect(terminal).toHaveAttribute('title', '终端与桌面端');
  await terminal.hover();
  await desktop.keyboard.press('Tab');
  await expect(tasks).toBeFocused();
  await desktop.clock.runFor(500);
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText('任务');
  await expect(terminal).toHaveAttribute('title', '');
  const keyboard = (await tooltip.boundingBox())!;

  await terminal.hover({ position: { x: 8, y: 8 } });
  await desktop.clock.runFor(500);
  await expect(tooltip).toHaveText('终端与桌面端');
  await tasks.hover();
  await desktop.clock.runFor(500);
  await expect(tooltip).toHaveText('任务');
  expect(await tooltip.boundingBox()).toEqual(keyboard);
  await desktop.mouse.move(0, 100);
  await desktop.clock.runFor(500);
  await expect(tooltip).toBeHidden();
  await expect(tasks).toHaveAttribute('title', '任务');
});

test('a new title under the open tooltip takes ownership even with identical text', async ({ desktop }) => {
  await expect(desktop.getByText('跳过登录，直接进入')).toBeVisible();
  await desktop.clock.install();
  await desktop.evaluate(() => {
    const stack = document.createElement('div');
    stack.id = 'tooltip-stack';
    stack.style.cssText = 'position: fixed; top: 80px; left: 100px; display: grid; z-index: 1500';
    for (const label of ['first', 'second']) {
      const button = document.createElement('button');
      button.textContent = label;
      button.title = 'Open';
      button.style.height = '36px';
      stack.append(button);
    }
    document.body.append(stack);
  });
  const buttons = desktop.locator('#tooltip-stack button');
  const tooltip = desktop.locator('.desktop-title-tooltip');
  await buttons.first().hover();
  await desktop.clock.runFor(500);
  await expect(tooltip).toBeVisible();
  const previous = (await tooltip.boundingBox())!;
  const next = (await buttons.last().boundingBox())!;
  expect(next.y + next.height / 2).toBeGreaterThan(previous.y);
  expect(next.y + next.height / 2).toBeLessThan(previous.y + previous.height);
  await buttons.last().hover();
  await expect(buttons.first()).toHaveAttribute('title', 'Open');
  await expect(buttons.last()).toHaveAttribute('title', '');
  await desktop.clock.runFor(500);
  await expect(tooltip).toBeVisible();
  expect((await tooltip.boundingBox())!.y).toBeGreaterThan(previous.y);
});
