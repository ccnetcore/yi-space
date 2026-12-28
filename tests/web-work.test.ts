import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { WebWork } from '../src/main/remote/web-work';
import type { Service } from '../src/main/service';

function fixture(enabled = true) {
  const store = Object.assign(new EventEmitter(), {
    state: {
      settings: { signedOut: false },
      terminalProjects: [{ id: 'project', name: 'Demo', workspace: 'private' }],
      terminals: [
        { id: 'first', name: 'One', projectId: 'project', extraArgs: 'private' },
        { id: 'second', name: 'Two', projectId: 'project', mode: 'terminal' },
        { id: 'agent', name: 'ACP', projectId: 'project', mode: 'acp' },
        { id: 'next', name: 'Other', projectId: 'project', mode: 'acp', remoteEndpoint: 'private' },
        { id: 'archived', name: 'Old', archivedAt: 100 },
      ],
      acpTasks: [{ id: 'task', creatorId: 'agent', targetId: 'next' }],
    },
  });
  const terminals = Object.assign(new EventEmitter(), {
    states: () => [{ id: 'first', status: 'running', command: 'private' }],
  });
  const view = {
    connected: true,
    entries: Array.from({ length: 83 }, (_, index) => ({
      id: String(index),
      kind: 'user',
      text: 'hello',
      private: 'private',
    })),
    working: true,
    queued: [{ id: 'later', text: 'next', attachments: ['private'] }],
    queuePaused: false,
    questions: [
      { id: 'local', fields: [{ secret: true, title: 'private' }] },
      { id: 'ask', fields: [{ id: 'field', title: 'Name', secret: false }] },
    ],
    approvals: [{ id: 'approval', title: 'Confirm', options: [{ optionId: 'no', name: 'No' }] }],
    options: [{ id: 'model', kind: 'model', value: 'demo', choices: [{ value: 'demo', name: 'Demo' }] }],
  };
  const call = vi.fn(async (method: string, input: unknown): Promise<unknown> => {
    if (method === 'terminal.open') return { sequence: 1, data: 'screen', truncated: false };
    if (method === 'terminal.acp.open' || method === 'terminal.acp.state') return view;
    if (method === 'terminal.acp.configure') return { options: view.options };
    if (method === 'attachment.import') return [{ id: 'upload' }];
    if (method === 'terminal.session.create' || method === 'terminal.tasks.create')
      return { id: 'new', workspace: 'private' };
    return true;
  });
  const emit = vi.fn();
  const work = new WebWork({ store, terminals, call } as unknown as Service, enabled, vi.fn(), emit);
  const peer = randomUUID();
  const watch = randomUUID();
  const open = { op: 'open', id: 'first', watch, cols: 80, rows: 24 };
  const acp = { id: 'agent', watch };
  return { store, terminals, work, call, emit, peer, open, acp };
}

