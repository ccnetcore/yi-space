import type { Locator, Page } from '@playwright/test';
export async function createProject(page: Page, name: string, path: string) {
  await page.getByRole('button', { name: '新增项目', exact: true }).click();
  const form = page.getByRole('dialog', { name: '新增项目' });
  await form.getByLabel('项目名称').fill(name);
  await form.getByLabel('工作目录').fill(path);
  await form.getByRole('button', { name: '创建项目' }).click();
}
type SessionChoiceGroup = '终端' | '桌面端' | 'ACP api' | '远程模式' | '从终端恢复' | '旧会话恢复';
export async function projectChoice(
  page: Page,
  project: string,
  group: SessionChoiceGroup,
  engine = 'Codex Cli',
) {
  await page.getByRole('button', { name: '在' + project + '中新增', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新增会话 · ' + project });
  const engineLabel = engine === 'Antigravity CLI' ? 'Antigravity Cli' : engine;
  if (group === 'ACP api' || group === '远程模式') {
    await dialog
      .getByRole('group', { name: '远程模式', exact: true })
      .getByRole('button', { name: engineLabel })
      .click();
  } else {
    await dialog
      .getByRole('group', { name: '本地模式', exact: true })
      .getByRole('button', { name: engineLabel, exact: true })
      .click();
    const launchLabel = group === '桌面端' ? '桌面端' : group === '终端' ? '终端' : '旧会话恢复';
    await dialog
      .getByRole('group', { name: '启动方式', exact: true })
      .getByRole('button', { name: new RegExp('^' + launchLabel) })
      .click();
  }
  await dialog.getByRole('button', { name: '启动', exact: true }).click();
}

export async function hoverDockGuide(page: Page, tab: Locator, pane: Locator, side: string, scope: 'pane' | 'workspace' = 'pane') {
  const from = await tab.boundingBox();
  const surface = await pane.locator('.dock-surface').boundingBox();
  if (!from || !surface) throw Error('Missing drag source or destination pane');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  // Cross Chromium's drag threshold on the tab before entering the destination.
  await page.mouse.move(from.x + from.width / 2 + 9, from.y + from.height / 2, { steps: 3 });
  const x = surface.x + surface.width / 2;
  const y = surface.y + surface.height / 2;
  await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.move(x + 1, y);
  const container = scope === 'workspace' ? page.locator('.workspace-dock') : pane;
  const guide = container.locator(`.dock-guides-${scope} [data-dock-side="${side}"]`);
  await guide.waitFor();
  const bounds = await guide.boundingBox();
  if (!bounds) throw Error('Missing dock guide');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 3 });
  await page.mouse.move(bounds.x + bounds.width / 2 + 1, bounds.y + bounds.height / 2);
  return guide;
}