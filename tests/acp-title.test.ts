import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { LocalTools } from '../src/main/local-tools';
import { Store } from '../src/main/store';
import { TerminalManager } from '../src/main/terminal-manager';
import type { TerminalRecord } from '../src/shared/workbench';

vi.mock('electron', () => ({}));

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'yi-acp-title-'));
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  const manager = new TerminalManager(store, tools, process.execPath, () => 'fixture');
  onTestFinished(async () => {
    await manager.dispose();
    store.close();
    vi.unstubAllGlobals();
  });
  const project = (await manager.call('terminal.project.create', { name: 'Test', workspace: root })) as {
    id: string;
  };
  const create = (remote = false, sessionId?: string) =>
    manager.call('terminal.session.create', {
      mode: 'acp',
      projectId: project.id,
      engine: remote ? 'antigravity' : 'codex',
      sessionId,
      ...(remote && { remote: { endpoint: 'https://yxai.chat/acp/api/sessions', useYiKey: true } }),
    }) as Promise<TerminalRecord>;
  const name = (id: string) => store.state.terminals.find((item) => item.id === id)!.name;
  const send = async (id: string, text: string, extra: object = {}) => {
    await manager.call('terminal.acp.send', { id, text, ...extra });
    await vi.waitFor(() =>
      expect(manager.states().find((item) => item.id === id)?.turnStatus).toBe('completed'),
    );
  };
  const adapter = join(root, 'adapter.cjs');
  const history = join(root, 'history.json');
  const replay = (text: string, title?: string) => writeFileSync(history, JSON.stringify({ text, title }));
  replay('');
  writeFileSync(
    adapter,
    `
    if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
    const send = packet => console.log(JSON.stringify({jsonrpc:'2.0', ...packet}));
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params} = JSON.parse(line);
      let result = {};
      const update = value => send({method:'session/update',params:{sessionId:params.sessionId,update:value}});
      if (method === 'initialize') result = {protocolVersion:1,agentCapabilities:{loadSession:true}};
      if (method === 'session/new') result = {sessionId:crypto.randomUUID()};
      if (method === 'session/load') {
        const {text,title} = JSON.parse(require('node:fs').readFileSync('history.json','utf8'));
        if (title) update({sessionUpdate:'session_info_update',title});
        if (text) update({sessionUpdate:'user_message_chunk',content:{type:'text',text}});
      }
      if (method === 'session/prompt') {
        const text = params.prompt.filter(block => block.type === 'text').map(block => block.text).join(' ');
        const title = text.startsWith('title:') ? text.slice(6) : text.length > 256 ? text.slice(0,255) + '…' : text;
        if (!text.startsWith('skip')) update({sessionUpdate:'session_info_update',title});
        result = {stopReason:'end_turn'};
      }
      send({id,result});
    });
  `,
  );
  tools.inspect = async () => ({
    windows: false,
    powershell: '',
    git: '',
    npm: '',
    node: process.execPath,
    codex: process.execPath,
    adapter,
  });
  return { root, store, manager, project, create, name, send, replay };
}

it('enables fresh and missing settings and preserves an explicit false across database opens', () => {
  const path = mkdtempSync(join(tmpdir(), 'yi-title-settings-'));
  let store = new Store(path);
  onTestFinished(() => store.close());
  expect(store.state.settings.acpAutoTitle).toBe(true);
  store.mutate((state) => {
    delete state.settings.acpAutoTitle;
  });
  store.close();
  store = new Store(path);
  expect(store.state.settings.acpAutoTitle).toBe(true);
  store.mutate((state) => {
    state.settings.acpAutoTitle = false;
  });
  store.close();
  store = new Store(path);
  expect(store.state.settings.acpAutoTitle).toBe(false);
});

it('uses the first message without a title, then accepts native titles until manually named', async () => {
  const { manager, create, name, send } = await setup();
  const { id } = await create();
  await manager.call('terminal.acp.open', id);
  await send(id, 'skip 🌱1234\n  123456789 more');
  expect(name(id)).toBe('skip 🌱1234 123456789');
  await send(id, 'skip next');
  expect(name(id)).toBe('skip 🌱1234 123456789');
  await send(id, 'title: 光合\n  作用 ');
  expect(name(id)).toBe('光合 作用');
  await send(id, 'title:skip 🌱1234\n  123456789 more');
  expect(name(id)).toBe('光合 作用');
  await manager.call('terminal.session.rename', { id, name: '手动标题' });
  await send(id, 'title:新标题');
  expect(name(id)).toBe('手动标题');
  const fresh = (await manager.call('terminal.acp.newChat', id)) as TerminalRecord;
  await manager.call('terminal.acp.open', fresh.id);
  await send(fresh.id, '另一条消息');
  expect(name(fresh.id)).toBe('另一条消息');
  expect(name(id)).toBe('手动标题');
});

