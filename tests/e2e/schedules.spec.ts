import { launchTestElectron } from './launch-electron';
import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { Snapshot } from '../../src/shared/types';
import { addMessage, newTask, Store } from '../../src/main/store';

test('task badges aggregate unseen completed runs, chat and ACP tasks and persist scoped reads', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-task-badges-'));
  const store = new Store(root);
  store.mutate(state => {
    state.settings.onboarded = true;
    state.settings.theme = 'dark';
    state.agents.push({
      id: 'agent', name: '执行者', avatar: '', model: '', modelPending: true, workspace: root,
      personality: '', description: '', memoryEnabled: true, revision: 1, deleted: false, createdAt: 1,
    });
    const room = {
      id: 'chat', name: '聊天', avatar: '', kind: 'direct' as const, members: ['agent'], leaderId: 'agent',
      createdAt: 1, updatedAt: 1, readSeq: 0,
    };
    state.conversations.push(room);
    const source = addMessage(state, {
      conversationId: room.id, sender: 'user', senderId: 'user', senderName: '我', avatar: '', text: '整理文档',
      kind: 'task', mentions: [], attachments: [],
    });
    const task = newTask(state, room, source, 'agent');
    task.status = 'completed';
    task.result = '文档完成';
    state.acpTasks.push({
      id: 'desktop', projectId: 'project', creatorId: 'creator', targetId: 'worker', title: '桌面检查',
      prompt: '检查', status: 'completed', attempt: 1, inputId: 'input', order: 0, createdAt: 1, updatedAt: 2,
      result: '检查完成',
    });
    const history = ['first', 'second'].map((id, index) => {
      state.conversations.push({ ...room, id, name: `巡检 · 第 ${index + 1} 次`, scheduleId: 'job' });
      const message = addMessage(state, {
        conversationId: id, sender: 'agent', senderId: 'agent', senderName: '执行者', avatar: '',
        text: '巡检完成', kind: 'text', mentions: [], attachments: [],
      });
      const at = Date.now() - (2 - index) * 600000;
      return { id, conversationId: id, messageId: message.id, at, dueAt: at, status: 'completed' as const };
    });
    state.schedules.push({
      id: 'job', name: '巡检', prompt: '检查', agentId: 'agent', intervalMinutes: 10, maxRuns: 2,
      mode: 'separate', nextAt: 1, paused: false, history,
    });
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    const menu = page.getByRole('button', { name: '任务', exact: true });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
    const total = menu.locator('.unread');
    const types = page.locator('.task-type-switch');
    const list = page.locator('.task-list-summary .unread');
    await expect(total).toHaveText('4');
    await menu.click();
    await expect(types.locator('.unread')).toHaveText(['2', '2']);
    await expect(list).toHaveText('2');
    await expect(page.locator('.task-sources .unread')).toHaveText(['1', '1']);
    await expect(page.locator('.task-list-item .unread')).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath('independent-badges.png') });
    await page.getByRole('textbox', { name: '搜索任务' }).fill('整理文档');
    await expect(list).toHaveText('1');
    await expect(page.locator('.task-sources .unread')).toHaveText(['1']);
    await expect(types.locator('.unread')).toHaveText(['2', '2']);
    await expect(total).toHaveText('4');
    await page.locator('.task-list-item').click();
    await expect(total).toHaveText('3');
    await page.keyboard.press('Escape');
    await page.getByRole('textbox', { name: '搜索任务' }).fill('');
    await page.locator('.task-card', { hasText: '桌面检查' }).click();
    await expect(total).toHaveText('2');
    await page.keyboard.press('Escape');
    await types.getByRole('button', { name: '定时任务' }).click();
    await expect(list).toHaveText('2');
    const job = page.locator('.schedule-list-row .workbench-item');
    await expect(job.locator('.unread')).toHaveText('2');
    await page.getByTitle('查看「巡检」任务详情').click();
    await expect(page.locator('.schedule-history .unread')).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath('task-badges.png') });
    await job.click();
    await expect(total).toHaveText('1');
    await menu.click();
    await expect(job.locator('.unread')).toHaveText('1');
    await page.getByTitle('将当前列表标为已读').click();
    await expect(total).toHaveCount(0);
    await page.reload();
    await expect(menu).toBeVisible();
    await expect(total).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('deletes finished independent tasks from the list and details without opening or removing other tasks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-task-delete-'));
  const store = new Store(root);
  store.mutate(state => {
    state.settings.onboarded = true;
    for (const [id, title, status] of [
      ['done', '文档检查', 'completed'], ['failed', '格式审查', 'failed'], ['waiting', '待确认委派', 'needs_review'],
    ] as const) {
      state.acpTasks.push({
        id, title, status, projectId: 'project', creatorId: 'creator', targetId: 'worker', prompt: title,
        attempt: 1, inputId: `input-${id}`, order: 0, createdAt: 1, updatedAt: 2,
      });
    }
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    const menu = page.getByRole('button', { name: '任务', exact: true });
    await menu.click();
    const cards = page.locator('.task-card-wrap');
    const dialog = page.getByRole('dialog', { name: '删除任务' });
    const confirm = dialog.getByRole('button', { name: '确认删除' });
    await cards.filter({ hasText: '待确认委派' }).getByTitle('删除任务').click();
    await expect(confirm).toBeDisabled();
    await expect(dialog).toContainText('完成或取消任务');
    await page.keyboard.press('Escape');
    await cards.filter({ hasText: '文档检查' }).getByTitle('删除任务').click();
    await expect(dialog).toContainText('文档检查');
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(cards).toHaveCount(3);
    await expect(menu.locator('.unread')).toHaveText('1');
    await page.getByTitle('删除任务「文档检查」').click();
    await confirm.click();
    await expect(cards).toHaveCount(2);
    await expect(menu.locator('.unread')).toHaveCount(0);
    await page.locator('.task-list-item', { hasText: '格式审查' }).click();
    await page.getByRole('dialog', { name: '桌面端委派详情' }).getByTitle('删除任务').click();
    await confirm.click();
    await expect(cards).toHaveCount(1);
    await expect(page.locator('.task-list-item')).toContainText('待确认委派');
  } finally {
    await app.close();
  }
  const reopened = new Store(root);
  try {
    expect(reopened.state.acpTasks.map(task => task.id)).toEqual(['waiting']);
  } finally {
    reopened.close();
  }
});

