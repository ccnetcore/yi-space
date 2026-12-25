import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { LocalTools } from '../../src/main/local-tools';
import { Store } from '../../src/main/store';
import type { AcpSnapshot } from '../../src/shared/workbench';
import { launchTestElectron } from './launch-electron';

test('real codex-acp answers a blocked turn and accepts an async write-in after the turn ends', async () => {
  test.setTimeout(90000);
  const tools = await new LocalTools().inspect();
  test.skip(!tools.codex || !tools.adapter, 'Requires local Codex and codex-acp');
  const root = mkdtempSync(join(tmpdir(), 'yi-acp-questions-'));
  const home = join(root, 'codex'),
    data = join(root, 'data');
  mkdirSync(home);
  let asked = 0;
  const responses: unknown[] = [];
  let finishAsyncTurn!: () => void;
  const waitingForTest = new Promise<void>((resolve) => {
    finishAsyncTurn = resolve;
  });
  const server = createServer(async (req, res) => {
    if (!req.url?.includes('/responses')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"data":[]}');
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { input } = JSON.parse(Buffer.concat(chunks).toString());
    const last = input.at(-1);
    const prompt = last.type === 'message' ? last.content?.[0]?.text : '';
    const answeringAsync = prompt?.includes('<send_user_message_question_reply>');
    const blocking = prompt === '阻塞测试',
      async = prompt === '异步测试';
    const id = randomUUID();
    if (blocking || async) asked++;
    const item =
      blocking || async
        ? {
            type: 'function_call',
            id,
            call_id: 'call_' + id,
            status: 'completed',
            name: blocking ? 'request_user_input' : 'request_user_input_async',
            arguments: JSON.stringify({
              questions: blocking
                ? [
                    {
                      id: 'path',
                      header: '范围',
                      question: '选哪一项？',
                      options: [
                        { label: '甲', description: '第一个' },
                        { label: '乙', description: '第二个' },
                      ],
                    },
                  ]
                : [{ title: '还有什么要求？', options: ['沿用默认'] }],
            }),
          }
        : {
            type: 'message',
            id,
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: answeringAsync ? '已按补充要求继续' : '模拟模型收到输入', annotations: [] }],
          };
    if (last.type === 'function_call_output' || answeringAsync)
      responses.push(last);
    if (
      last.type === 'function_call_output' &&
      input.some((item: { name?: string }) => item.name === 'request_user_input_async')
    )
      await waitingForTest;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (type: string, data: object) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
    const response = { id: 'r_' + id, object: 'response', status: 'in_progress', output: [] };
    emit('response.created', { response });
    emit('response.output_item.added', {
      output_index: 0,
      item: { ...item, status: 'in_progress', ...(item.arguments ? { arguments: '' } : { content: [] }) },
    });
    if (item.arguments) {
      emit('response.function_call_arguments.delta', { item_id: id, output_index: 0, delta: item.arguments });
      emit('response.function_call_arguments.done', {
        item_id: id,
        output_index: 0,
        arguments: item.arguments,
      });
    }
    if (item.content) emit('response.output_text.delta', { item_id: id, output_index: 0, content_index: 0, delta: item.content[0].text });
    emit('response.output_item.done', { output_index: 0, item });
    emit('response.completed', {
      response: {
        ...response,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      },
    });
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  let app: Awaited<ReturnType<typeof launchTestElectron>> | undefined;
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture port');
    writeFileSync(
      join(home, 'config.toml'),
      [
        'model = "gpt-6.2-sol"',
        'model_provider = "fixture"',
        'check_for_update_on_startup = false',
        '[model_providers.fixture]',
        'name = "fixture"',
        'wire_api = "responses"',
        'supports_websockets = false',
        'requires_openai_auth = false',
        'base_url = "http://127.0.0.1:' + address.port + '/v1"',
      ].join('\n'),
    );
    const store = new Store(data);
    store.mutate((s) => {
      s.settings.onboarded = true;
      s.terminalProjects.push({ id: 'project', name: '提问测试', workspace: root });
      s.terminals.push({
        id: 'qa',
        name: 'Codex',
        engine: 'codex',
        mode: 'acp',
        projectId: 'project',
        workspace: root,
        createdAt: 1,
        updatedAt: 1,
      });
      s.settings.terminalTabs = { ids: ['qa'], selected: 'qa' };
    });
    store.close();
    const env = {
      ...process.env,
      YISPACE_DATA_DIR: data,
      CODEX_HOME: home,
      CODEX_ACP_PROMPT_SUGGESTIONS: 'false',
    } as Record<string, string>;
    for (const key of [
      'ELECTRON_RUN_AS_NODE',
      'CODEX_SQLITE_HOME',
      'CODEX_CONFIG',
      'OPENAI_API_KEY',
      'CODEX_API_KEY',
    ])
      delete env[key];
    app = await launchTestElectron({ args: [resolve('.')], env });
    const page = await app.firstWindow();
    const state = () => page.evaluate(() => window.yispace.call<AcpSnapshot>('terminal.acp.state', 'qa'));
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'ACP 编程指令' });
    await expect.poll(async () => (await state())?.connected, { timeout: 30000 }).toBe(true);
    await input.fill('阻塞测试');
    await input.press('Enter');
    const card = page.getByRole('form', { name: 'Codex 提问' });
    await expect(card).toContainText('等待你回答');
    await card.getByRole('radio', { name: /乙/ }).check();
    const first = (await state()).questions![0].id;
    await card.getByRole('button', { name: '提交回答' }).click();
    await expect.poll(() => JSON.stringify(responses)).toContain('乙');
    await expect.poll(async () => (await state()).working).toBe(false);
    await expect(
      page.evaluate(
        (requestId) =>
          window.yispace.call('terminal.acp.answer', {
            id: 'qa',
            requestId,
            answers: { path: '甲' },
          }),
        first,
      ),
    ).rejects.toThrow('这个问题已结束');
    await input.fill('异步测试');
    await input.press('Enter');
    await expect(card).toContainText('Codex 仍在运行，可随时回答');
    await input.fill('保留在输入框的草稿');
    finishAsyncTurn();
    await expect(card).toContainText('可继续回答', { timeout: 15000 });
    await expect(input).toBeEnabled();
    await card.getByRole('textbox', { name: '其他回答或补充说明' }).fill('请附示例');
    await card.getByRole('button', { name: '提交回答' }).click();
    await expect(card).toHaveCount(0);
    await expect.poll(() => JSON.stringify(responses)).toContain('请附示例');
    await expect(page.locator('.acp-answer').last()).toContainText('已按补充要求继续');
    await expect(input).toHaveValue('保留在输入框的草稿');
    expect(asked).toBe(2);
    expect((await state()).queued).toEqual([]);
  } finally {
    finishAsyncTurn();
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
