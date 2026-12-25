import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { seedPresetAgents } from '../../src/main/preset-agents';
import { RemoteAcpHistory } from '../../src/main/remote-acp-history';
import { Store } from '../../src/main/store';
import { launchTestElectron } from './launch-electron';

test('chat and ACP render offline math with file-backed KaTeX fonts under the desktop CSP', async ({}, info) => {
  const data = info.outputPath('data');
  const workspace = info.outputPath('workspace');
  mkdirSync(workspace, { recursive: true });
  const text = [
    '价格 $5 和 $10，公式 $E=mc^2$，代码 `$x$`。',
    `长行内式 $${'x'.repeat(160)}$`,
    String.raw`$$\bigg(\frac{a}{b}\bigg)^2$$`,
    `$$\n${'x+'.repeat(100)}1\n$$`,
  ].join('\n\n');
  const store = new Store(data);
  seedPresetAgents(store);
  const now = Date.now();
  store.mutate((state) => {
    state.settings.onboarded = true;
    const agent = state.agents[0];
    state.conversations.push({
      id: 'math',
      kind: 'direct',
      name: '公式测试',
      avatar: agent.avatar,
      members: [agent.id],
      leaderId: agent.id,
      createdAt: now,
      updatedAt: now,
      readSeq: 0,
    });
    state.messages.push({
      id: 'answer',
      conversationId: 'math',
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
    state.terminalProjects.push({ id: 'project', name: '公式项目', workspace });
    state.terminals.push({
      id: 'acp',
      name: '公式历史',
      engine: 'antigravity',
      mode: 'acp',
      projectId: 'project',
      workspace,
      remoteEndpoint: 'https://example.invalid/acp',
      createdAt: now,
      updatedAt: now,
    });
    state.settings.terminalTabs = { ids: ['acp'], selected: 'acp' };
  });
  store.close();
  const historyDir = join(data, 'terminal-state', 'acp');
  mkdirSync(historyDir, { recursive: true });
  const history = new RemoteAcpHistory(join(historyDir, 'history.sqlite'));
  history.save({ id: 'question', kind: 'user', text: '演示公式', createdAt: now });
  history.save({ id: 'answer', kind: 'assistant', text, createdAt: now });
  history.close();

  const boot = info.outputPath('boot.cjs');
  writeFileSync(
    boot,
    `const { app } = require('electron');
    app.setAsDefaultProtocolClient = () => false;
    globalThis.mathFonts = [];
    app.on('session-created', session => {
      session.webRequest.onCompleted(({ resourceType, url }) => {
        if (resourceType === 'font') globalThis.mathFonts.push(url);
      });
    });
    require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [boot], env });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (/font-src|failed to decode downloaded font/i.test(message.text())) errors.push(message.text());
    });
    await page.context().setOffline(true);
    await page.locator('.sidebar-list .list-item').filter({ hasText: '公式测试' }).click();
    for (const selector of ['.bubble', '.acp-answer']) {
      if (selector === '.acp-answer')
        await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
      const answer = page.locator(selector).filter({ hasText: '价格' });
      await expect(answer.locator('.katex')).toHaveCount(4);
      await expect(answer.locator('.katex-display')).toHaveCount(2);
      await expect(answer.locator('code')).toHaveText('$x$');
      await expect(answer).toContainText('价格 $5 和 $10');
      await expect(answer.locator('.katex .delimsizing.size3').first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const wide = answer.locator('.katex-display').last();
      expect(await wide.evaluate((block) => block.scrollWidth > block.clientWidth)).toBe(true);
      expect(await answer.evaluate((box) => box.scrollWidth <= box.clientWidth + 1)).toBe(true);
    }
    const fonts = await page.evaluate(async () => {
      const faces = [...document.fonts].filter((face) => face.family.startsWith('KaTeX_'));
      await Promise.all(faces.map((face) => face.load()));
      return faces.map((face) => face.family);
    });
    expect(fonts).toContain('KaTeX_Size3');
    const urls = await app.evaluate(
      () => (globalThis as typeof globalThis & { mathFonts: string[] }).mathFonts,
    );
    expect(urls).toContainEqual(expect.stringMatching(/^file:.*KaTeX_Size3-.*\.woff2$/));
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
