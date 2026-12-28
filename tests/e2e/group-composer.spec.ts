import { expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';
import { launchTestElectron } from './launch-electron';

test('group mentions apply to one message while a selected skill stays until removed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-group-composer-'));
  const home = join(root, 'home');
  const skill = join(home, '.codex', 'skills', 'group-review');
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, 'SKILL.md'),
    '---\nname: group-review\ndescription: Review group work\n---\nReview.',
  );
  const store = new Store(root);
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.settings.learning = { accepted: true };
    const members = ['规划', '设计'];
    for (const name of members) {
      state.agents.push({
        id: name,
        name,
        avatar: '🤖',
        model: '',
        modelPending: true,
        workspace: root,
        personality: '',
        description: '',
        memoryEnabled: false,
        revision: 1,
        deleted: false,
        createdAt: 1,
      });
    }
    state.conversations.push({
      id: 'team',
      kind: 'group',
      name: '项目组',
      members,
      leaderId: members[0],
      replyMode: 'mentions',
      avatar: '',
      createdAt: 1,
      updatedAt: 1,
      readSeq: 0,
    });
  });
  store.close();
  const env = {
    ...process.env,
    YISPACE_DATA_DIR: root,
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: join(home, '.codex'),
  } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const boot = join(root, 'boot.cjs');
  writeFileSync(
    boot,
    `const {app} = require('electron'); app.setPath('userData', ${JSON.stringify(join(root, 'profile'))});
     app.setAsDefaultProtocolClient = () => false; require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const app = await launchTestElectron({ args: [boot], env });
  try {
    const page = await app.firstWindow();
    const conversation = page.locator('[data-conversation-id=team] .conversation-open');
    await expect(conversation).toBeVisible();
    await page.evaluate(() =>
      window.yispace.call('provider.save', {
        name: 'test',
        baseUrl: 'http://127.0.0.1:1/v1',
        apiKey: 'fixture',
        models: ['fixture'],
        defaultModel: 'fixture',
      }),
    );
    await conversation.click();
    const input = page.getByLabel('消息输入', { exact: true });
    await expect(input).toHaveAttribute('placeholder', /输入消息/);
    const selection = page.locator('.cap-chips button').filter({ hasText: 'group-review' });
    const send = async () => {
      await input.press('Enter');
      await expect(input).toHaveValue('');
      const snapshot = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
      return snapshot.messages.filter((message) => message.sender === 'user').at(-1)!;
    };
    await input.focus();
    await page.keyboard.insertText('@规划');
    await expect(page.getByRole('option', { name: /规划/ })).toBeVisible();
    await input.press('Enter');
    await expect(input).toHaveValue('@规划');
    await page.keyboard.insertText('确定范围');
    await input.press('Shift+Enter');
    await page.keyboard.insertText('@设计');
    await expect(page.getByRole('option', { name: /设计/ })).toBeVisible();
    await input.press('Enter');
    await expect(input).toHaveValue('@规划确定范围\n@设计');
    await page.keyboard.insertText('画原型');
    const body = await input.inputValue();
    expect(body).toMatch(/^@规划\s*确定范围\n@设计\s*画原型$/);
    await input.press('Control+Home');
    await page.keyboard.insertText('$group-review');
    await page.getByRole('option', { name: /group-review/ }).click();
    const expectedText = '$group-review ' + body;
    await expect(input).toHaveValue(expectedText);
    await expect(page.locator('.chat-mention-backdrop mark.is-capability')).toHaveText('$group-review');
    await expect(selection).toBeVisible();
    const first = await send();
    expect(first.text).toBe(expectedText);
    expect(first.mentions).toEqual(['规划', '设计']);
    expect(first.inlineMentions?.map(({ id, start }) => [id, start])).toEqual([
      ['规划', expectedText.indexOf('@规划')],
      ['设计', expectedText.indexOf('@设计')],
    ]);
    expect(first.inlineCapabilities?.map(({ label, start }) => [label, start])).toEqual([['$group-review', 0]]);
    expect(first.capabilityNames).toEqual(['group-review']);
    await expect(selection).toBeVisible();
    await input.fill('补充背景');
    const second = await send();
    expect(second.mentions).toEqual([]);
    expect(second.capabilityIds).toEqual(first.capabilityIds);
    await selection.click();
    await input.fill('结束');
    const third = await send();
    expect(third.capabilityIds ?? []).toEqual([]);
  } finally {
    await app.close().catch(() => {});
  }
});
