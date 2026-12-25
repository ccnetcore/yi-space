import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';
import { launchTestElectron } from './launch-electron';

test('ACP Git prioritizes filenames and remembers wide workbench panels across window resizes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-acp-git-layout-'));
  const workspace = join(root, 'repo');
  const directory = 'src/modules/payments/application/contracts';
  const path = `${directory}/CreateOrder.ts`;
  mkdirSync(join(workspace, directory), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args,
  ], { cwd: workspace, windowsHide: true });
  git('init');
  writeFileSync(join(workspace, path), 'original\n');
  git('add', '.');
  git('commit', '-m', 'nested file');
  writeFileSync(join(workspace, path), 'updated\n');
  writeFileSync(join(workspace, 'README.md'), 'root file');
  const data = join(root, 'data');
  const store = new Store(data);
  store.mutate(state => {
    state.settings.onboarded = true;
    state.terminalProjects.push({ id: 'project', name: 'test', workspace });
    state.terminals.push({ id: 'acp', projectId: 'project', name: 'fixture', workspace, engine: 'codex', mode: 'acp', createdAt: 1, updatedAt: 1 });
    state.settings.terminalTabs = { ids: ['acp'], selected: 'acp' };
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: data, CODEX_HOME: join(root, 'codex') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.OPENAI_API_KEY;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    const resize = (width: number) => app.evaluate(({ BrowserWindow }, width) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width, height: 800 });
    }, width);
    const drag = async (label: string, delta: number) => {
      const handle = page.getByRole('separator', { name: label, exact: true });
      const box = (await handle.boundingBox())!;
      const start = box.x + box.width / 2;
      await page.mouse.move(start, box.y + 50);
      await page.mouse.down();
      await page.mouse.move(start + delta, box.y + 50, { steps: 8 });
      await page.mouse.up();
    };
    const widths = () => page.evaluate(async () => (await window.yispace.call<Snapshot>('snapshot')).settings.panelWidths);
    await resize(1280);
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const tree = page.locator('.terminal-tree');
    await tree.getByRole('tab', { name: '源代码管理' }).click();
    const file = tree.getByTitle(path, { exact: true });
    await expect(file.locator('.git-file-label > span')).toHaveText(['CreateOrder.ts', directory]);
    await expect(tree.getByTitle('README.md', { exact: true }).locator('.git-file-directory')).toHaveCount(0);
    expect(await file.locator('.git-file-directory').evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    await drag('调整工作区文件宽度', -450);
    await expect.poll(widths).toMatchObject({ terminalTree: 680 });
    await expect(tree).toHaveJSProperty('offsetWidth', 680);
    expect(await file.locator('.git-file-directory').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await resize(940);
    await expect.poll(() => tree.evaluate(node => node.clientWidth)).toBeLessThan(670);
    expect(await page.locator('.workspace-dock').evaluate(node => node.clientWidth)).toBeGreaterThan(0);
    await resize(1280);
    await expect(tree).toHaveJSProperty('offsetWidth', 680);
    await tree.locator('.history-row').first().click();
    await expect(tree.locator('.commit-files .git-file-label > span')).toHaveText(['CreateOrder.ts', directory]);
    await drag('调整工作区文件宽度', 450);
    await drag('调整终端列表宽度', 450);
    await expect.poll(widths).toMatchObject({ terminalList: 680, terminalTree: 230 });
    await expect(page.locator('.terminal-page .workbench-list')).toHaveJSProperty('offsetWidth', 680);
    await tree.getByRole('button', { name: '在 Git 页面中打开' }).click();
    const changes = page.locator('.git-change-list');
    await expect(changes.getByTitle(path, { exact: true }).locator('.git-file-label > span')).toHaveText(['CreateOrder.ts', directory]);
    await drag('调整 Git 文件列表宽度', 340);
    await expect.poll(widths).toMatchObject({ gitChanges: 680 });
    await expect(changes).toHaveJSProperty('offsetWidth', 680);
  } finally {
    await app.close();
  }
});