describe('YiSpace Web work sessions', () => {
  it('keeps existing installations read-only and refuses unrestricted commands', async () => {
    const { work, peer, open, call, store } = fixture(false);
    const list = await work.call(peer, { op: 'list' });
    expect(list).toMatchObject({ enabled: false, projects: [] });
    expect(JSON.stringify(list)).not.toMatch(/private|archived/);
    await expect(work.call(peer, open)).rejects.toThrow();
    work.setAccess(true);
    for (const input of [
      { op: 'terminal.config.read' },
      { ...open, workspace: 'other' },
      { ...open, id: 'archived' },
      { ...open, id: 'agent' },
      { op: 'create', mode: 'terminal', engine: 'codex', projectId: 'other' },
      { op: 'write', id: 'first', watch: open.watch, data: 'input' },
    ])
      await expect(work.call(peer, input)).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
    store.state.settings.signedOut = true;
    await expect(work.call(peer, { op: 'list' })).rejects.toThrow();
    work.dispose();
  });

  it('subscribes before open and isolates input, output and cleanup by tab and watch', async () => {
    const { work, terminals, store, emit, call, peer, open } = fixture();
    const incoming = { id: 'first', sequence: 2, data: 'early' };
    call.mockImplementationOnce(async () => {
      terminals.emit('data', incoming);
      return { sequence: 1, data: 'screen', truncated: false };
    });
    await expect(work.call(peer, open)).resolves.toMatchObject({ data: 'screen' });
    expect(emit).toHaveBeenCalledWith(peer, { type: 'data', watch: open.watch, sequence: 2, data: 'early' });
    const second = randomUUID();
    await work.call(second, { ...open, id: 'second' });
    emit.mockClear();
    terminals.emit('data', incoming);
    expect(emit).toHaveBeenCalledOnce();
    expect(emit.mock.calls[0][0]).toBe(peer);
    const write = { op: 'write', id: 'first', watch: open.watch, data: 'hello' };
    await expect(work.call(second, write)).rejects.toThrow();
    await work.call(peer, write);
    expect(call).toHaveBeenCalledWith('terminal.write', { id: 'first', data: 'hello' });
    await work.call(peer, { ...open, op: 'resize', cols: 120 });
    expect(call).toHaveBeenCalledWith('terminal.resize', { id: 'first', cols: 120, rows: 24 });
    const next = { ...open, watch: randomUUID() };
    await work.call(peer, next);
    await work.call(peer, { op: 'close', id: 'first', watch: open.watch });
    await expect(work.call(peer, write)).rejects.toThrow();
    await work.call(peer, { ...write, watch: next.watch });
    work.detach(peer);
    emit.mockClear();
    terminals.emit('data', incoming);
    expect(emit).not.toHaveBeenCalled();
    work.setAccess(false);
    expect(emit).toHaveBeenCalledWith(second, { type: 'revoked', watch: open.watch });
    expect(call).not.toHaveBeenCalledWith('terminal.stop', expect.anything());
    work.dispose();
    expect(terminals.eventNames()).toEqual([]);
    expect(store.eventNames()).toEqual([]);
  });

  it('discards results and prevents follow-up work across revocation or sign-out', async () => {
    const { work, peer, open, store, acp, call, emit } = fixture();
    const starting = work.call(peer, open);
    work.setAccess(false);
    work.setAccess(true);
    await expect(starting).rejects.toThrow();
    await work.call(peer, { ...acp, op: 'acp' });
    const sending = work.call(peer, {
      ...acp,
      op: 'send',
      text: 'demo',
      files: [{ name: 'test.txt', data: 'YQ==' }],
    });
    store.state.settings.signedOut = true;
    store.emit('changed');
    await expect(sending).rejects.toThrow();
    expect(emit).toHaveBeenCalledWith(peer, { type: 'revoked', watch: acp.watch });
    expect(call).not.toHaveBeenCalledWith('terminal.acp.send', expect.anything());
    work.dispose();
  });

  it('pages ACP output, coalesces updates and only allows current non-secret choices', async () => {
    const { work, peer, acp, call, emit, terminals } = fixture();
    const invoke = (op: string, params = {}) => work.call(peer, { ...acp, op, ...params });
    const latest = await invoke('acp');
    expect(JSON.stringify(latest)).not.toContain('private');
    expect(latest).toMatchObject({ hasMore: true, localQuestion: true, questions: [{ id: 'ask' }] });
    await expect(invoke('state', { from: '81' })).resolves.toMatchObject({
      entries: [{ id: '81' }, { id: '82' }],
      cursor: '82',
      hasMore: true,
    });
    await expect(invoke('state', { before: '3' })).resolves.toMatchObject({
      hasMore: false,
      entries: [{ id: '0' }, { id: '1' }, { id: '2' }],
    });
    await expect(invoke('answer', { requestId: 'local' })).rejects.toThrow();
    await expect(invoke('approve', { requestId: 'approval', optionId: 'invalid' })).rejects.toThrow();
    await expect(invoke('configure', { configId: 'model', value: 'invalid' })).rejects.toThrow();
    await invoke('approve', { requestId: 'approval', optionId: 'no' });
    await invoke('answer', { requestId: 'ask', answers: { field: 'name' } });
    await expect(invoke('configure', { configId: 'model', value: 'demo' })).resolves.toEqual({
      options: [{ id: 'model', kind: 'model', value: 'demo', choices: [{ value: 'demo', name: 'Demo' }] }],
    });
    expect(latest).toHaveProperty('modelGroups', [
      { label: '本地工具模型库', models: [{ id: 'demo', name: 'Demo' }] },
    ]);
    await invoke('send', { text: 'hello', files: [{ name: 'test.txt', data: 'YQ==' }] });
    expect(call).toHaveBeenCalledWith(
      'terminal.acp.send',
      expect.objectContaining({ id: 'agent', text: 'hello', attachments: ['upload'] }),
    );
    await invoke('cancel');
    expect(call).toHaveBeenCalledWith('terminal.acp.cancel', 'agent');
    terminals.emit('work-update', 'agent');
    terminals.emit('work-update', 'agent');
    await vi.waitFor(() => expect(emit).toHaveBeenCalledOnce());
    expect(emit).toHaveBeenCalledWith(peer, { type: 'update', watch: acp.watch });
    work.dispose();
  });

  it('pushes just the public choices for an effort change', async () => {
    const { work, peer, acp, emit, terminals } = fixture();
    await work.call(peer, { ...acp, op: 'acp' });
    const option = { id: 'thinking_level', kind: 'effort', value: 'high', choices: [{ value: 'high', name: 'High' }] };
    terminals.emit('work-update', acp.id, { options: [{ ...option, private: true }], permission: 'private' });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(peer, {
      type: 'update', watch: acp.watch, options: [option],
    }));
    work.dispose();
  });

  it('does not resend a confirmed ACP prompt after a tab reconnects', async () => {
    const { work, peer, acp, call } = fixture();
    const send = { ...acp, op: 'send', text: 'once', clientId: randomUUID() };
    await work.call(peer, { ...acp, op: 'acp' });
    await work.call(peer, send);
    work.detach(peer);
    const next = randomUUID();
    const watch = randomUUID();
    await work.call(next, { ...acp, op: 'acp', watch });
    await work.call(next, { ...send, watch });
    expect(call.mock.calls.filter(([method]) => method === 'terminal.acp.send')).toHaveLength(1);
    work.dispose();
  });

  it('creates sessions only inside known projects and limits delegated tasks to participants', async () => {
    const { work, peer, call } = fixture();
    const create = { op: 'create', projectId: 'project', mode: 'acp', engine: 'codex' };
    await expect(work.call(peer, { ...create, extraArgs: 'unexpected' })).rejects.toThrow();
    await expect(work.call(peer, create)).resolves.toEqual({ id: 'new' });
    const delegate = { op: 'delegate', id: 'agent', title: 'test', prompt: 'demo', requestId: randomUUID() };
    await expect(work.call(peer, { ...delegate, targetId: 'first' })).rejects.toThrow();
    await expect(work.call(peer, { ...delegate, targetId: 'next' })).resolves.toEqual({ taskId: 'new' });
    const task = { op: 'task', id: 'agent', action: 'cancel', taskId: 'task' };
    await expect(work.call(peer, { ...task, taskId: 'other' })).rejects.toThrow();
    await work.call(peer, task);
    expect(call).toHaveBeenCalledWith(
      'terminal.tasks.cancel',
      expect.objectContaining({ id: 'agent', taskId: 'task' }),
    );
    work.dispose();
  });
});
