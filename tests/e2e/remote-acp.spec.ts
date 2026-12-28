import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestElectron } from './launch-electron';
import { Store } from '../../src/main/store';
import type { TerminalRecord } from '../../src/shared/workbench';

function prepareProfile(data: string) {
  const store = new Store(data);
  store.mutate(state => { state.settings.learning = { accepted: true }; });
  store.close();
}

test('remote ACP connects from its own group, runs a tool once and restores by id', async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), 'YiSpace remote project '));
  execFileSync('git', ['init', '-q'], { cwd: projectRoot });
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base', '--allow-empty'], { cwd: projectRoot });
  const workspace = projectRoot + '-1';
  const data = await mkdtemp(join(tmpdir(), 'YiSpace remote data '));
  prepareProfile(data);
  let key = randomUUID();
  const serverSessions: string[] = [];
  let writes = 0, connections = 0, offline = false;
  let historySent = '';
  let freshContext: unknown;
  let lastSessionTools: { name: string }[] = [];
  const openedModels: string[] = [];
  const openedPaths: string[] = [];
  const selectedModels: string[] = [];
  const selectedLevels: string[] = [];
  let confirmLevel!: () => void;
  const levelGate = new Promise<void>(resolve => { confirmLevel = resolve; });
  const levels = (value: string) => [{ id: 'thinking_level', type: 'select', currentValue: value,
    options: ['low', 'medium', 'high'].map(level => ({ value: level, name: level })) }];
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + key) {
      res.writeHead(401);
      return res.end('{}');
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    const sessionsPath = req.url?.startsWith('/new/acp/api/sessions') ? '/new/acp/api/sessions' : '/prefix/api/sessions';
    if (req.url === sessionsPath) {
      if (offline) { res.writeHead(503); return res.end('{}'); }
      connections++;
      openedModels.push(body.modelId);
      openedPaths.push(sessionsPath);
      lastSessionTools = body.tools;
      const sessionId = randomUUID();
      serverSessions.push(sessionId);
      return res.end(
        JSON.stringify({
          sessionId,
          historyStorage: 'client',
          currentModelId: body.modelId,
          models: [{ id: 'gemini-4-neon' }],
          configOptions: sessionsPath.startsWith('/new/') ? levels('low') : undefined,
        }),
      );
    }
    const sessionId = req.url?.slice(sessionsPath.length + 1).split('/')[0];
    if (!sessionId || !serverSessions.includes(sessionId)) { res.writeHead(404); return res.end('{}'); }
    if (req.url === sessionsPath + '/' + sessionId + '/model') {
      selectedModels.push(body.modelId);
      return res.end(JSON.stringify({ currentModelId: body.modelId, models: [] }));
    }
    if (req.url === sessionsPath + '/' + sessionId + '/config') {
      selectedLevels.push(body.value);
      await levelGate;
      return res.end(JSON.stringify({ currentModelId: openedModels.at(-1), models: [], configOptions: levels(body.value) }));
    }
    if (req.url === sessionsPath + '/' + sessionId + '/turn') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const emit = (name: string, value: unknown) =>
        res.write('event: ' + name + '\ndata: ' + JSON.stringify(value) + '\n\n');
      const call = {
        id: 'write-1',
        name: 'write_file',
        arguments: { path: 'note.txt', content: '工作区文件' },
      };
      if (body.text === '独立会话') {
        freshContext = body.context;
        emit('message', {text:'新的回答'});
        emit('done', {stopReason:'end_turn'});
      } else if (body.text === '继续') {
        historySent = JSON.stringify(body.context);
        emit('message', {text:'接着上次聊天'});
        emit('done',{stopReason:'end_turn'});
      } else if (!body.toolResults) {
        emit('tool_call', call);
        emit('done', { stopReason: 'end_turn', toolCalls: [call] });
      } else {
        writes += body.toolResults.length;
        emit('message', { text: '本地工具已完成' });
        emit('done', { stopReason: 'end_turn' });
      }
    }
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing port');
  const endpoint = 'http://127.0.0.1:' + address.port + '/prefix/api/sessions';
  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const options = process.env.YISPACE_TEST_EXECUTABLE ? {executablePath:process.env.YISPACE_TEST_EXECUTABLE,args:[],env} : {args:[resolve('.')],env};
  let app = await launchTestElectron(options);
  try {
    await app.evaluate(() => {
      const fetchOriginal = globalThis.fetch;
      globalThis.fetch = (input, init) => String(input) === 'https://yxai.chat/prod-api/ai-chat/model'
        ? Promise.resolve(Response.json([
          { modelId:'gemini-4-neon-acp', modelApiType:7 },
          { modelId:'gemini-4-neon', modelApiType:'GenerateContent' },
        ]))
        : fetchOriginal(input, init);
    });
    const page = await app.firstWindow();
    await page.getByText('跳过登录，直接进入').click();
    await page.getByTitle('终端与桌面端', { exact: true }).click();
    await page.getByTitle('新增项目', { exact: true }).click();
    const form = page.getByRole('dialog');
    await form.getByLabel('项目名称').fill('远程测试项目');
    await form.getByLabel('工作目录').fill(projectRoot);
    await form.getByRole('button', { name: '创建项目' }).click();
    await page.getByTitle('新增或恢复会话').click();
    await form.getByRole('button', { name: 'Worktree', exact: true }).click();
    await page.getByRole('dialog', { name: /新增会话/ }).getByRole('group', { name: '远程模式', exact: true }).getByRole('button', { name: /Antigravity/ }).click();
    await page.getByRole('dialog', { name: /新增会话/ }).getByRole('button', { name: '启动', exact: true }).click();
    await expect(form.getByLabel('完整请求路径', {exact:true})).toHaveValue('https://yxai.chat/acp/api/sessions');
    await expect(form.getByLabel('完整请求路径', {exact:true})).toBeDisabled();
    await expect(form.getByLabel('默认模型 ID', {exact:true})).toBeDisabled();
    await form.getByRole('button', {name:'编辑完整请求路径'}).click();
    await form.getByLabel('完整请求路径', {exact:true}).fill(endpoint);
    await form.getByLabel('API Key').fill('invalid');
    await form.getByRole('button', { name: '连接并打开' }).click();
    await expect(form.getByRole('alert')).toContainText('API Key 无效');
    await expect(form.getByText('Worktree 已创建，重试将使用上方目录。')).toBeVisible();
    await form.getByLabel('API Key').fill(key);
    await form.getByRole('button', { name: '连接并打开' }).click();
    await expect(form).toHaveCount(0);
    await expect(page.locator('.project-session .acp-tag')).toHaveText('ACP api');
    await expect(page.locator('.project-session .worktree-tag + .acp-tag')).toHaveText('ACP api');
    const record = await page.evaluate(
      async () => (await window.yispace.call<{ terminals: TerminalRecord[] }>('snapshot')).terminals[0],
    );
    expect(record.remoteEndpoint).toBe(endpoint);
    expect(record.workspace).toBe(workspace);
    expect(record.remotePermission).toBe('full');
    for (const [from, to, value] of [
      ['完全访问', '工作区只读', 'read-only'],
      ['工作区只读', '工作区执行', 'workspace'],
      ['工作区执行', '完全访问', 'full'],
    ]) {
      await page.getByRole('button', { name: '会话权限：' + from, exact: true }).click();
      await page.getByRole('button', { name: to, exact: true }).click();
      await expect(page.getByRole('button', { name: '会话权限：' + to, exact: true })).toBeVisible();
      expect(await page.evaluate(async () =>
        (await window.yispace.call<{ terminals: TerminalRecord[] }>('snapshot')).terminals[0].remotePermission,
      )).toBe(value);
    }
    expect(openedModels).toEqual(['gemini-4-neon-acp']);
    const modelButton = page.getByRole('button', {name:/^选择模型，当前为/});
    await page.evaluate(() => window.yispace.call('provider.models', {baseUrl:'https://yxai.chat/v1',force:true}));
    await modelButton.click();
    const picker = page.locator('.model-picker:popover-open');
    const catalog = picker.getByRole('group', {name:'意心Ai模型库',exact:true});
    await expect(catalog.getByRole('button')).toHaveText(['gemini-4-neon-acp']);
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await app.evaluate(() => {
      const previousFetch = globalThis.fetch;
      globalThis.fetch = (input, init) => String(input) === 'https://yxai.chat/prod-api/ai-chat/model'
        ? Promise.resolve(Response.json([
          { modelId:'gemini-4-carbon-acp', modelApiType:'AntigravityAcp' },
          { modelId:'gemini-4-neon-acp', modelApiType:7 },
          { modelId:'gemini-4-hydrogen-acp', modelApiType:'AntigravityAcp' },
          { modelId:'gemini-4-neon', modelApiType:'GenerateContent' },
        ]))
        : previousFetch(input, init);
    });
    await modelButton.click();
    await expect(catalog.getByRole('button')).toHaveText(['gemini-4-neon-acp']);
    await page.evaluate(() => window.yispace.call('provider.models', {baseUrl:'https://yxai.chat/v1',force:true}));
    await expect(catalog.getByRole('button')).toHaveText([
      'gemini-4-carbon-acp', 'gemini-4-neon-acp', 'gemini-4-hydrogen-acp',
    ]);
    await expect(picker.getByRole('button', {name:'gemini-4-neon',exact:true})).toHaveCount(0);
    await picker.getByRole('button', {name:'gemini-4-carbon-acp',exact:true}).click();
    await expect.poll(() => selectedModels).toEqual(['gemini-4-carbon-acp']);
    expect(record.sessionId).toBeTruthy();
    expect(JSON.stringify(record)).not.toContain(key);
    await page.locator('.project-session').click({button:'right'});
    await page.getByRole('menuitem', {name:'编辑', exact:true}).click();
    await expect(form.getByLabel('API Key')).toHaveValue('');
    await expect(form.getByLabel('默认模型 ID', {exact:true})).toHaveValue('gemini-4-neon-acp');
    await form.getByLabel('会话名称').fill('测试 ACP api');
    await form.getByRole('button', {name:'保存'}).click();
    await expect(page.locator('.project-session')).toContainText('测试 ACP api');
    expect(connections).toBe(1);
    await page.locator('.session-tab').first().click({button:'right'});
    await page.getByRole('menuitem', {name:'编辑', exact:true}).click();
    key = randomUUID();
    await form.getByRole('button', {name:'编辑完整请求路径'}).click();
    await form.getByLabel('完整请求路径', {exact:true}).fill(endpoint.replace('/prefix/api/', '/new/acp/api/'));
    await form.getByRole('button', {name:'编辑默认模型 ID'}).click();
    await form.getByLabel('默认模型 ID', {exact:true}).fill('gemini-4-hydrogen-acp');
    await form.getByLabel('API Key').fill(key);
    await form.getByRole('button', {name:'保存'}).click();
    await expect(form).toHaveCount(0);
    await expect.poll(() => connections).toBe(2);
    expect(openedModels.at(-1)).toBe('gemini-4-hydrogen-acp');
    expect(openedPaths.at(-1)).toBe('/new/acp/api/sessions');
    await expect(
      page.evaluate((id) => window.yispace.call('terminal.switch', { id, mode: 'terminal' }), record.id),
    ).rejects.toThrow('远程');
    const effort = page.getByRole('button', { name: /^思考强度，/ });
    await effort.click();
    const slider = page.getByRole('slider', { name: '思考强度' });
    await slider.press('End');
    await expect.poll(() => selectedLevels).toEqual(['high']);
    await slider.press('Home');
    await slider.press('ArrowRight');
    await page.keyboard.press('Escape');
    await expect(effort).toContainText('medium');
    await expect(modelButton).toBeEnabled();
    const composer = page.getByLabel('ACP 编程指令');
    await composer.fill('写入测试');
    await composer.press('Enter');
    expect(selectedLevels).toEqual(['high']);
    expect(writes).toBe(0);
    confirmLevel();
    await expect(page.getByText('本地工具已完成', { exact: true })).toBeVisible();
    expect(selectedLevels).toEqual(['high', 'medium']);
    expect(await readFile(join(workspace, 'note.txt'), 'utf8')).toBe('工作区文件');
    expect(writes).toBe(1);
    await app.close();
    offline = true;
    app = await launchTestElectron(options);
    const restored = await app.firstWindow();
    await restored.getByTitle('终端与桌面端', {exact:true}).click();
    await expect(restored.getByText('本地工具已完成', {exact:true})).toBeVisible();
    await expect(restored.getByText('写入测试', {exact:true})).toBeVisible();
    offline = false;
    await restored.evaluate(id=>window.yispace.call('terminal.restart',id), record.id);
    await restored.evaluate(id=>window.yispace.call('terminal.acp.send',{id,text:'继续'}), record.id);
    await expect(restored.getByText('接着上次聊天', {exact:true})).toBeVisible();
    expect(historySent).toContain('写入测试');
    expect(historySent).toContain('本地工具已完成');
    expect(writes).toBe(1);
    expect(connections).toBe(3);
    expect(selectedLevels.at(-1)).toBe('medium');
    expect(openedModels.at(-1)).toBe('gemini-4-hydrogen-acp');
    expect(openedPaths.at(-1)).toBe('/new/acp/api/sessions');
    const exportPath = join(data, '对话.md');
    await app.evaluate(({dialog}, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled:false, filePath });
    }, exportPath);
    const workspaceView = restored.locator('.acp-workspace:visible');
    await workspaceView.getByRole('button', { name:'导出 Markdown' }).click();
    await expect.poll(() => readFile(exportPath, 'utf8').catch(() => '')).toContain('本地工具已完成');
    await workspaceView.getByRole('button', { name:'清屏', exact:true }).click();
    await expect(workspaceView.getByText('写入测试', { exact:true })).toHaveCount(0);
    await expect(workspaceView.getByRole('button', { name:'导出 Markdown' })).toBeDisabled();
    await workspaceView.getByRole('button', { name:'会话权限：完全访问' }).click();
    await restored.getByRole('button', {name:'工作区只读', exact:true}).click();
    const input = workspaceView.getByLabel('ACP 编程指令');
    await input.fill('继续');
    await input.press('Enter');
    await expect(workspaceView.getByText('接着上次聊天', {exact:true})).toBeVisible();
    expect(historySent).toContain('写入测试');
    await workspaceView.getByRole('button', { name:'导出 Markdown' }).click();
    await expect.poll(() => readFile(exportPath,'utf8')).not.toContain('写入测试');
    expect(await readFile(exportPath,'utf8')).toContain('接着上次聊天');

    await workspaceView.getByRole('button', { name:'新建对话' }).click();
    await expect(workspaceView.getByRole('heading', {name:'在这个工作区开始编程'})).toBeVisible();
    const records = await restored.evaluate(async () =>
      (await window.yispace.call<{terminals:TerminalRecord[]}>('snapshot')).terminals);
    expect(records).toHaveLength(2);
    expect(records[1]).toMatchObject({ projectId:record.projectId, workspace, remoteEndpoint:records[0].remoteEndpoint,
      acpModel:records[0].acpModel, remotePermission:'read-only' });
    expect(records[1].sessionId).not.toBe(records[0].sessionId);
    expect(lastSessionTools.map(tool => tool.name)).not.toContain('write_file');
    await input.fill('独立会话');
    await input.press('Enter');
    await expect(workspaceView.getByText('新的回答', {exact:true})).toBeVisible();
    expect(freshContext).toEqual([]);
    await restored.locator('.project-session').filter({hasText:records[0].name}).click();
    await expect(workspaceView.getByText('接着上次聊天', {exact:true})).toBeVisible();
  } finally {
    await app.close();
    server.closeAllConnections();
    server.close();
  }
});

