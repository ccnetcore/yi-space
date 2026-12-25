import { test, expect } from '@playwright/test';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';
import { launchTestElectron } from './launch-electron';

test('edits inline group members at the caret, dispatches once and restores the bound draft', async ({}, info) => {
  const root = info.outputPath('data');
  const store = new Store(root);
  const names = ['项目经理', 'UIUX设计', '软件工程师'];
  store.mutate(state => {
    state.settings.onboarded = true;
    state.conversations.push({
      id: 'team', kind: 'group', members: ['dev', 'pm', 'ui'], leaderId: 'dev', name: '项目组',
      avatar: '', createdAt: 1, updatedAt: 1, readSeq: 0,
    });
    for (const [index, id] of ['pm', 'ui', 'dev'].entries()) {
      state.agents.push({
        id, name: names[index], avatar: '🤖', model: '', modelPending: true, workspace: join(root, id),
        description: '', personality: '', memoryEnabled: false, revision: 1, deleted: false, createdAt: 1,
      });
    }
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-conversation-id="team"] .conversation-open').click();
    await page.evaluate(() => window.yispace.call('provider.save', {
      name: 'test', baseUrl: 'http://127.0.0.1:1', apiKey: 'local-fixture', models: [], defaultModel: '',
    }));
    const input = page.getByLabel('消息输入');
    await expect(input).toHaveAttribute('placeholder', /输入消息/);
    const marks = page.locator('.chat-mention-backdrop mark');
    const insert = async (index: number) => {
      await page.getByRole('button', { name: '@成员' }).click();
      await page.getByRole('option', { name: new RegExp(names[index]) }).click();
      await expect(input).toBeFocused();
    };
    await input.fill('，规划\n，设计\n，开发');
    await input.press('Control+End');
    await input.press('Home');
    await expect(input).toHaveJSProperty('selectionStart', '，规划\n，设计\n'.length);
    await insert(2);
    await expect(input).toHaveValue('，规划\n，设计\n@软件工程师，开发');
    await input.press('Control+Home');
    await input.pressSequentially('@');
    await page.keyboard.insertText('项目');
    await input.press('Enter');
    await expect(input).toHaveValue('@项目经理，规划\n，设计\n@软件工程师，开发');
    await input.press('ArrowDown');
    await input.press('Home');
    await insert(1);
    await expect(marks).toHaveText(names.map(name => '@' + name));
    await insert(1);
    await expect(marks).toHaveCount(4);
    await input.press('Backspace');
    await expect(marks).toHaveCount(3);
    const text = '@项目经理，规划\n@UIUX设计，设计\n@软件工程师，开发';
    await expect(input).toHaveValue(text);
    await expect(page.locator('.mention-chips')).toHaveCount(0);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(input).toHaveValue('');
    const bubble = page.locator('.mine .bubble').last();
    await expect(bubble.locator('.chat-inline-mention')).toHaveText(names.map(name => '@' + name));
    await expect(bubble.locator('.message-mentions')).toHaveCount(0);
    const snapshot = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(snapshot.messages.at(-1)).toMatchObject({ text, mentions: ['pm', 'ui', 'dev'] });
    expect(snapshot.deliveries.map(item => item.assignedInstructions)).toEqual([['规划'], ['设计'], ['开发']]);
    await page.getByRole('button', { name: '修改并重发此输入' }).click();
    await page.getByRole('button', { name: '恢复并编辑' }).click();
    await expect(input).toHaveValue(text);
    await expect(marks).toHaveText(names.map(name => '@' + name));
    await input.press('Control+Home');
    await input.press('Delete');
    await expect(marks).toHaveText(['@UIUX设计', '@软件工程师']);
    await page.getByRole('checkbox', { name: '发布任务' }).check();
    await page.getByRole('button', { name: '发布任务', exact: true }).click();
    await expect(page.locator('.mine .inline-task')).toHaveCount(2);
    const resent = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(resent.deliveries.map(item => item.agentId)).toEqual(['ui', 'dev']);
  } finally {
    await app.close();
  }
});
