import { expect, test } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestElectron } from './launch-electron';

test('AI tool defaults align across engines and stack on narrow screens', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace-ai-tools-layout-'));
  const boot = join(root, 'boot.cjs');
  writeFileSync(
    boot,
    `require('electron').app.setAsDefaultProtocolClient = () => false;
     require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [boot], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '跳过登录，直接进入' }).click();
    const sidebar = page.locator('.settings-sidebar');
    const grids = page.locator('.ai-tool-defaults-grid');
    const checkLayout = async (width: number, stacked = false) => {
      await app.evaluate(({ BrowserWindow }, width) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setMinimumSize(580, 600);
        win.setContentSize(width, 760);
      }, width);
      await page.waitForFunction((width) => Math.abs(innerWidth - width) <= 1, width);
      await expect(grids).toHaveCount(3);
      const layouts = await grids.evaluateAll((grids) => {
        const bounds = (element: Element) => {
          const { top, bottom, left, right } = element.getBoundingClientRect();
          return { top, bottom, left, right };
        };
        return grids.map((grid) => ({
          engine: grid.closest('section')!.getAttribute('aria-label'),
          overflow: grid.scrollWidth - grid.clientWidth,
          fields: Array.from(grid.children, (field) => ({
            title: bounds(field.querySelector('span')!),
            control: bounds(field.querySelector('input, select')!),
          })),
        }));
      });
      for (const { engine, overflow, fields } of layouts) {
        const [model, reasoning] = fields;
        const check = `${engine} at ${width}px`;
        expect(overflow, check).toBeLessThanOrEqual(1);
        for (const { title, control } of fields) {
          expect(control.top - title.bottom, check).toBeCloseTo(5, 0);
        }
        if (stacked) {
          expect(reasoning.title.top, check).toBeGreaterThan(model.control.bottom);
          expect(reasoning.control.left, check).toBeCloseTo(model.control.left, 0);
          expect(reasoning.control.right, check).toBeCloseTo(model.control.right, 0);
        } else {
          expect(reasoning.control.left, check).toBeGreaterThan(model.control.right);
          for (const edge of ['top', 'bottom'] as const) {
            expect(model.title[edge], check).toBeCloseTo(reasoning.title[edge], 0);
            expect(model.control[edge], check).toBeCloseTo(reasoning.control[edge], 0);
          }
        }
      }
    };

    await sidebar.getByRole('button', { name: 'AI 工具管理', exact: true }).click();
    await checkLayout(1120);
    const model = grids.first().locator('input');
    await model.fill('x'.repeat(1025));
    const alert = grids.first().getByRole('alert');
    await expect(alert).toBeVisible();
    await checkLayout(1120);
    const inputBounds = await model.boundingBox();
    expect((await alert.boundingBox())!.y).toBeGreaterThan(inputBounds!.y + inputBounds!.height);
    await model.fill('default');
    await expect(alert).toHaveCount(0);
    await sidebar.getByRole('button', { name: '外观', exact: true }).click();
    await page.getByLabel('语言', { exact: true }).selectOption('en-US');
    await sidebar.getByRole('button', { name: 'AI Tools', exact: true }).click();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '20px';
    });
    await checkLayout(660);
    await checkLayout(600, true);
  } finally {
    await app.close();
  }
});