test('ACP creates and deletes files, protects drafts, restores the index and opens separate commit file diffs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-acp-files-'));
  const data = join(root, 'data');
  const workspace = join(root, 'repo');
  mkdirSync(workspace);
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args,
  ], { cwd: workspace, encoding: 'utf8', windowsHide: true });
  git('init');
  const target = join(workspace, 'one.txt');
  writeFileSync(target, 'first content');
  writeFileSync(join(workspace, 'two.txt'), 'second content');
  git('add', '.');
  git('commit', '-m', 'two files');
  writeFileSync(target, 'staged version');
  git('add', '.');
  writeFileSync(target, 'working version');
  const store = new Store(data);
  store.mutate(state => {
    state.settings.onboarded = true;
    state.terminalProjects.push({ id: 'project', name: 'test', workspace });
    state.terminals.push({ id: 'acp', projectId: 'project', name: 'fixture', workspace, engine: 'codex', mode: 'acp', createdAt: 1, updatedAt: 1 });
    state.settings.terminalTabs = { ids: ['acp'], selected: 'acp' };
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: data, CODEX_HOME: join(root, 'codex') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.OPENAI_API_KEY;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const tree = page.locator('.terminal-tree');
    await tree.getByRole('button', { name: '新建文件' }).click();
    await page.getByLabel('文件名', { exact: true }).fill('new.txt');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    const editor = page.getByLabel('编辑文件内容');
    await editor.fill('my draft');
    const created = tree.locator('.tree-entry').filter({ hasText: 'new.txt' });
    const requestDelete = async () => {
      await created.click({ button: 'right' });
      await page.getByRole('menuitem', { name: '删除文件' }).click();
      await page.getByRole('dialog').getByRole('button', { name: '删除', exact: true }).click();
    };
    await requestDelete();
    await expect(page.getByRole('dialog')).toContainText('未保存');
    await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
    await expect(editor).toHaveValue('my draft');
    await editor.press('Control+s');
    await expect(page.locator('.file-preview > pre')).toHaveText('my draft');
    await requestDelete();
    await expect(created).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'new.txt' })).toHaveCount(0);
    await tree.locator('.tree-entry').filter({ hasText: 'one.txt' }).click();
    await page.getByLabel('编辑文件', { exact: true }).click();
    await editor.fill('not saved');
    await tree.getByRole('tab', { name: '源代码管理' }).click();
    const restore = tree.getByRole('button', { name: '还原未暂存更改 one.txt' });
    const confirm = page.getByRole('dialog').getByRole('button', { name: '还原', exact: true });
    await restore.click();
    await confirm.click();
    await expect(tree.getByRole('alert')).toContainText('未保存');
    await expect(editor).toHaveValue('not saved');
    await editor.press('Control+s');
    await expect(page.locator('.file-preview > pre')).toHaveText('not saved');
    await restore.click();
    await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
    expect(readFileSync(target, 'utf8')).toBe('not saved');
    await restore.click();
    await confirm.click();
    await expect(restore).toHaveCount(0);
    await expect(page.locator('.file-preview > pre')).toHaveText('staged version');
    expect(git('show', ':one.txt')).toBe('staged version');
    await tree.locator('.history-row').first().click();
    const files = tree.locator('.commit-files button');
    await expect(files).toHaveCount(2);
    const diff = page.getByRole('tabpanel', { name: 'Git 对比' });
    await files.first().click();
    await expect(diff).toContainText('first content');
    await expect(diff).not.toContainText('second content');
    await files.last().click();
    await expect(diff).toContainText('second content');
    await expect(diff).not.toContainText('first content');
    await tree.getByRole('button', { name: '在 Git 页面中打开' }).click();
    const gitPage = page.locator('.git-page');
    await gitPage.getByRole('button', { name: '提交记录', exact: true }).click();
    await gitPage.locator('.history-row').first().click();
    await gitPage.locator('.commit-files').getByTitle('one.txt', { exact: true }).click();
    await expect(gitPage.locator('.git-diff')).toContainText('first content');
    await expect(gitPage.locator('.git-diff')).not.toContainText('second content');
  } finally {
    await app.close();
  }
});