test('creates a capped schedule and opens its completed turn from history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-schedule-'));
  let calls = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
      /* drain local request */
    }
    if (!req.url?.endsWith('/responses')) {
      res.writeHead(404).end();
      return;
    }
    calls++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (type: string, fields: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    const response = {
      id: 'schedule-response',
      object: 'response',
      model: 'fixture',
      output: [],
      status: 'in_progress',
    };
    const message = {
      id: 'schedule-answer',
      type: 'message',
      role: 'assistant',
      content: [],
      status: 'in_progress',
    };
    event('response.created', { response });
    event('response.output_item.added', { output_index: 0, item: message });
    const text = '定时检查完成';
    event('response.output_text.delta', {
      output_index: 0,
      content_index: 0,
      item_id: message.id,
      delta: text,
    });
    const done = {
      ...message,
      status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }],
    };
    event('response.output_item.done', { output_index: 0, item: done });
    event('response.completed', { response: { ...response, status: 'completed', output: [done] } });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture port missing');
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(
    bootstrap,
    `const {app}=require('electron');app.setPath('userData',${JSON.stringify(join(root, 'profile'))});app.setAsDefaultProtocolClient=()=>false;require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env: Record<string, string> = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<
    string,
    string
  >;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [bootstrap], env });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('button', { name: '跳过登录，直接进入' })).toBeVisible();
    await page.evaluate(
      (baseUrl) =>
        window.yispace.call('provider.save', {
          name: 'local',
          baseUrl,
          apiKey: 'schedule-fixture',
          models: ['fixture'],
          defaultModel: 'fixture',
        }),
      `http://127.0.0.1:${address.port}/v1`,
    );
    const ordinary = await page.evaluate(async () => {
      const snapshot = await window.yispace.call<Snapshot>('snapshot');
      return window.yispace.call<{id: string}>('conversation.direct', snapshot.agents[0].id);
    });
    const rows = page.locator('.conversation-list [data-conversation-id]');
    await page.locator(`[data-conversation-id="${ordinary.id}"] .conversation-open`).click();
    const nav = page.locator('.rail nav');
    const tasks = nav.getByRole('button', { name: '任务', exact: true });
    await expect(nav.getByRole('button', { name: '定时任务', exact: true })).toHaveCount(0);
    await tasks.click();
    const types = page.getByRole('group', { name: '任务类型' });
    const independent = types.getByRole('button', { name: '独立任务' });
    const scheduled = types.getByRole('button', { name: '定时任务' });
    await expect(independent).toHaveAttribute('aria-pressed', 'true');
    const search = page.getByRole('textbox', { name: '搜索任务' });
    await search.fill('巡检');
    await scheduled.click();
    await expect(tasks).toHaveClass(/active/);
    await expect(scheduled).toHaveAttribute('aria-pressed', 'true');
    await expect(search).toHaveCount(0);
    await independent.click();
    await expect(search).toHaveValue('巡检');
    await expect(page.getByRole('button', { name: '创建定时任务' })).toHaveCount(0);
    await scheduled.click();
    await page.getByRole('button', { name: '创建定时任务' }).click();
    const dialog = page.getByRole('dialog', { name: '创建定时任务' });
    await dialog.getByLabel('任务名称').fill('测试巡检');
    await dialog.getByLabel('任务内容').fill('请检查当前时间');
    await dialog.getByLabel('首次执行时间').fill('2025-01-01T09:00');
    await dialog.getByLabel('执行频率').selectOption({ label: '按间隔重复' });
    await dialog.getByLabel('最大执行次数').fill('1');
    await dialog.getByLabel('执行会话').selectOption('shared');
    await dialog.getByRole('button', { name: '创建任务' }).click();
    await expect(page.locator('.schedule-history')).toContainText('已完成', { timeout: 35000 });
    await expect(tasks.locator('.unread')).toHaveText('1');
    await expect(scheduled.locator('.unread')).toHaveText('1');
    await expect(page.locator('.schedule-list-row .unread')).toHaveText('1');
    await expect(page.locator('.schedule-detail')).toContainText('1 / 1');
    const originalHistory = await page.evaluate(async () =>
      (await window.yispace.call<Snapshot>('snapshot')).schedules[0].history);
    await page.getByRole('button', { name: '编辑任务' }).click();
    const editor = page.getByRole('dialog', { name: '编辑定时任务' });
    await editor.getByLabel('首次执行时间').fill('2099-01-01T09:00');
    await editor.getByLabel('执行频率').selectOption({ label: '每天定点' });
    await editor.getByLabel('不限执行次数').check();
    await editor.getByLabel('执行会话').selectOption('separate');
    await editor.getByRole('button', { name: '保存修改' }).click();
    await expect(page.locator('.schedule-detail')).toContainText('1 / 不限');
    const edited = await page.evaluate(async () =>
      (await window.yispace.call<Snapshot>('snapshot')).schedules[0]);
    expect(edited.sharedConversationId).toBeUndefined();
    expect(edited.history).toEqual(originalHistory);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
    await page.getByRole('button', { name: '查看会话' }).click();
    await expect(page.locator('.message-list')).toContainText('定时检查完成');
    await expect(tasks.locator('.unread')).toHaveCount(0);
    const header = page.locator('.schedule-chat-header');
    await expect(header).toContainText('测试巡检');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('测试巡检');
    const backButton = header.getByRole('button', { name: '返回定时任务' });
    await expect(backButton).toHaveText('返回');
    await backButton.click();
    await expect(page.getByRole('region', { name: '定时任务工作台' })).toBeVisible();
    await expect(scheduled).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.schedule-detail')).toContainText('1 / 不限');
    await page.getByRole('button', { name: '聊天', exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toHaveAttribute('data-conversation-id', ordinary.id);
    await expect(rows).toHaveClass(/selected/);
    await tasks.click();
    await expect(scheduled).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', {name: /^测试巡检/}).click();
    await expect(header).toContainText('测试巡检');
    await page.evaluate(async () => {
      const snapshot = await window.yispace.call<Snapshot>('snapshot');
      return window.yispace.call('schedule.create', {
        name:'稍后执行', agentId:snapshot.agents[0].id, prompt:'下一轮', mode:'separate',
        nextAt:Date.now()+86400000, intervalMinutes:0, maxRuns:1,
      });
    });
    await header.getByRole('button', { name: '返回定时任务' }).click();
    await expect(page.getByRole('region', { name: '定时任务工作台' })).toBeVisible();
    await page.getByRole('button', {name:/^稍后执行/}).click();
    await expect(header).toContainText('稍后执行');
    await expect(rows).toHaveCount(0);
    await expect(page.getByText('该定时任务暂无会话')).toBeVisible();
    await header.getByRole('button', { name: '返回定时任务' }).click();
    await expect(page.getByRole('region', { name: '定时任务工作台' })).toBeVisible();
    await expect(scheduled).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '聊天', exact: true }).click();
    await expect(rows).toHaveAttribute('data-conversation-id', ordinary.id);
    expect(calls).toBe(1);
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
