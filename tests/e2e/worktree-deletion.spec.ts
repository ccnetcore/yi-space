import { expect, test } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';
import { worktreeFixture } from '../worktree-delete-fixture';
import { launchTestElectron } from './launch-electron';

test('permanent deletion is a separate linked-only action in both session menus with explicit consent', async () => {
  const fixture = worktreeFixture();
  const { main, root, data, path, git, branch, branches } = fixture;
  const keep = join(root, 'keep');
  git(main, 'worktree', 'add', '-q', '-b', 'keep', '--', keep);
  git(path, 'commit', '-qm', 'unique', '--allow-empty');
  writeFileSync(join(path, 'private.txt'), 'not committed');
  const store = new Store(data);
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.settings.learning = { accepted: true };
    state.terminalProjects.push({ id: 'project', name: '主项目', workspace: main });
    for (const [id, workspace] of [
      ['main', main],
      ['target', path],
      ['keep', keep],
    ]) {
      state.terminals.push({
        id,
        workspace,
        projectId: 'project',
        name: id,
        engine: 'codex',
        mode: 'terminal',
        target: { kind: 'powershell' },
        createdAt: 1,
        updatedAt: 1,
      });
    }
    state.settings.terminalTabs = { ids: ['main', 'target'], selected: 'target' };
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: data, CODEX_HOME: join(root, 'codex') } as Record<
    string,
    string
  >;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.OPENAI_API_KEY;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const toggle = page.locator('.project-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const target = page.locator('.project-session[title="target"]');
    await expect(target.locator('.worktree-tag')).toBeVisible({ timeout: 15000 });
    const status = async () =>
      (await snapshot()).terminalProcesses.find((item) => item.id === 'target')?.status;
    await expect.poll(status).toBe('running');
    await page.getByRole('tab', { name: '源代码管理' }).click();
    await expect
      .poll(async () => (await snapshot()).repositories.find((item) => item.path === path)?.worktreeSessionId)
      .toBe('target');
    await page.getByRole('tab', { name: '文件', exact: true }).click();
    const menu = page.getByRole('menuitem');
    await page.locator('.project-session[title="main"]').click({ button: 'right' });
    await expect(menu.last()).toHaveText('删除');
    await page.keyboard.press('Escape');
    const confirm = page.getByRole('dialog', { name: '彻底删除 Worktree？' });
    const open = async () => {
      await expect(menu.last()).toHaveText('Worktree 彻底删除');
      expect((await menu.allTextContents()).slice(-2)).toEqual(['删除', 'Worktree 彻底删除']);
      await menu.last().click();
      await expect(confirm).toContainText(path);
      await expect(confirm).toContainText(branch);
      await expect(confirm).toContainText('target');
      await expect(confirm).toContainText('不可撤销');
      await expect(confirm.getByRole('alert')).toContainText('未跟踪');
      await expect(confirm.getByRole('alert')).toContainText('尚未合入');
    };
    await target.click({ button: 'right' });
    await open();
    await confirm.getByRole('button', { name: '取消' }).click();
    expect(await status()).toBe('running');
    expect((await snapshot()).terminals).toHaveLength(3);
    expect(branches()).toContain(branch);
    expect(readFileSync(join(path, 'private.txt'), 'utf8')).toBe('not committed');
    await page.getByRole('tab', { name: /^target/ }).click({ button: 'right' });
    await open();
    const remove = confirm.getByRole('button', { name: '确认彻底删除' });
    await expect(remove).toBeDisabled();
    await confirm.getByRole('textbox').fill('main');
    await expect(remove).toBeDisabled();
    await confirm.getByRole('textbox').fill(branch);
    await remove.click();
    await expect(confirm).toHaveCount(0, { timeout: 15000 });
    await expect(target).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /^target/ })).toHaveCount(0);
    expect(await status()).toBeUndefined();
    expect((await snapshot()).repositories.some((item) => item.path === path)).toBe(false);
    expect(existsSync(path)).toBe(false);
    expect(branches()).not.toContain(branch);
    await page.locator('.project-session[title="keep"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除', exact: true }).click();
    await page.getByRole('dialog', { name: '删除会话？' }).getByRole('button', { name: '确认删除' }).click();
    await expect(page.locator('.project-session[title="keep"]')).toHaveCount(0);
    expect((await snapshot()).terminals.map((record) => record.id)).toEqual(['main']);
    expect(readFileSync(join(keep, 'source.txt'), 'utf8')).toBe('base');
    expect(branches()).toEqual(['keep', 'main']);
  } finally {
    await app.close();
    fixture.dispose();
  }
});