it('does not replace the fallback with a truncated Codex echo or routing instructions', async () => {
  const { manager, create, name, send } = await setup();
  const { id } = await create();
  await manager.call('terminal.acp.open', id);
  const first = '🌱123456789\n  123456789' + '长内容'.repeat(100);
  await send(id, first);
  expect(name(id)).toBe('🌱123456789 123456789');
  await send(id, 'title:光合作用');
  await send(id, first);
  expect(name(id)).toBe('光合作用');
  const worker = await create();
  await manager.call('terminal.acp.open', worker.id);
  await send(worker.id, '<yispace_task id="test">\n\n任务标题 内部任务\n\n</yispace_task>');
  await send(worker.id, '<yispace_task_result id="test">内部回报</yispace_task_result>');
  expect(name(worker.id)).toBe(worker.name);
  const label = '@' + name(id);
  await send(worker.id, label + ' 复核', { inlineMentions: [{ id, start: 0, label }] });
  expect(name(worker.id)).toBe(label + ' 复核');
});

it('honors opt-out for prompt and native titles, then uses the original first message', async () => {
  const { store, manager, create, name, send } = await setup();
  store.mutate((state) => {
    state.settings.acpAutoTitle = false;
  });
  const tab = await create();
  await manager.call('terminal.acp.open', tab.id);
  await send(tab.id, '首条消息');
  await send(tab.id, 'title:自动生成');
  expect(name(tab.id)).toBe(tab.name);
  store.mutate((state) => {
    state.settings.acpAutoTitle = true;
  });
  await send(tab.id, 'skip');
  expect(name(tab.id)).toBe('首条消息');
});

it('keeps attachment contents out of titles when the adapter echoes all text blocks', async () => {
  const { root, store, manager, create, name, send } = await setup();
  const path = join(root, 'notes.txt');
  writeFileSync(path, '正文不应在标题里');
  store.mutate((state) =>
    state.attachments.push({
      id: 'notes',
      name: 'notes.txt',
      path,
      mime: 'text/plain',
      kind: 'text',
      size: 24,
    }),
  );
  const { id } = await create();
  await manager.call('terminal.acp.open', id);
  await send(id, '整理摘要', { attachments: ['notes'] });
  expect(name(id)).toBe('整理摘要');
});

it('applies replayed titles after the record exists and protects manual names on restart', async () => {
  const { manager, create, name, send, replay } = await setup();
  replay('历史首条消息', '从工具恢复的标题');
  const imported = await create(false, randomUUID());
  expect(imported.name).toBe('从工具恢复的标题');
  replay('', '仅返回标题的会话');
  expect((await create(false, randomUUID())).name).toBe('仅返回标题的会话');
  replay('另一个历史会话');
  const other = await create(false, randomUUID());
  expect(other.name).toBe('另一个历史会话');
  replay('另一个历史会话', '后来生成的标题');
  await manager.call('terminal.restart', other.id);
  expect(name(other.id)).toBe('后来生成的标题');
  await manager.call('terminal.session.rename', { id: other.id, name: 'Codex 1' });
  await manager.call('terminal.restart', other.id);
  await send(other.id, 'title:不能覆盖');
  expect(name(other.id)).toBe('Codex 1');
});

it('names a restored terminal on switching to ACP, without guessing for legacy records', async () => {
  const { manager, store, project, name, replay, send } = await setup();
  const tab = (await manager.call('terminal.session.create', {
    mode: 'terminal',
    projectId: project.id,
    engine: 'codex',
    sessionId: randomUUID(),
  })) as TerminalRecord;
  replay('从终端切换过来');
  await manager.call('terminal.switch', { id: tab.id, mode: 'acp' });
  expect(name(tab.id)).toBe('从终端切换过来');
  store.mutate((state) => {
    const record = state.terminals.find((item) => item.id === tab.id)!;
    record.name = '保留旧名称';
    delete record.acpTitleSource;
  });
  replay('原始指令', '不应覆盖');
  await manager.call('terminal.restart', tab.id);
  await send(tab.id, 'title:仍不应覆盖');
  expect(name(tab.id)).toBe('保留旧名称');
});

it('keeps remote AGY titles separate from messages and leaves edited names alone', async () => {
  const { store, manager, create, name, send } = await setup();
  store.mutate((state) => {
    state.provider.hasKey = true;
  });
  let title = '';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'DELETE') return new Response(null);
    if (!url.endsWith('/turn')) return Response.json({ sessionId: randomUUID(), historyStorage: 'client' });
    return new Response(
      `event: session_info_update\ndata: ${JSON.stringify({ title })}\n\n` +
        'event: message\ndata: {"text":"回答"}\n\nevent: done\ndata: {"stopReason":"end_turn"}\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  const { id } = await create(true);
  await send(id, '请解释彩虹的成因');
  expect(name(id)).toBe('请解释彩虹的成因');
  await manager.call('terminal.session.edit', { id, name: name(id) });
  title = '彩虹的成因';
  await send(id, '详细解释');
  expect(name(id)).toBe(title);
  await manager.call('terminal.session.edit', { id, name: '我的笔记' });
  await manager.call('terminal.restart', id);
  title = '另一个标题';
  await send(id, '继续');
  expect(name(id)).toBe('我的笔记');
  const view = (await manager.call('terminal.acp.state', id)) as {
    entries: { kind: string; text: string }[];
  };
  expect(view.entries.filter((entry) => entry.kind === 'assistant').map((entry) => entry.text)).toEqual([
    '回答',
    '回答',
    '回答',
  ]);
});
