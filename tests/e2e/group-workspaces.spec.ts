import { expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';
import { launchTestElectron } from './launch-electron';

test('configures multiple group workspaces and persists edits without changing old single-directory groups', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'yispace-group-workspaces-')));
  const data = join(root, 'data');
  const paths = ['前端', '后端 workspace', '排程'].map((name) => join(root, name));
  for (const path of paths) mkdirSync(path);
  const [frontend, backend, jobs] = paths;
  const store = new Store(data);
  store.mutate((state) => { state.settings.onboarded = true; });
  store.close();
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(bootstrap, [
    'const { app, dialog } = require("electron");',
    'app.setAsDefaultProtocolClient = () => false;',
    'const paths = ' + JSON.stringify([...paths, backend, jobs]) + ';',
    'dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths.splice(0, 1) });',
    'require(' + JSON.stringify(resolve('dist/main/index.js')) + ');',
  ].join(';'));
  const app = await launchTestElectron({ args: [bootstrap], env: { ...process.env, YISPACE_DATA_DIR: data } });
  let groupId: string | undefined;
  try {
    const page = await app.firstWindow();
    const create = page.getByRole('button', { name: '创建群聊', exact: true });
    await expect(create).toBeVisible();
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    const [agent] = (await snapshot()).agents.filter((item) => !item.deleted);
    const group = () => snapshot().then((state) => state.conversations.find((room) => room.id === groupId));
    await create.click();
    const form = page.getByRole('dialog', { name: '发起群聊' });
    await form.getByRole('button', { name: agent.name, exact: true }).click();
    await form.getByRole('button', { name: '选择文件夹' }).click();
    await form.getByRole('button', { name: '添加附加工作目录' }).click();
    await expect(form.getByText(backend, { exact: true })).toBeVisible();
    await form.getByRole('button', { name: '添加附加工作目录' }).click();
    await expect(form.getByText(jobs, { exact: true })).toBeVisible();
    await form.getByRole('button', { name: '完成', exact: true }).click();
    await expect(form).toHaveCount(0);
    groupId = (await snapshot()).conversations[0].id;
    expect(await group()).toMatchObject({ workspace: frontend, additionalWorkspaces: [backend, jobs] });

    await page.getByRole('button', { name: '成员与会话详情' }).click();
    const details = page.locator('.conversation-workspace');
    await details.getByRole('button', { name: '移除附加工作目录：' + backend }).click();
    await expect.poll(group).toMatchObject({ workspace: frontend, additionalWorkspaces: [jobs] });
    await details.getByRole('button', { name: '添加附加工作目录' }).click();
    await expect.poll(group).toMatchObject({ workspace: frontend, additionalWorkspaces: [jobs, backend] });
    await details.getByRole('button', { name: '更换工作空间' }).click();
    await expect.poll(group).toMatchObject({ workspace: jobs, additionalWorkspaces: [backend] });

    const rpc = (method: string, input: unknown) => page.evaluate(async ({ method, input }) => {
      try { return await window.yispace.call(method, input); } catch (error) { return String(error); }
    }, { method, input });
    expect(await rpc('conversation.additionalWorkspace', { id: groupId, path: '../unselected' })).toContain('有效的工作空间文件夹');
    const legacy = await rpc('conversation.saveGroup', { name: '单目录群', members: [agent.id], leaderId: agent.id, workspace: frontend });
    expect(legacy).toMatchObject({ workspace: frontend });
    expect(legacy).not.toHaveProperty('additionalWorkspaces');
  } finally {
    await app.close();
  }
  const reopened = new Store(data);
  try {
    expect(reopened.state.conversations.find((room) => room.id === groupId))
      .toMatchObject({ workspace: jobs, additionalWorkspaces: [backend] });
    expect(reopened.state.conversations.find((room) => room.name === '单目录群')).not.toHaveProperty('additionalWorkspaces');
  } finally {
    reopened.close();
  }
});