test('remote ACP can use the current YiXin key without copying it into the session', async () => {
  const data = await mkdtemp(join(tmpdir(), 'YiSpace key selection '));
  prepareProfile(data);
  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.YISPACE_TEST_EXECUTABLE;
  const app = await launchTestElectron({ executablePath, args: executablePath ? [] : [resolve('.')], env });
  try {
    const key = randomUUID();
    await app.evaluate((_electron, key) => {
      const original = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        if (String(input).startsWith('https://yxai.chat/acp/api/sessions')) {
          if (new Headers(init?.headers).get('Authorization') !== 'Bearer ' + key)
            return Response.json({}, { status: 401 });
          return Response.json({ sessionId: crypto.randomUUID(), historyStorage: 'client', currentModelId: 'gemini-4-neon-acp', models: [] });
        }
        if (String(input).startsWith('https://yxai.chat/')) return Response.json([]);
        return original(input, init);
      };
    }, key);
    const page = await app.firstWindow();
    await page.getByText('跳过登录，直接进入').click();
    await page.getByTitle('终端与桌面端', {exact:true}).click();
    await page.evaluate(workspace => window.yispace.call('terminal.project.create', { name:'测试项目', workspace }), data);
    await page.getByTitle('新增或恢复会话').click();
    await page.getByRole('dialog', { name: /新增会话/ }).getByRole('group', { name: '远程模式', exact: true }).getByRole('button', { name: /Antigravity/ }).click();
    await page.getByRole('dialog', { name: /新增会话/ }).getByRole('button', { name: '启动', exact: true }).click();
    const form = page.getByRole('dialog');
    const useKey = form.getByRole('button', {name:'使用意心 Ai 密钥'});
    await expect(useKey).toBeDisabled();
    await page.evaluate(apiKey => window.yispace.call('provider.save', {
      name:'意心 Ai', baseUrl:'https://yxai.chat/v1', defaultModel:'gpt-6.2-sol', models:[], apiKey,
    }), key);
    await useKey.click();
    await expect(form.getByLabel('API Key')).toHaveValue('');
    await form.getByRole('button', {name:'编辑完整请求路径'}).click();
    await form.getByLabel('完整请求路径', {exact:true}).fill('https://example.invalid/acp/api/sessions');
    await expect(useKey).toBeDisabled();
    await form.getByLabel('完整请求路径', {exact:true}).fill('https://yxai.chat/acp/api/sessions');
    await useKey.click();
    await form.getByRole('button', {name:'连接并打开'}).click();
    await expect(form).toHaveCount(0);
    const record = await page.evaluate(async () => (await window.yispace.call<{terminals:TerminalRecord[]}>('snapshot')).terminals[0]);
    expect(record.remoteUseYiKey).toBe(true);
    expect(JSON.stringify(record)).not.toContain(key);
    expect(await readdir(join(data, 'terminal-state', record.id))).not.toContain('remote-key.bin');
    await page.getByRole('button', {name:'新建对话'}).click();
    await expect(page.locator('.project-session')).toHaveCount(2);
    const created = await page.evaluate(async () => (await window.yispace.call<{terminals:TerminalRecord[]}>('snapshot')).terminals[1]);
    expect(created.remoteUseYiKey).toBe(true);
    expect(await readdir(join(data, 'terminal-state', created.id))).not.toContain('remote-key.bin');
    await page.locator('.project-session').filter({hasText:record.name}).click({button:'right'});
    await page.getByRole('menuitem', {name:'编辑', exact:true}).click();
    await form.getByRole('button', {name:'手动填写'}).click();
    await form.getByLabel('API Key').fill(key);
    await form.getByRole('button', {name:'保存'}).click();
    await expect(form).toHaveCount(0);
    expect(await readdir(join(data, 'terminal-state', record.id))).toContain('remote-key-alt.bin');
  } finally {
    await app.close();
  }
});
