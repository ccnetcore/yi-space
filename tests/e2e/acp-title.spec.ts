import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import { codexExecutable } from '../fixtures/codex-session';
import { launchTestElectron } from './launch-electron';
import { createProject, projectChoice } from './terminal-project-helpers';

test('desktop ACP shows the first prompt and accepts a generated title from real codex-acp', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'yi-acp-title-'));
  const home = join(root, 'codex');
  const data = join(root, 'data');
  const workspace = join(root, 'workspace');
  mkdirSync(home);
  mkdirSync(workspace);
  const store = new Store(data);
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.settings.learning = { accepted: true };
  });
  store.close();
  const server = createServer(async (request, response) => {
    if (!request.url?.includes('/responses')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: [] }));
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const prompt = body.input.at(-1)?.content?.[0]?.text ?? '';
    const text =
      body.text?.format?.schema?.properties?.title && prompt.includes('需要原生标题')
        ? JSON.stringify({ title: '生成的会话标题' })
        : '已收到指令';
    const id = randomUUID();
    const item = {
      type: 'message',
      id,
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }],
    };
    const result = { id: 'r_' + id, object: 'response', status: 'in_progress', output: [] };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (type: string, fields: object) =>
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    emit('response.created', { response: result });
    emit('response.output_item.added', {
      output_index: 0,
      item: { ...item, status: 'in_progress', content: [] },
    });
    emit('response.output_text.delta', { item_id: id, output_index: 0, content_index: 0, delta: text });
    emit('response.output_item.done', { output_index: 0, item });
    emit('response.completed', { response: { ...result, status: 'completed', output: [item] } });
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  let app: Awaited<ReturnType<typeof launchTestElectron>> | undefined;
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing local model port');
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
        `base_url = "http://127.0.0.1:${address.port}/v1"`,
      ].join('\n'),
    );
    const boot = join(root, 'boot.cjs');
    writeFileSync(
      boot,
      `require('electron').app.setAsDefaultProtocolClient = () => false;
      require(${JSON.stringify(resolve('dist/main/index.js'))});`,
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          ![
            'PATH',
            'ELECTRON_RUN_AS_NODE',
            'CODEX_SQLITE_HOME',
            'CODEX_CONFIG',
            'OPENAI_API_KEY',
            'CODEX_API_KEY',
          ].includes(key.toUpperCase()),
      ),
    ) as Record<string, string>;
    env.Path = resolve('node_modules/.bin') + delimiter + process.env.PATH;
    env.YISPACE_DATA_DIR = data;
    env.CODEX_HOME = home;
    env.CODEX_PATH = codexExecutable;
    env.CODEX_ACP_PROMPT_SUGGESTIONS = 'false';
    app = await launchTestElectron({ args: [boot], env });
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await createProject(page, '命名验证', workspace);
    await projectChoice(page, '命名验证', '桌面端');
    const input = page.getByLabel('ACP 编程指令');
    const send = async (text: string) => {
      await expect(input).toBeEnabled({ timeout: 30000 });
      await input.fill(text);
      const submit = page.getByRole('button', { name: '发送指令', exact: true });
      await expect(submit).toBeEnabled({ timeout: 30000 });
      await submit.click();
      await expect(page.locator('.acp-answer').last()).toContainText('已收到指令', { timeout: 30000 });
    };
    const checkTitle = async (name: string) => {
      await expect(page.locator('.session-tab.current .tab-label')).toHaveText(name, { timeout: 10000 });
      await expect(page.locator('.project-session.selected')).toContainText(name);
    };
    await send('🌱123456789\n   123456789' + '补充说明'.repeat(70));
    await checkTitle('🌱123456789 123456789');
    await page.getByRole('button', { name: '新建对话' }).click();
    await expect(page.getByRole('heading', { name: '在这个工作区开始编程' })).toBeVisible();
    await send('需要原生标题');
    await checkTitle('生成的会话标题');
    await expect(page.locator('.session-tab .tab-label').first()).toHaveText('🌱123456789 123456789');
  } finally {
    await app?.close();
    server.closeAllConnections();
    server.close();
  }
});
