import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { seedPresetAgents } from '../../src/main/preset-agents';
import { Store } from '../../src/main/store';
import { launchTestElectron } from './launch-electron';

test('group messages render Mermaid offline and copy the original code', async ({}, info) => {
  const data = info.outputPath('data');
  const store = new Store(data);
  const flow = 'flowchart LR\n  A[开始] --> B{审核通过？}\n  B -->|是| C[完成]\n  B -->|否| A';
  const invalid = 'flowchart TD\n  A[未完成';
  const fence = (language: string, source: string) => ['```' + language, source, '```'].join('\n');
  const text = [
    '流程说明',
    fence('mermaid', flow),
    fence('Mermaid', 'sequenceDiagram\n  甲->>乙: 收到'),
    fence('mermaid', invalid),
    fence('ts', 'const answer = 42;'),
  ].join('\n\n');
  seedPresetAgents(store);
  const now = Date.now();
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.settings.learning = { accepted: true };
    const agent = state.agents[0];
    state.conversations.push({
      id: 'charts',
      kind: 'group',
      name: '流程图群聊',
      avatar: agent.avatar,
      members: state.agents.slice(0, 2).map((member) => member.id),
      leaderId: agent.id,
      createdAt: now,
      updatedAt: now,
      readSeq: 0,
    });
    state.messages.push({
      id: 'charts-answer',
      conversationId: 'charts',
      seq: 1,
      sender: 'agent',
      senderId: agent.id,
      senderName: agent.name,
      avatar: agent.avatar,
      createdAt: now,
      kind: 'text',
      attachments: [],
      mentions: [],
      text,
    });
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = async (value) => {
        (globalThis as any).copiedDiagram = value;
      };
    });
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.context().setOffline(true);
    await page.locator('.sidebar-list .list-item').filter({ hasText: '流程图群聊' }).click();
    const bubble = page.locator('#message-charts-answer .bubble');
    const blocks = bubble.locator('.copyable-code');
    await expect(blocks).toHaveCount(4);
    await expect(bubble.locator('.mermaid-diagram img')).toHaveCount(2);
    const chart = blocks.first().getByRole('img', { name: 'Mermaid' });
    await expect(chart).toBeVisible();
    await expect(blocks.first().locator('pre')).toHaveCount(0);
    await expect
      .poll(() => chart.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
    const svg = decodeURIComponent((await chart.getAttribute('src'))!);
    expect(svg).toContain('mermaid-flowchart');
    expect(svg).toContain('审核通过');
    expect(await bubble.evaluate((box) => box.scrollWidth <= box.clientWidth + 1)).toBe(true);
    await blocks.first().getByRole('button', { name: '复制代码' }).click();
    expect(await app.evaluate(() => (globalThis as any).copiedDiagram)).toBe(flow + '\n');
    await chart.click();
    await expect(page.locator('.image-viewport img')).toBeVisible();
    await page.getByRole('button', { name: '关闭图片预览' }).click();
    await expect(blocks.nth(2).locator('pre')).toHaveText(invalid);
    await expect(blocks.nth(3).locator('.hljs-keyword')).toHaveText('const');
    const dark = await chart.getAttribute('src');
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
    });
    await expect.poll(() => chart.getAttribute('src')).not.toBe(dark);
    await expect(chart).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
