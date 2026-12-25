import { expect, test, type Locator } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import { launchTestElectron } from './launch-electron';

test('previews session moves within a project and pin group, including reduced motion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-session-order-'));
  const data = join(root, 'data');
  const store = new Store(data);
  store.mutate(state => {
    state.settings.onboarded = true;
    for (const id of ['first', 'second']) {
      state.terminalProjects.push({ id, name: id, workspace: root });
    }
    for (const id of ['shell', 'desktop', 'other']) {
      state.terminals.push({
        id, name: id, mode: id === 'desktop' ? 'acp' : 'terminal', engine: 'codex',
        projectId: id === 'other' ? 'second' : 'first', workspace: root, createdAt: 1, updatedAt: 1,
      });
    }
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.bringToFront();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const headings = page.locator('.project-heading');
    await expect(headings).toHaveCount(2);
    for (const toggle of await page.locator('.project-toggle').all()) {
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    }
    const rows = page.locator('.project-session');
    const preview = page.locator('.session-drop-preview');
    const projectPreview = page.locator('.project-drop-preview');
    const drag = async (source: Locator, target: Locator, check: () => Promise<void>) => {
      await source.hover();
      const start = (await source.boundingBox())!;
      const end = (await target.boundingBox())!;
      await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
      await page.mouse.down();
      await page.mouse.move(start.x + start.width / 2 + 24, start.y + start.height / 2, { steps: 6 });
      await expect(page.locator('.project-list[data-reordering]')).toBeVisible();
      await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
      await page.mouse.move(end.x + end.width / 2 + 2, end.y + end.height / 2);
      await check();
      await page.mouse.up();
      await expect(page.locator('.project-list[data-reordering]')).toHaveCount(0);
    };
    const checkPreview = async (name: string, target: Locator) => {
      await expect(preview).toBeVisible();
      await expect(preview).toHaveText(name);
      await expect(preview.locator('span')).toHaveCSS('border-top-style', 'dashed');
      await expect.poll(() => target.evaluate(row => getComputedStyle(row).transform)).not.toBe('none');
      await expect(projectPreview).toHaveCount(0);
    };
    const pin = async (row: Locator) => {
      await row.click({ button: 'right' });
      await page.getByRole('menuitem', { name: '置顶', exact: true }).click();
    };
    await expect(rows).toHaveCount(3);
    await drag(rows.first(), rows.nth(1), async () => {
      await checkPreview('shell', rows.nth(1));
      await expect(rows.nth(1)).toHaveCSS('transition-property', 'transform, opacity');
      await page.keyboard.press('Escape');
    });
    await expect(rows.first()).toContainText('shell');
    await drag(rows.first(), rows.last(), () => expect(preview).toHaveCount(0));
    await drag(rows.first(), rows.nth(1), () => checkPreview('shell', rows.nth(1)));
    await expect(rows.first()).toContainText('desktop');
    await pin(rows.first());
    await expect(rows.first().getByLabel('已置顶')).toBeVisible();
    await drag(rows.first(), rows.nth(1), () => expect(preview).toHaveCount(0));
    await expect(rows.first()).toContainText('desktop');
    await pin(rows.nth(1));
    await expect(rows.first()).toContainText('shell');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await drag(rows.nth(1), rows.first(), async () => {
      await checkPreview('desktop', rows.first());
      await expect(rows.first()).toHaveCSS('transition-duration', '0s');
    });
    await expect(rows.first()).toContainText('desktop');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await drag(headings.first(), headings.last(), async () => {
      await expect(projectPreview).toHaveText('first');
      await expect(preview).toHaveCount(0);
    });
    await expect(headings.first()).toContainText('second');
    await expect(rows.nth(1)).toContainText('desktop');
  } finally {
    await app.close();
  }
});