test('Git changes confirm and recycle individual untracked and staged additions on both desktop surfaces', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-git-delete-'));
  const workspace = join(root, 'repo');
  const data = join(root, 'data');
  mkdirSync(workspace);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8', windowsHide: true });
  git('init');
  writeFileSync(join(workspace, 'added.txt'), 'staged');
  git('add', 'added.txt');
  writeFileSync(join(workspace, 'new.txt'), 'draft');
  const store = new Store(data);
  store.mutate(state => {
    state.settings.onboarded = true;
    state.terminalProjects.push({ id: 'project', name: 'test', workspace });
    state.terminals.push({ id: 'acp', projectId: 'project', name: 'fixture', workspace, engine: 'codex', mode: 'acp', createdAt: 1, updatedAt: 1 });
    state.settings.terminalTabs = { ids: ['acp'], selected: 'acp' };
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: data, CODEX_HOME: join(root, 'codex') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.OPENAI_API_KEY;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    await app.evaluate(({ shell }, root) => {
      const fs = process.getBuiltinModule('node:fs');
      const path = process.getBuiltinModule('node:path');
      shell.trashItem = async target => {
        if (path.dirname(target) !== fs.realpathSync(path.join(root, 'repo'))) throw new Error('Unexpected target');
        fs.renameSync(target, path.join(root, path.basename(target)));
      };
    }, root);
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const tree = page.locator('.terminal-tree');
    await tree.locator('.tree-entry').filter({ hasText: 'new.txt' }).click();
    await page.getByLabel('编辑文件', { exact: true }).click();
    const editor = page.getByLabel('编辑文件内容');
    await editor.fill('unsaved');
    await tree.getByRole('tab', { name: '源代码管理' }).click();
    const remove = tree.getByRole('button', { name: '删除新增文件 new.txt' });
    const dialog = page.getByRole('dialog', { name: '删除新增文件？' });
    const confirm = dialog.getByRole('button', { name: '移至回收站' });
    await remove.click();
    await expect(dialog).toContainText('new.txt');
    await dialog.getByRole('button', { name: '取消' }).click();
    expect(readFileSync(join(workspace, 'new.txt'), 'utf8')).toBe('draft');
    await remove.click();
    await confirm.click();
    await expect(tree.getByRole('alert')).toContainText('未保存');
    await tree.getByRole('button', { name: '在 Git 页面中打开' }).click();
    const gitPage = page.locator('.git-page');
    await gitPage.getByRole('button', { name: '删除新增文件 new.txt' }).click();
    await confirm.click();
    await expect(gitPage.getByRole('alert')).toContainText('未保存');
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await expect(editor).toHaveValue('unsaved');
    await editor.press('Control+s');
    await expect(page.locator('.file-preview > pre')).toHaveText('unsaved');
    await remove.click();
    await confirm.click();
    await expect(dialog).toBeHidden({ timeout: 15000 });
    await expect(remove).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'new.txt' })).toHaveCount(0);
    expect(readFileSync(join(root, 'new.txt'), 'utf8')).toBe('unsaved');
    expect(git('show', ':added.txt')).toBe('staged');
    await tree.getByRole('button', { name: '在 Git 页面中打开' }).click();
    const staged = page.locator('.git-page').getByRole('button', { name: '删除新增文件 added.txt' });
    await staged.click();
    await expect(dialog).toContainText('取消此文件的暂存');
    await confirm.click();
    await expect(dialog).toBeHidden({ timeout: 15000 });
    await expect(gitPage.getByRole('alert')).toHaveCount(0);
    await expect(staged).toHaveCount(0);
    expect(readFileSync(join(root, 'added.txt'), 'utf8')).toBe('staged');
    expect(git('status', '--porcelain')).toBe('');
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await expect(tree.getByRole('button', { name: '删除新增文件 added.txt' })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('sidebar git branch dropdown merges directly and redirects to Git page on conflict', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-workspace-git-'));
  const data = join(root, 'data');
  const repoPath = join(root, 'repo');
  mkdirSync(repoPath);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
      cwd: repoPath,
      encoding: 'utf8',
    });
  git('init');
  writeFileSync(join(repoPath, 'shared.txt'), 'base\n');
  git('add', '.');
  git('commit', '-m', 'base');
  const mainBranch = git('branch', '--show-current').trim();

  // Clean merge branch
  git('switch', '-c', 'feature/clean');
  writeFileSync(join(repoPath, 'clean.txt'), 'from clean branch\n');
  git('add', '.');
  git('commit', '-m', 'clean feature');

  // Conflicting merge branch
  git('switch', mainBranch);
  git('switch', '-c', 'feature/conflict');
  writeFileSync(join(repoPath, 'shared.txt'), 'incoming conflict\n');
  git('commit', '-am', 'conflict branch edit');

  // Diverge mainBranch on shared.txt
  git('switch', mainBranch);
  writeFileSync(join(repoPath, 'shared.txt'), 'main conflict\n');
  git('commit', '-am', 'main edit');

  const store = new Store(data);
  store.mutate((s) => {
    s.settings.onboarded = true;
    s.terminalProjects.push({ id: 'proj-1', name: 'Git 测试项目', workspace: repoPath });
    s.terminals.push({
      id: 'term-1',
      projectId: 'proj-1',
      name: '终端 1',
      workspace: repoPath,
      engine: 'codex',
      mode: 'terminal',
      createdAt: 1,
      updatedAt: 1,
    });
  });
  store.close();

  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.getByTitle('终端与桌面端', { exact: true }).click();
    await page.locator('.project-toggle', { hasText: 'Git 测试项目' }).click();
    await page.getByRole('button', { name: /终端 1/ }).click();
    await page.getByRole('tab', { name: '源代码管理', exact: true }).click();

    const trigger = page.locator('.source-branch-trigger');
    await expect(trigger).toContainText(mainBranch);
    await expect(page.locator('.source-open-git')).toHaveCount(0);

    // Open branch dropdown and merge feature/clean directly
    await trigger.click();
    const popover = page.locator('.source-branch-popover');
    await expect(popover).toBeVisible();
    await expect(popover).toContainText('当前');
    await expect(popover).not.toContainText('? current');
    await popover.getByRole('button', { name: '合并 feature/clean', exact: true }).click();
    await expect(page.locator('.source-panel [role="status"]')).toContainText('已将 feature/clean 合并到');
    expect(readFileSync(join(repoPath, 'clean.txt'), 'utf8')).toContain('from clean branch');

    // Open branch dropdown and merge feature/conflict -> should auto-open Git page with conflict panel
    await trigger.click();
    await expect(popover).toBeVisible();
    await popover.getByRole('button', { name: '合并 feature/conflict', exact: true }).click();
    const gitPage = page.locator('.git-page');
    await expect(gitPage).toBeVisible();
    await expect(gitPage.locator('.git-conflict-panel')).toBeVisible();
    await expect(gitPage.locator('.git-conflict-file')).toContainText('shared.txt');
    await expect(gitPage.locator('.git-current-branch')).not.toContainText('?');
  } finally {
    await app.close();
  }
});

