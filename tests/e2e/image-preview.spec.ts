import { test, expect } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import { launchTestElectron } from './launch-electron';

test('chat screenshots can be previewed in a draft and still zoom and pan after sending and reloading', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-image-preview-'));
  const data = join(root, 'data');
  const store = new Store(data);
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.conversations.push({
      id: 'screenshots',
      name: '截图测试',
      kind: 'group',
      avatar: '',
      members: [],
      leaderId: '',
      replyMode: 'mentions',
      createdAt: 1,
      updatedAt: 1,
      readSeq: 0,
    });
  });
  store.close();
  const boot = join(root, 'boot.cjs');
  writeFileSync(
    boot,
    `const {app}=require('electron');app.setPath('userData',${JSON.stringify(join(root, 'profile'))});
    app.setAsDefaultProtocolClient=()=>false;require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = { ...process.env, YISPACE_DATA_DIR: data };
  delete (env as NodeJS.ProcessEnv).ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [boot], env });
  try {
    const page = await app.firstWindow();
    const chat = page.locator('[data-conversation-id="screenshots"] .conversation-open');
    await chat.waitFor();
    await page.evaluate(() => window.yispace.call('provider.save', {
      name: 'test',
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: 'fixture',
      models: ['fixture'],
      defaultModel: 'fixture',
    }));
    await chat.click();
    const composer = page.getByLabel('消息输入', { exact: true });
    const draftFiles = page.locator('.draft-files');
    const draftThumbnail = draftFiles.getByRole('button', { name: '预览图片 截图.png' });
    const preview = page.getByRole('dialog', { name: '图片预览' });
    const image = preview.getByRole('img', { name: '截图.png' });
    await composer.fill('截图草稿');
    await composer.evaluate(async (element) => {
      const canvas = document.createElement('canvas');
      canvas.width = 3200;
      canvas.height = 2400;
      canvas.getContext('2d')!.fillRect(0, 0, 1600, 1200);
      const screenshot = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
      const clip = new DataTransfer();
      clip.items.add(new File([screenshot], '截图.png', { type: 'image/png' }));
      clip.items.add(new File([screenshot], '删除.png', { type: 'image/png' }));
      clip.items.add(new File(['text attachment'], '说明.txt', { type: 'text/plain' }));
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clip, bubbles: true, cancelable: true }));
    });
    await expect(draftThumbnail.getByRole('img')).toHaveJSProperty('naturalWidth', 3200);
    await expect(draftFiles.getByRole('button', { name: /^预览图片/ })).toHaveCount(2);
    await expect(draftFiles.getByText('说明.txt', { exact: true })).toBeVisible();
    await draftThumbnail.click();
    await expect(image).toBeVisible();
    expect((await image.boundingBox())!.width).toBeGreaterThan((await draftThumbnail.boundingBox())!.width);
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(draftThumbnail).toBeFocused();
    await page.keyboard.press('Space');
    await expect(image).toBeVisible();
    await preview.getByRole('button', { name: '关闭图片预览' }).click();
    await expect(preview).toHaveCount(0);
    await expect(composer).toHaveValue('截图草稿');
    await draftFiles.getByRole('button', { name: '移除附件 删除.png' }).click();
    await expect(draftFiles.getByRole('button', { name: '预览图片 删除.png' })).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await draftFiles.getByRole('button', { name: '移除附件 说明.txt' }).click();
    await expect(draftFiles.getByText('说明.txt', { exact: true })).toHaveCount(0);
    await composer.press('End');
    await page.keyboard.insertText('可以继续输入');
    await composer.press('Enter');
    await expect(draftFiles).toHaveCount(0);
    await expect(composer).toHaveValue('');
    await expect(page.locator('.message-list').getByText('截图草稿可以继续输入', { exact: true })).toBeVisible();

    const thumbnail = page.locator('.message-list').getByRole('button', { name: '预览图片 截图.png' });
    const viewport = preview.locator('.image-viewport');
    const bounds = () => image.evaluate((element) => element.getBoundingClientRect().toJSON());
    await expect(thumbnail.getByRole('img')).toHaveJSProperty('naturalWidth', 3200);
    await expect(page.getByRole('button', { name: '打开附件' })).toBeVisible();
    await expect(page.getByRole('button', { name: '定位文件' })).toBeVisible();
    await thumbnail.click();
    await expect(image).toBeVisible();
    const fitted = await bounds();
    const area = (await viewport.boundingBox())!;
    expect(fitted.width).toBeCloseTo(Math.min(area.width, (area.height * 4) / 3), 0);
    expect(fitted.width).toBeGreaterThan((await thumbnail.getByRole('img').boundingBox())!.width);
    await preview.getByRole('button', { name: '放大' }).click();
    expect((await bounds()).width).toBeGreaterThan(fitted.width);
    await preview.getByRole('button', { name: '缩小' }).click();
    expect((await bounds()).width).toBeCloseTo(fitted.width);
    await viewport.hover();
    await page.mouse.wheel(0, -120);
    await expect.poll(async () => (await bounds()).width).toBeGreaterThan(fitted.width);
    await preview.getByRole('button', { name: '原始大小' }).click();
    const original = await bounds();
    expect(original.width).toBeCloseTo(3200, 0);
    await viewport.hover();
    await page.mouse.down();
    await page.mouse.move(area.x + area.width / 2 + 80, area.y + area.height / 2 + 60, { steps: 4 });
    await page.mouse.up();
    expect((await bounds()).left).toBeGreaterThan(original.left);
    expect((await bounds()).top).toBeGreaterThan(original.top);
    await preview.getByRole('button', { name: /复位/ }).click();
    expect(await bounds()).toEqual(fitted);
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(thumbnail).toBeFocused();

    await page.reload();
    await chat.click();
    await expect(thumbnail.getByRole('img')).toHaveJSProperty('naturalWidth', 3200);
    await thumbnail.press('Enter');
    await expect(image).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(preview.getByRole('button', { name: '缩小' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(viewport).toBeFocused();
    for (let count = 0; count < 8; count++) await page.keyboard.press('-');
    await expect(preview.getByRole('button', { name: '缩小' })).toBeDisabled();
    await page.keyboard.press('0');
    expect((await bounds()).width).toBeCloseTo(fitted.width, 0);
    await viewport.dblclick();
    expect((await bounds()).width).toBeCloseTo(3200, 0);
    await page.keyboard.press('ArrowRight');
    expect((await bounds()).left).toBeCloseTo(original.left - 60, 0);
    for (let count = 0; count < 10; count++) await page.keyboard.press('=');
    await expect(preview.getByRole('button', { name: '放大' })).toBeDisabled();
    await expect(preview.locator('output')).toHaveText('800%');
    await page.mouse.click(10, 60);
    await expect(preview).toHaveCount(0);
  } finally {
    await app.close();
  }
});
