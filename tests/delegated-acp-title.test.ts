import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { LocalTools } from '../src/main/local-tools';
import { Store } from '../src/main/store';
import { TerminalManager } from '../src/main/terminal-manager';
import { parseAcpInput, type AcpTask } from '../src/shared/acp-tasks';
import { limitName } from '../src/shared/conversation';
import type { AcpSnapshot, TerminalRecord } from '../src/shared/workbench';

vi.mock('electron', () => ({}));

const title = '1｜AI 工具管理设置自动保存';
const prompt = '执行专项检查';

async function setup(autoTitle = true) {
  const root = mkdtempSync(join(tmpdir(), 'yi-delegated-title-'));
  const workspace = join(root, 'project');
  const data = join(root, 'data');
  const adapter = join(root, 'adapter.cjs');
  execFileSync('git', ['init', '-q', workspace]);
  writeFileSync(
    adapter,
    String.raw`
    if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
    const send = packet => console.log(JSON.stringify({jsonrpc:'2.0', ...packet}));
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params} = JSON.parse(line);
      let result = {};
      if (method === 'initialize') result = {protocolVersion:1,agentCapabilities:{loadSession:true}};
      if (method === 'session/new') result = {sessionId:crypto.randomUUID()};
      if (method === 'session/prompt') {
        const text = params.prompt[0].text;
        const titles = text.startsWith('<yispace_task')
          ? ['工具返回的任务标题', text.replace(/\s+/g, ' ').slice(0, 72)]
          : text === '首条真实问题' ? ['<yispace_task_result id="延迟到达的回报"> 任务 1｜…'] : ['普通原生标题'];
        for (const title of titles) send({method:'session/update',params:{sessionId:params.sessionId,
          update:{sessionUpdate:'session_info_update',title}}});
        result = {stopReason:'end_turn'};
      }
      send({id,result});
    });
  `,
  );
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'DELETE') return new Response(null);
    if (!url.endsWith('/turn')) return Response.json({ sessionId: randomUUID(), historyStorage: 'client' });
    const { text } = JSON.parse(String(init.body));
    const native = text.startsWith('<yispace_task') ? text.replace(/\s+/g, ' ').slice(0, 70) : '远程原生标题';
    return new Response(
      `event: session_info_update\ndata: ${JSON.stringify({ title: native })}\n\n` +
        'event: message\ndata: {"text":"回答"}\n\nevent: done\ndata: {"stopReason":"end_turn"}\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  const tools = new LocalTools();
  tools.inspect = async () => ({
    windows: false,
    powershell: '',
    git: 'git',
    npm: '',
    node: process.execPath,
    codex: process.execPath,
    adapter,
  });
  let store = new Store(data);
  store.mutate((state) => {
    state.settings.acpAutoTitle = autoTitle;
    state.provider.hasKey = true;
  });
  const start = () => new TerminalManager(store, tools, process.execPath, () => 'fixture');
  let manager = start();
  const close = async () => {
    await manager.dispose();
    store.close();
  };
  onTestFinished(async () => {
    await close();
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const restart = async () => {
    await close();
    store = new Store(data);
    manager = start();
  };
  const project = (await manager.call('terminal.project.create', { name: 'Test', workspace })) as {
    id: string;
  };
  const ordinary = (workspace?: string) =>
    manager.call('terminal.session.create', {
      mode: 'acp',
      projectId: project.id,
      engine: 'codex',
      workspace,
    }) as Promise<TerminalRecord>;
  const creator = await ordinary();
  const record = (id: string) => store.state.terminals.find((item) => item.id === id)!;
  const settled = async (id: string) =>
    vi.waitFor(
      () => {
        expect(manager.states().find((item) => item.id === id)?.turnStatus).toBe('completed');
      },
      { timeout: 10000 },
    );
  const delivered = async (task: AcpTask) => {
    await vi.waitFor(
      () => {
        expect(manager.tasks.status(creator.id, task.id).delivery?.state).toBe('delivered');
      },
      { timeout: 10000 },
    );
    await settled(creator.id);
    const view = (await manager.call('terminal.acp.state', task.targetId)) as AcpSnapshot;
    const input = view.entries.find((entry) => entry.text.startsWith(`<yispace_task id="${task.id}">`));
    expect(parseAcpInput(input!.text)).toMatchObject({ kind: 'task', taskId: task.id, title, body: prompt });
  };
  const send = async (id: string, text = '后续普通问题') => {
    await manager.call('terminal.acp.open', id);
    await manager.call('terminal.acp.send', { id, text });
    await settled(id);
  };
  return {
    workspace,
    creator,
    ordinary,
    record,
    delivered,
    send,
    restart,
    get manager() {
      return manager;
    },
    get store() {
      return store;
    },
  };
}

it.each([false, true])(
  'pins the actual local or remote branch across settings and restart (remote: %s)',
  async (remote) => {
    const app = await setup(!remote);
    const { creator, workspace, manager, record } = app;
    mkdirSync(workspace + '-1');
    const name = remote ? 'tools-autosave-1231' : '2';
    const branch = 'yispace/' + name;
    const other = await app.ordinary();
    await manager.call('terminal.session.rename', { id: other.id, name: branch });
    const task = await manager.tasks.delegate(creator.id, {
      newAgent: { engine: remote ? 'antigravity' : 'codex', remote, worktree: remote ? { name } : {} },
      title,
      prompt,
    });
    const worker = record(task.targetId);
    const actual = execFileSync('git', ['-C', worker.workspace, 'branch', '--show-current'], {
      encoding: 'utf8',
    });
    expect(actual.trim()).toBe(branch);
    expect(worker.workspace).toBe(workspace + '-' + name);
    expect(worker.name).toBe(branch);
    expect(worker.acpTitleSource).toBeUndefined();
    await app.delivered(task);
    expect(record(worker.id).name).toBe(branch);
    expect(record(creator.id).name).toBe(creator.name);
    app.store.mutate((state) => {
      state.settings.acpAutoTitle = !state.settings.acpAutoTitle;
    });
    await app.send(worker.id);
    expect(record(worker.id).name).toBe(branch);
    await app.restart();
    expect(record(worker.id).name).toBe(branch);
    expect(record(worker.id).acpTitleSource).toBeUndefined();
    app.store.mutate((state) => {
      state.settings.acpAutoTitle = true;
    });
    await app.send(worker.id);
    expect(record(worker.id).name).toBe(branch);
    expect(record(other.id).name).toBe(branch);
  },
  30000,
);

it('keeps a full long branch on pre-created workers, without locking ordinary tabs in the same worktree', async () => {
  const app = await setup();
  const name = 'review-' + 'a'.repeat(72);
  const worker = (await app.manager.call('terminal.tasks.createAgent', {
    id: app.creator.id,
    input: { engine: 'codex', worktree: { name } },
  })) as TerminalRecord;
  expect(worker.name).toBe('yispace/' + name);
  const ordinary = await app.ordinary(worker.workspace);
  await app.send(ordinary.id);
  expect(app.record(ordinary.id).name).toBe('普通原生标题');
  await app.send(worker.id);
  expect(app.record(worker.id).name).toBe(worker.name);
});

it('keeps generated same-directory names and skips task and report turns on existing sessions', async () => {
  const app = await setup();
  const { manager, creator, record } = app;
  const worker = await manager.tasks.createAgent(creator.id, { engine: 'codex' });
  expect(worker.name).toBe('Codex 2');
  await app.delivered(await manager.tasks.create(creator.id, { targetId: worker.id, title, prompt }));
  await app.send(worker.id);
  expect(record(worker.id).name).toBe(worker.name);
  expect(record(creator.id).name).toBe(creator.name);
  const ordinary = await app.ordinary();
  await app.delivered(await manager.tasks.create(creator.id, { targetId: ordinary.id, title, prompt }));
  expect(record(ordinary.id).name).toBe(ordinary.name);
  await app.send(creator.id);
  await app.send(ordinary.id, '首条真实问题');
  expect(record(creator.id).name).toBe('普通原生标题');
  expect(record(ordinary.id).name).toBe('首条真实问题');
  await manager.call('terminal.session.rename', { id: ordinary.id, name: '人工命名' });
  await app.delivered(await manager.tasks.create(creator.id, { targetId: ordinary.id, title, prompt }));
  expect(record(ordinary.id).name).toBe('人工命名');
  expect(record(creator.id).name).toBe('普通原生标题');
}, 30000);

it('repairs only task-proven, auto-generated titles on registered sibling worktrees', async () => {
  const app = await setup(false);
  const { creator, manager, record, workspace } = app;
  const worker = await manager.tasks.createAgent(creator.id, {
    engine: 'codex',
    worktree: { name: 'tools' },
  });
  const manual = await app.ordinary(worker.workspace);
  const unrelated = await app.ordinary(worker.workspace);
  const clean = await app.ordinary(worker.workspace);
  const otherWorkspace = workspace + '-unregistered';
  execFileSync('git', ['init', '-q', '-b', 'yispace/unregistered', otherWorkspace]);
  const otherRepo = await app.ordinary(otherWorkspace);
  const fallback = await manager.tasks.createAgent(creator.id, {
    engine: 'codex',
    worktree: { name: 'docs' },
  });
  const polluted = (id: string) => `<yispace_task id="${id}"> 任务标题 ${title}`.slice(0, 74) + '…';
  await manager.call('terminal.session.rename', { id: manual.id, name: polluted(manual.id) });
  app.store.mutate((state) => {
    for (const item of state.terminals) {
      if (item.id === creator.id) continue;
      if (item.id !== unrelated.id)
        state.acpTasks.push({
          id: item.id,
          creatorId: creator.id,
          projectId: creator.projectId!,
          targetId: item.id,
          title,
          prompt,
          attempt: 1,
          status: 'completed',
          order: 1,
          createdAt: 1,
          updatedAt: 1,
          inputId: randomUUID(),
        });
      if (item.id === manual.id) continue;
      item.acpTitleSource = item.id === fallback.id ? 'prompt' : 'agent';
      item.name =
        item.id === fallback.id
          ? limitName('委派任务 · ' + title + ' ' + prompt)
          : item.id === clean.id
            ? '代码审查'
            : polluted(item.id);
    }
  });
  await app.restart();
  await vi.waitFor(
    () => {
      expect(record(worker.id).name).toBe('yispace/tools');
      expect(record(fallback.id).name).toBe('yispace/docs');
    },
    { timeout: 5000 },
  );
  expect(record(worker.id).acpTitleSource).toBeUndefined();
  expect(record(fallback.id).acpTitleSource).toBeUndefined();
  expect(record(clean.id).name).toBe('代码审查');
  for (const item of [manual, unrelated, otherRepo]) expect(record(item.id).name).toBe(polluted(item.id));
  await app.restart();
  expect(record(worker.id).name).toBe('yispace/tools');
  expect(record(fallback.id).name).toBe('yispace/docs');
});