test('creating a terminal project without picking a path defaults to the user home directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-default-project-home-'));
  const store = new Store(root);
  store.mutate((s) => {
    s.settings.onboarded = true;
  });
  store.close();

  const expectedHome = realpathSync(homedir());
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.getByTitle('终端与桌面端', { exact: true }).click();
    await page.getByTitle('新增项目', { exact: true }).click();
    const form = page.getByRole('dialog', { name: '新增项目' });
    await expect(form.getByLabel('工作目录')).toHaveAttribute('placeholder', homedir());
    await form.getByLabel('项目名称').fill('默认目录项目');
    await form.getByRole('button', { name: '创建项目' }).click();
    await expect(form).toHaveCount(0);

    const projectToggle = page.locator('.project-toggle', { hasText: '默认目录项目' });
    await expect(projectToggle).toBeVisible();
    await expect(projectToggle).toHaveAttribute('title', expectedHome);

    // Creating a second project without choosing a path should also succeed with home directory.
    await page.getByTitle('新增项目', { exact: true }).click();
    await form.getByLabel('项目名称').fill('默认目录项目二');
    await form.getByRole('button', { name: '创建项目' }).click();
    await expect(form).toHaveCount(0);
    await expect(page.locator('.project-toggle', { hasText: '默认目录项目二' })).toHaveAttribute('title', expectedHome);
  } finally {
    await app.close();
  }
});
