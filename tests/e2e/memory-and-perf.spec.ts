import { launchTestElectron } from './launch-electron';
import { expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store, addMessage } from '../../src/main/store';
import { RemoteAcpHistory } from '../../src/main/remote-acp-history';
import type { PerformanceSnapshot } from '../../src/shared/performance-diagnostics';

test('classifies Electron desktop processes under yispace, loads chat traces on demand, and windows large ACP histories', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-mem-perf-'));
  const data = join(root, 'data');
  const workspace = join(root, 'repo');
  mkdirSync(workspace, { recursive: true });

  const store = new Store(data);
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.settings.learning = { accepted: true };
    state.conversations.push({
      id: 'conv-trace-test',
      name: '按需 Trace 验证',
      kind: 'group',
      avatar: '',
      members: [],
      leaderId: '',
      createdAt: 1,
      updatedAt: 1,
      readSeq: 0,
    });
    state.runs.push({
      id: 'run-1',
      agentId: 'agent-1',
      conversationId: 'conv-trace-test',
      status: 'completed',
      model: 'fixture',
      workspace,
      startedAt: 1,
      updatedAt: 5,
      activeTools: [],
    });
    addMessage(state, {
      conversationId: 'conv-trace-test',
      sender: 'user',
      senderId: 'user',
      senderName: '我',
      avatar: '',
      text: '验证按需加载 trace',
      kind: 'text',
      attachments: [],
      mentions: [],
    });
    state.traces.push({
      id: 'trace-1',
      runId: 'run-1',
      at: 2,
      afterMessageSeq: 1,
      kind: 'reasoning',
      title: 'reasoning',
      detail: '按需加载的思考摘要',
      status: 'completed',
    });

    // Seed a remote ACP session with 60 turns (120 message blocks) to verify windowed rendering
    state.terminalProjects.push({
      id: 'proj-1',
      name: 'demo',
      workspace,
      listOrder: 0,
    });
    state.terminals.push({
      id: 'acp-big',
      projectId: 'proj-1',
      name: '超大 ACP 会话',
      engine: 'antigravity',
      mode: 'acp',
      workspace,
      remoteEndpoint: 'http://127.0.0.1:1',
      createdAt: 1,
      updatedAt: 1,
      extraArgs: '',
      listOrder: 0,
    });
    state.settings.terminalTabs = { ids: ['acp-big'], selected: 'acp-big' };
  });
  store.close();

  const histDir = join(data, 'terminal-state', 'acp-big');
  mkdirSync(histDir, { recursive: true });
  const history = new RemoteAcpHistory(join(histDir, 'history.sqlite'));
  for (let i = 1; i <= 60; i++) {
    history.save({ id: `u-${i}`, kind: 'user', text: `用户问题 #${i}`, createdAt: i * 10 });
    history.save({ id: `a-${i}`, kind: 'assistant', text: `助手回答 #${i}`, createdAt: i * 10 + 1 });
  }
  history.close();

  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(
    bootstrap,
    `const {app}=require('electron');app.setPath('userData',${JSON.stringify(join(root, 'profile'))});app.setAsDefaultProtocolClient=()=>false;require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;

  const app = await launchTestElectron({ args: [bootstrap], env });
  try {
    const page = await app.firstWindow();

    // 1. Verify on-demand trace loading still renders reasoning rows in chat
    await page.locator('[data-conversation-id="conv-trace-test"]').click();
    await expect(page.locator('.reasoning-row')).toContainText('按需加载的思考摘要');

    // 2. Verify performance diagnostics classifies Electron desktop processes under yispace (not headless/other)
    const perf = await page.evaluate(() => window.yispace.call<PerformanceSnapshot>('diagnostics.performance'));
    expect(perf.runtimeMode).toBe('desktop');
    const roles = perf.yispaceProcesses.map((p) => p.role);
    expect(roles).toContain('Main');
    expect(roles).toContain('Renderer');
    expect(perf.categories.other.processCount).toBe(0);
    await page.evaluate(() => window.yispace.call('diagnostics.performance.stop'));

    // 3. Verify large ACP session renders only the recent 40-block window initially and expands on demand
    // 3. Verify large ACP session renders only the recent 40-block window initially and expands on demand
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const earlierBtn = page.locator('.acp-earlier-button');
    await expect(earlierBtn).toBeVisible({ timeout: 15000 });
    await expect(earlierBtn).toContainText('还有 80 段');
    await expect(page.locator('.acp-answer')).toHaveCount(20);
    await earlierBtn.click();
    await expect(earlierBtn).toContainText('还有 40 段');
    await expect(page.locator('.acp-answer')).toHaveCount(40);
  } finally {
    await app.close();
  }
});