import { expect, test } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { addMessage, Store } from '../../src/main/store';
import { launchTestElectron } from './launch-electron';

test('exports only the selected direct or group conversation and handles cancellation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-chat-export-'));
  const store = new Store(root);
  store.mutate((state) => {
    state.settings.onboarded = true;
    for (const kind of ['direct', 'group'] as const) {
      state.conversations.push({
        id: kind,
        name: `会话:${kind}`,
        kind,
        members: [],
        leaderId: '',
        avatar: '',
        createdAt: 1,
        updatedAt: 1,
        readSeq: 0,
      });
      const message = addMessage(state, {
        conversationId: kind,
        sender: 'user',
        senderId: 'user',
        senderName: '小明',
        avatar: '',
        kind: 'text',
        text: `内容-${kind}`,
        attachments: [],
        mentions: ['all'],
        capabilityNames: ['review'],
      });
      state.attachments.push({
        id: kind,
        name: `${kind}.txt`,
        path: join(root, 'private.txt'),
        kind: 'text',
        size: 1,
        mime: 'text/plain',
      });
      addMessage(state, {
        conversationId: kind,
        sender: 'agent',
        senderId: 'agent',
        senderName: '助手',
        avatar: '',
        kind: 'text',
        text: '```ts\nconst answer = 42;\n```',
        attachments: [kind],
        mentions: [],
        quote: { messageId: message.id, summary: '小明：提问' },
      });
    }
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    for (const kind of ['direct', 'group']) {
      await page.locator(`[data-conversation-id="${kind}"] .conversation-open`).click();
      await page.getByRole('button', { name: '成员与会话详情' }).click();
      const button = page.getByRole('button', { name: '导出会话', exact: true });
      const file = join(root, `${kind}.md`);
      await app.evaluate(({ dialog }, path) => {
        let cancel = true;
        dialog.showSaveDialog = async () => {
          const canceled = cancel;
          cancel = false;
          return { canceled, filePath: path };
        };
      }, file);
      await button.click();
      await expect(button).toBeEnabled();
      expect(existsSync(file)).toBe(false);
      await button.click();
      await expect.poll(() => existsSync(file)).toBe(true);
      await expect(button).toBeEnabled();
      const markdown = readFileSync(file, 'utf8');
      expect(markdown).toContain(`# 会话:${kind}`);
      expect(markdown).toContain(`@所有人 $review\n\n内容-${kind}`);
      expect(markdown).toContain('> 小明：提问\n\n```ts\nconst answer = 42;\n```');
      expect(markdown).toContain(`附件：${kind}.txt`);
      expect(markdown).not.toContain('private.txt');
      expect(markdown).not.toContain(kind === 'direct' ? '内容-group' : '内容-direct');
      await page.getByRole('button', { name: '关闭成员面板' }).click();
    }
  } finally {
    await app.close();
  }
});
