import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Store, addMessage, deleteChatTask, newTask } from '../src/main/store';
import { AcpTaskService } from '../src/main/acp-tasks';
import { AcpTaskMcp } from '../src/main/acp-task-mcp';
import type { AcpSnapshot, TerminalRecord } from '../src/shared/workbench';
import { acpInputText, parseAcpInput, type AcpTask } from '../src/shared/acp-tasks';
import {
  detectCapabilityTrigger,
  detectMentionTrigger,
  editDraftText,
  insertedRange,
  replaceDraftRange,
  resolveDraftAgent,
  splitDraftMentions,
} from '../src/renderer/acp-draft-mentions';
import { missingCapabilityNames } from '../src/shared/capabilities';

it('triggers @ and $ after digits and stays closed after Escape dismissal', () => {
  const empty = new Set<number>();
  // Preceded by digits / CJK
  expect(detectMentionTrigger('1@', 2, '@', undefined, empty, undefined, true)).toEqual({ start: 1, end: 2, query: '' });
  expect(detectMentionTrigger('123@审', 5, '审', 3, empty, undefined, true)).toEqual({ start: 3, end: 5, query: '审' });
  expect(detectMentionTrigger('步骤1＠', 4, '＠', undefined, empty, undefined, false)).toEqual({ start: 3, end: 4, query: '' });
  expect(detectCapabilityTrigger('1$', 2, '$', undefined, empty)).toEqual({ start: 1, end: 2, query: '' });
  expect(detectCapabilityTrigger('步骤1$sk', 6, 'sk', 3, empty)).toEqual({ start: 3, end: 6, query: 'sk' });
  // After Escape (activeStart is undefined), typing more characters or backspacing does NOT reopen
  expect(detectMentionTrigger('@a', 2, 'a', undefined, empty, undefined, true)).toBeUndefined();
  expect(detectMentionTrigger('@', 1, '', undefined, empty, undefined, true)).toBeUndefined();
  expect(detectMentionTrigger('@a', 2, 'a', undefined, empty, undefined, false)).toBeUndefined();
  expect(detectCapabilityTrigger('$a', 2, 'a', undefined, empty)).toBeUndefined();
  expect(detectCapabilityTrigger('$', 1, '', undefined, empty)).toBeUndefined();
  // Typing a new trigger after a dismissed one opens at the new position
  expect(detectMentionTrigger('@foo @', 6, '@', undefined, empty, undefined, true)).toEqual({ start: 5, end: 6, query: '' });
  expect(detectCapabilityTrigger('$foo $', 6, '$', undefined, empty)).toEqual({ start: 5, end: 6, query: '' });
  // Standalone @ followed by space closes immediately; $$ math closes immediately
  expect(detectMentionTrigger('@ ', 2, ' ', 0, empty, () => true, true)).toBeUndefined();
  expect(detectCapabilityTrigger('$$', 2, '$', 0, empty)).toBeUndefined();
  // Digit after $ closes when no capability matches, stays open when one matches
  expect(detectCapabilityTrigger('$100', 4, '0', 0, empty, () => false)).toBeUndefined();
  expect(detectCapabilityTrigger('$192', 4, '2', 0, empty, (q) => '192.168.1.1'.includes(q))).toEqual({
    start: 0,
    end: 4,
    query: '192',
  });
  // Bound offsets do not re-trigger
  expect(detectCapabilityTrigger('$skill', 6, '$skill', undefined, new Set([0]))).toBeUndefined();
  expect(insertedRange('1', '1$', 2).inserted).toBe('$');
  expect(insertedRange('$', '$a', 2).inserted).toBe('a');
});

it('tracks inline capability mentions alongside @ mentions through edits and pending agent resolution', () => {
  const text = '@新建 用 $skill-a 复核';
  const agents = [{ key: 'pending-1', label: '@新建', start: 0 }];
  const caps = [{ key: 'cap-1', label: '$skill-a', start: 6, kind: 'skill' as const }];
  const prefixed = editDraftText(text, '请' + text, agents, 1, caps);
  expect(prefixed.agentMentions[0].start).toBe(1);
  expect(prefixed.capabilityMentions[0].start).toBe(7);
  const resolved = resolveDraftAgent(prefixed.text, prefixed.agentMentions, 'pending-1', { id: 'w1', name: 'workspace-1' }, prefixed.capabilityMentions);
  expect(resolved.text).toBe('请@workspace-1 用 $skill-a 复核');
  expect(resolved.capabilityMentions[0].start).toBe(resolved.text.indexOf('$skill-a'));
  expect(splitDraftMentions(resolved.text, resolved.agentMentions, resolved.capabilityMentions)).toEqual([
    { kind: 'text', text: '请' },
    { kind: 'mention', ref: resolved.agentMentions[0] },
    { kind: 'text', text: ' 用 ' },
    { kind: 'capability', ref: resolved.capabilityMentions[0] },
    { kind: 'text', text: ' 复核' },
  ]);
  expect(missingCapabilityNames(['skill-a', 'skill-b'], [{ id: 'cap-1', start: 0, label: '$skill-a', kind: 'skill' }])).toEqual([
    'skill-b',
  ]);
});

it('keeps mention identity at the edited caret, including duplicate names, replacements and repeated targets', () => {
  const text = '先@A，再@A。';
  const refs = [{ key: 'first', label: '@A', start: 1 }, { key: 'second', label: '@A', start: 5 }];
  const prefixed = editDraftText(text, '请' + text, refs, 1);
  expect(prefixed.agentMentions.map(ref => ref.start)).toEqual([2, 6]);
  expect(editDraftText(text, '先，再@A。', refs, 1).agentMentions)
    .toEqual([{ key: 'second', label: '@A', start: 3 }]);
  expect(editDraftText(text, '先@Ax，再@A。', refs, 4).agentMentions.map(ref => ref.start)).toEqual([1, 6]);
  expect(replaceDraftRange(text, refs, 2, 3, 'B').agentMentions).toEqual([refs[1]]);
  const resolved = resolveDraftAgent(text, refs, 'first', { id: 'new', name: 'Codex 1' });
  expect(resolved.text).toBe('先@Codex 1，再@A。');
  expect(resolved.agentMentions[1].start).toBe(resolved.text.lastIndexOf('@A'));
  const references = resolved.agentMentions.map(({ key, label, start }) => ({ id: key, name: label.slice(1), label, start }));
  expect(acpInputText(resolved.text + '\n\n<yispace_agent_references>\n' + JSON.stringify(references) +
    '\nInstructions\n</yispace_agent_references>')).toBe(resolved.text);
  expect(splitDraftMentions(resolved.text, resolved.agentMentions)).toEqual([
    { kind: 'text', text: '先' },
    { kind: 'mention', ref: resolved.agentMentions[0] },
    { kind: 'text', text: '，再' },
    { kind: 'mention', ref: resolved.agentMentions[1] },
    { kind: 'text', text: '。' },
  ]);
});

describe('local ACP task orchestration', () => {
  let store: Store;
  let service: AcpTaskService;
  const views = new Map<string, AcpSnapshot>();
  const submissions: { actorId: string; inputId: string; text: string }[] = [];
  const yielded: string[] = [];
  const view = (id: string) => views.get(id)!;
  beforeEach(() => {
    store = new Store(mkdtempSync(join(tmpdir(), 'yispace-acp-tasks-')));
    views.clear();
    submissions.length = 0;
    yielded.length = 0;
    store.mutate((state) => {
      for (const id of ['leader', 'worker', 'other', 'outsider']) {
        state.terminals.push({
          id,
          name: id,
          engine: id === 'worker' ? 'claudeCode' : 'codex',
          mode: 'acp',
          projectId: id === 'outsider' ? 'elsewhere' : 'project',
          workspace: '.',
          createdAt: 1,
          updatedAt: 1,
        });
        views.set(id, { entries: [], queued: [], queuePaused: false, working: false, connected: true });
      }
    });
    service = new AcpTaskService(store, {
      view: (id) => views.get(id),
      yieldTurn: async (_actorId, inputId) => { yielded.push(inputId); },
      create: async (creator, { engine }) => {
        const record: TerminalRecord = { ...creator, id: 'new-worker', engine };
        store.mutate((state) => state.terminals.push(record));
        views.set(record.id, {
          entries: [],
          queued: [],
          working: false,
          connected: false,
          queuePaused: false,
        });
        return record;
      },
      submit: async (actorId, text, inputId) => {
        if (!service.canSubmit(actorId, inputId)) return;
        view(actorId).connected = true;
        view(actorId).queued.push({ id: inputId, text });
        submissions.push({ actorId, text, inputId });
      },
      remove: async (actorId, inputId) => {
        view(actorId).queued = view(actorId).queued.filter((item) => item.id !== inputId);
        if (view(actorId).activeInputId === inputId) finish(actorId, inputId, 'cancelled');
        else service.discarded(actorId, inputId);
      },
      reorder: async (actorId, inputId, beforeId) => {
        const queue = view(actorId).queued;
        const [item] = queue.splice(
          queue.findIndex((item) => item.id === inputId),
          1,
        );
        queue.splice(beforeId ? queue.findIndex((item) => item.id === beforeId) : queue.length, 0, item);
      },
    });
    service.start();
  });
  afterEach(() => {
    service.stop();
    store.close();
  });
  function start(actorId: string, inputId: string) {
    view(actorId).queued = view(actorId).queued.filter((item) => item.id !== inputId);
    view(actorId).activeInputId = inputId;
    view(actorId).working = true;
    service.started(actorId, inputId);
  }
  function finish(
    actorId: string,
    inputId: string,
    status: 'completed' | 'failed' | 'cancelled' = 'completed',
    reply = 'worker answer',
  ) {
    const waiting = service.finished(
      actorId,
      inputId,
      status === 'failed' ? { status, reason: 'provider failed' } : { status },
      reply,
    );
    view(actorId).activeInputId = undefined;
    view(actorId).working = false;
    return waiting;
  }
  const task = (id: string) => store.state.acpTasks.find((task) => task.id === id)!;
  const create = (targetId = 'worker', extra = {}) =>
    service.create('leader', { targetId, title: 'Review', prompt: 'Review the changes', ...extra });
  async function queued(item: AcpTask) {
    await expect.poll(() => view(item.targetId).queued.some((row) => row.id === item.inputId)).toBe(true);
  }

  it('queues tasks behind a busy worker and delivers the precise result behind a busy creator', async () => {
    view('worker').activeInputId = 'manual-input';
    view('worker').working = true;
    view('leader').activeInputId = 'leader-input';
    view('leader').working = true;
    const item = await create();
    await queued(item);
    service.finished('worker', 'manual-input', { status: 'completed' }, 'unrelated response');
    expect(task(item.id).status).toBe('queued');
    start('worker', item.inputId);
    service.report('worker', { taskId: item.id, status: 'completed', result: 'Review passed' });
    expect(task(item.id).status).toBe('running');
    finish('worker', item.inputId);
    await expect.poll(() => view('leader').queued.length).toBe(1);
    expect(task(item.id).status).toBe('completed');
    expect(view('leader').activeInputId).toBe('leader-input');
    expect(view('leader').queued[0].text).toContain('Review passed');
    expect(task(item.id).delivery?.state).toBe('queued');
    start('leader', view('leader').queued[0].id);
    expect(task(item.id).delivery?.state).toBe('delivered');
  });
  it('only deletes a delegation after execution and result delivery finish', async () => {
    const item = await create();
    await queued(item);
    expect(() => service.deleteTask(item.id)).toThrow('尚未结束');
    start('worker', item.inputId);
    expect(() => service.deleteTask(item.id)).toThrow('尚未结束');
    service.report('worker', { taskId: item.id, status: 'completed', result: 'Done' });
    finish('worker', item.inputId);
    expect(() => service.deleteTask(item.id)).toThrow('回报正在投递');
    await expect.poll(() => task(item.id).delivery?.state).toBe('queued');
    expect(() => service.deleteTask(item.id)).toThrow('回报正在投递');
    const deliveryId = task(item.id).delivery!.id;
    start('leader', deliveryId);
    expect(() => service.deleteTask(item.id)).toThrow('仍在处理中');
    finish('leader', deliveryId);
    expect(service.deleteTask(item.id)).toBe(true);
    expect(service.list('leader')).toHaveLength(0);
    expect(service.list('worker')).toHaveLength(0);
    expect(() => service.deleteTask(item.id)).toThrow('已删除');
  });
  it('keeps separately listed child delegations and does not detach active children', async () => {
    const parent = await create();
    store.mutate(state => {
      state.acpTasks[0].status = 'cancelled';
      state.acpTasks.push({ ...parent, id: 'child', parentTaskId: parent.id, status: 'waiting' });
    });
    expect(() => service.deleteTask(parent.id)).toThrow('子任务');
    expect(task('child').parentTaskId).toBe(parent.id);
    store.mutate(state => { state.acpTasks[1].status = 'interrupted'; });
    service.deleteTask(parent.id);
    expect(task('child').parentTaskId).toBeUndefined();
    expect(task('child').status).toBe('interrupted');
  });
  it('deletes the linked chat tree atomically without removing its messages or execution history', async () => {
    const desktop = await create();
    const chatId = store.mutate(state => {
      const room = {
        id: 'room', name: '审查', kind: 'direct' as const, members: ['agent'], leaderId: 'agent',
        avatar: '', createdAt: 1, updatedAt: 1, readSeq: 0,
      };
      state.conversations.push(room);
      const message = addMessage(state, {
        conversationId: room.id, sender: 'user', senderId: 'user', senderName: '我', avatar: '',
        text: '检查文档', kind: 'task', mentions: [], attachments: [],
      });
      const root = newTask(state, room, message, 'agent');
      root.status = 'completed';
      message.taskId = root.id;
      const child = newTask(state, room, message, 'agent', root);
      state.runs.push({
        id: 'run', taskId: child.id, conversationId: room.id, agentId: 'agent', status: 'working',
        model: 'test', workspace: store.root, startedAt: 1, updatedAt: 1, activeTools: [],
      });
      state.acpTasks[0].chat = { conversationId: room.id, taskId: root.id, kind: room.kind, name: room.name };
      state.acpTasks[0].status = 'completed';
      return root.id;
    });
    expect(() => service.deleteTask(desktop.id)).toThrow('关联的聊天任务');
    expect(store.state.tasks).toHaveLength(2);
    expect(task(desktop.id).chat?.taskId).toBe(chatId);
    store.mutate(state => { state.runs[0].status = 'completed'; });
    expect(() => store.mutate(state => deleteChatTask(state, chatId))).toThrow('桌面端委派');
    service.deleteTask(desktop.id);
    expect(store.state.acpTasks).toHaveLength(0);
    expect(store.state.tasks).toHaveLength(0);
    expect(store.state.messages[0].text).toBe('检查文档');
    expect(store.state.messages[0].taskId).toBeUndefined();
    expect(store.state.runs[0].status).toBe('completed');
    expect(store.state.runs[0].taskId).toBeUndefined();
  });
  it('deduplicates requests, validates project ownership and prevents circular waits', async () => {
    const item = await create('worker', { requestId: 'one' });
    expect((await create('worker', { requestId: 'one' })).id).toBe(item.id);
    await expect(create('worker', { requestId: 'one', prompt: 'different' })).rejects.toThrow('requestId');
    await expect(create('outsider')).rejects.toThrow('当前项目');
    await expect(create('leader')).rejects.toThrow('其他');
    expect(() => service.status('other', item.id)).toThrow('不属于');
    await expect(
      service.create('worker', { targetId: 'leader', title: 'Loop', prompt: 'Loop' }),
    ).rejects.toThrow('循环');
    expect(store.state.acpTasks).toHaveLength(1);
  });
  it('creates a new local session and handles queue reordering and targeted cancellation', async () => {
    const first = await create();
    const second = await create('worker', { title: 'Second' });
    await queued(first);
    await queued(second);
    await service.reorder('worker', second.id, first.id);
    expect(view('worker').queued.map((item) => item.id)).toEqual([second.inputId, first.inputId]);
    await service.cancel('leader', second.id);
    expect(view('worker').queued.map((item) => item.id)).toEqual([first.inputId]);
    expect(task(second.id).status).toBe('cancelled');
    const fresh = await service.create('leader', {
      newAgent: { engine: 'antigravity' },
      title: 'Fresh',
      prompt: 'Inspect',
    });
    await queued(fresh);
    expect(fresh.targetId).toBe('new-worker');
    expect(view('new-worker').connected).toBe(true);
  });
  it('requires a task report, permits confirmation and preserves transport failures', async () => {
    const item = await create();
    await queued(item);
    start('worker', item.inputId);
    finish('worker', item.inputId);
    expect(task(item.id).status).toBe('needs_review');
    service.complete('leader', item.id);
    expect(task(item.id).status).toBe('completed');
    await service.retry('leader', item.id);
    await queued(task(item.id));
    const retried = task(item.id);
    start('worker', retried.inputId);
    service.report('worker', { taskId: item.id, status: 'completed', result: 'premature result' });
    finish('worker', retried.inputId, 'failed');
    expect(task(item.id).status).toBe('failed');
    expect(task(item.id).error).toBe('provider failed');
  });

  it('lets remote ACP receive project tasks and automatically returns each turn outcome to its local creator', async () => {
    store.mutate(state => Object.assign(state.terminals.find(row => row.id === 'worker')!, {
      engine: 'antigravity', remoteEndpoint: 'https://example.invalid/acp/api/sessions',
    }));
    expect(service.agents('leader')).toContainEqual(expect.objectContaining({ id: 'worker', remote: true }));
    expect(() => service.agents('worker')).toThrow('仅可执行');
    await expect(service.create('worker', { targetId: 'leader', title: 'Invalid', prompt: 'Invalid' })).rejects.toThrow('仅可执行');
    await expect(service.createAgent('worker', { engine: 'codex' })).rejects.toThrow('仅可执行');
    await expect(service.createAgent('leader', { engine: 'codex', remote: true })).rejects.toThrow('Antigravity');
    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      const item = await create();
      await queued(item);
      expect(view('worker').queued[0].text).not.toContain('task_report');
      expect(service.list('worker')).toContainEqual(expect.objectContaining({ id: item.id }));
      start('worker', item.inputId);
      finish('worker', item.inputId, status, '远程回复 ' + status);
      await expect.poll(() => task(item.id).delivery?.state).toBe('queued');
      expect(task(item.id)).toMatchObject({ status, result: '远程回复 ' + status });
      const delivery = view('leader').queued.find(input => input.id === task(item.id).delivery?.id)!;
      expect(delivery.text).toContain('远程回复 ' + status);
      if (status === 'failed') expect(delivery.text).toContain('provider failed');
      start('leader', delivery.id);
      finish('leader', delivery.id);
    }
  });
  it('tracks approvals and resumes a waiting parent when a delegated child reports', async () => {
    const parent = await create();
    await queued(parent);
    start('worker', parent.inputId);
    view('worker').approvals = [{ id: 'approval', title: 'Approval', detail: '', options: [] }];
    service.activity('worker');
    expect(task(parent.id).waitReason).toBe('approval');
    view('worker').questions = [{ id: 'q', fields: [], message: 'Question', async: false }];
    service.activity('worker');
    expect(task(parent.id)).toMatchObject({ status: 'waiting', waitReason: 'question' });
    view('worker').questions![0].async = true;
    view('worker').approvals = [];
    service.activity('worker');
    expect(task(parent.id).status).toBe('running');
    expect(task(parent.id).waitReason).toBeUndefined();
    const child = await service.create('worker', { targetId: 'other', title: 'Child', prompt: 'Check' });
    await queued(child);
    expect(child.parentTaskId).toBe(parent.id);
    service.report('worker', { taskId: parent.id, status: 'waiting', result: 'Waiting for child' });
    finish('worker', parent.inputId);
    expect(task(parent.id).status).toBe('waiting');
    start('other', child.inputId);
    service.report('other', { taskId: child.id, status: 'completed', result: 'Child passed' });
    finish('other', child.inputId);
    await expect.poll(() => view('worker').queued.length).toBe(1);
    const reportId = view('worker').queued[0].id;
    start('worker', reportId);
    expect(task(parent.id).status).toBe('running');
    service.report('worker', { taskId: parent.id, status: 'completed', result: 'Parent passed' });
    finish('worker', reportId);
    expect(task(parent.id).status).toBe('completed');
  });
  it('resumes a nested parent for partial integration and delivers its final result only once', async () => {
    const parent = await create();
    await queued(parent);
    start('worker', parent.inputId);
    const first = await service.delegate('worker', { targetId: 'other', title: 'Build', prompt: 'Build' });
    const second = await service.delegate('worker', { newAgent: { engine: 'codex' }, title: 'Docs', prompt: 'Docs' });
    await queued(first);
    await queued(second);
    expect(view('other').queued[0].text).toContain('不要自行合入主工作区');
    expect(finish('worker', parent.inputId)).toBe(parent.inputId);
    for (const child of [first, second]) {
      start(child.targetId, child.inputId);
      service.report(child.targetId, { taskId: child.id, status: 'completed', result: child.title });
      finish(child.targetId, child.inputId);
      await expect.poll(() => view('worker').queued.length).toBe(1);
      expect(view('leader').queued).toEqual([]);
      const [delivery] = view('worker').queued;
      start('worker', delivery.id);
      expect(task(parent.id)).toMatchObject({ status: 'running', inputId: delivery.id });
      const partial = child === first;
      service.report('worker', { taskId: parent.id, status: partial ? 'waiting' : 'completed', result: partial ? 'A integrated' : 'Both integrated' });
      expect(finish('worker', delivery.id)).toBe(partial ? parent.inputId : undefined);
      expect(task(parent.id).status).toBe(partial ? 'waiting' : 'completed');
    }
    await expect.poll(() => view('leader').queued.length).toBe(1);
    expect(view('leader').queued[0].text).toContain('Both integrated');
  });
  it('restores persisted queues and marks interrupted executions without executing them again', async () => {
    const running = await create();
    const pending = await create('other');
    await queued(running);
    await queued(pending);
    start('worker', running.inputId);
    service.stop();
    views.forEach((value) => {
      value.queued = [];
      value.activeInputId = undefined;
    });
    // A new service models application recovery against the same durable records.
    service = new AcpTaskService(store, {
      view: (id) => views.get(id),
      create: async () => {
        throw new Error('unexpected create');
      },
      submit: async (actorId, text, inputId) => {
        view(actorId).queued.push({ id: inputId, text });
      },
      remove: async () => {},
      reorder: async () => {},
    });
    service.start();
    await queued(pending);
    expect(task(running.id).status).toBe('interrupted');
    expect(view('worker').queued).toHaveLength(0);
    await expect.poll(() => task(running.id).delivery?.state).toBe('queued');
  });
  it('restores a lost result delivery and preserves failed creator continuations for retry', async () => {
    const item = await create();
    await queued(item);
    start('worker', item.inputId);
    service.report('worker', { taskId: item.id, status: 'completed', result: 'Checks passed' });
    finish('worker', item.inputId);
    await expect.poll(() => view('leader').queued.length).toBe(1);
    const reportId = view('leader').queued[0].id;
    view('leader').queued = [];
    service.disconnected('leader');
    await expect.poll(() => view('leader').queued.length).toBe(1);
    expect(view('leader').queued[0].id).toBe(reportId);
    start('leader', reportId);
    finish('leader', reportId, 'failed');
    expect(task(item.id).delivery).toMatchObject({
      state: 'pending',
      error: expect.stringContaining('执行失败'),
    });
    service.redeliver('leader', item.id);
    await expect.poll(() => view('leader').queued.length).toBe(1);
    expect(task(item.id).status).toBe('completed');
  });
  it('shows task and reference content without routing instructions', async () => {
    const item = await create();
    await queued(item);
    expect(acpInputText(view('worker').queued[0].text)).toBe('委派任务 · Review\n\nReview the changes');
    start('worker', item.inputId);
    service.report('worker', { taskId: item.id, status: 'completed', result: 'Verified' });
    finish('worker', item.inputId);
    await expect.poll(() => view('leader').queued.length).toBe(1);
    expect(acpInputText(view('leader').queued[0].text)).toBe('任务回报 · Review · 已完成\n\nVerified');
    expect(
      acpInputText(
        'Help\n\n<yispace_agent_references>\n[{"id":"worker","name":"Worker"}]\nInstructions\n</yispace_agent_references>',
      ),
    ).toBe('@Worker\nHelp');
    expect(acpInputText('ordinary message')).toBe('ordinary message');
    expect(
      parseAcpInput(
        'Help\n\n<yispace_agent_references>\n[{"id":"worker","name":"Worker","engine":"claudeCode"}]\nInstructions\n</yispace_agent_references>',
      ),
    ).toEqual({
      kind: 'references',
      agents: [{ id: 'worker', name: 'Worker', engine: 'claudeCode' }],
      body: 'Help',
    });
    expect(parseAcpInput(view('leader').queued[0].text)).toMatchObject({
      kind: 'result',
      title: 'Review',
      status: '已完成',
      body: '\n\nVerified',
    });
  });
  it('wakes for each new result without interrupting new instructions or replaying earlier integration', async () => {
    start('leader', 'dispatch');
    const first = await service.delegate('leader', { targetId: 'worker', title: 'Build', prompt: 'Build' });
    await queued(first);
    start('worker', first.inputId);
    service.report('worker', { taskId: first.id, status: 'completed', result: 'Built' });
    finish('worker', first.inputId);
    await new Promise(resolve => setImmediate(resolve));
    expect(view('leader').queued).toEqual([]);
    const second = await service.delegate('leader', { targetId: 'other', title: 'Check', prompt: 'Check' });
    await queued(second);
    const staleWait = service.waitForResults('leader', second.id);
    expect(finish('leader', 'dispatch')).toBe('dispatch');
    start('leader', 'new-request');
    staleWait();
    expect(yielded).toEqual([]);
    expect(() => service.waitForResults('leader', first.id)).toThrow('本轮');
    await expect.poll(() => view('leader').queued.length).toBe(1);
    const [report] = view('leader').queued;
    expect(report.text).toContain('Built');
    expect(report.text).toContain('集成验证');
    expect(report.text).toContain(second.id);
    expect(report.text).not.toContain('继续处理原始请求');
    expect(parseAcpInput(report.text)).toMatchObject({ kind: 'result', body: '\n\nBuilt' });
    expect(view('leader').activeInputId).toBe('new-request');
    expect(finish('leader', 'new-request')).toBeUndefined();
    start('leader', report.id);
    service.waitForResults('leader', second.id)();
    expect(yielded).toEqual([report.id]);
    expect(finish('leader', report.id, 'completed', 'Integrated A')).toBe('dispatch');
    expect(() => service.redeliver('leader', first.id)).toThrow('重复');
    finish('worker', first.inputId);
    await new Promise(resolve => setImmediate(resolve));
    expect(view('leader').queued).toEqual([]);
    start('other', second.inputId);
    finish('other', second.inputId, 'failed');
    finish('other', second.inputId, 'failed');
    await expect.poll(() => view('leader').queued.length).toBe(1);
    const [last] = view('leader').queued;
    expect(last.text).not.toContain('Built');
    expect(last.text).toContain('provider failed');
    start('leader', last.id);
    expect(() => service.waitForResults('leader', second.id)).toThrow('本轮');
    expect(finish('leader', last.id)).toBeUndefined();
    service.kick();
    service.connected('leader');
    await new Promise(resolve => setImmediate(resolve));
    expect(submissions.filter(item => item.actorId === 'leader')).toHaveLength(2);
    for (const item of [first, second]) expect(task(item.id).delivery?.state).toBe('delivered');
  });
  it('does not auto-resume a stopped creator or cancel the worker, even after reconnect', async () => {
    start('leader', 'dispatch');
    const item = await service.delegate('leader', { targetId: 'worker', title: 'Build', prompt: 'Build' });
    await queued(item);
    finish('leader', 'dispatch', 'cancelled');
    start('worker', item.inputId);
    service.report('worker', { taskId: item.id, status: 'completed', result: 'Built' });
    finish('worker', item.inputId);
    await expect.poll(() => task(item.id).delivery?.manual).toBe(true);
    service.connected('leader');
    await new Promise(resolve => setImmediate(resolve));
    expect(task(item.id).status).toBe('completed');
    expect(view('leader').queued).toEqual([]);
    service.redeliver('leader', item.id);
    await expect.poll(() => view('leader').queued.length).toBe(1);
  });
  it('exposes authenticated MCP tools using the mounted session identity', async () => {
    const mcp = new AcpTaskMcp(service);
    const [mount] = await mcp.mount('leader');
    if (!('url' in mount) || !('headers' in mount)) throw new Error('Missing HTTP mount');
    const client = new Client({ name: 'test', version: '1' });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(mount.url), {
          requestInit: {
            headers: Object.fromEntries(mount.headers.map((header) => [header.name, header.value])),
          },
        }),
      );
      start('leader', 'dispatch');
      expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('task_wait');
      const result = await client.callTool({
        name: 'delegate_task',
        arguments: { targetId: 'worker', title: 'MCP task', prompt: 'Run checks' },
      });
      expect(result.isError).not.toBe(true);
      const receipt = JSON.parse((result.content as { text: string }[])[0].text);
      expect(receipt).toMatchObject({ accepted: true, taskId: store.state.acpTasks[0].id, status: 'queued' });
      expect(receipt).not.toHaveProperty('prompt');
      expect(yielded).toEqual([]);
      expect(store.state.acpTasks[0]).toMatchObject({
        creatorId: 'leader',
        targetId: 'worker',
        title: 'MCP task',
      });
      const forbidden = await client.callTool({
        name: 'delegate_task',
        arguments: { targetId: 'outsider', title: 'Forbidden', prompt: 'Check', waitForResults: true },
      });
      expect(forbidden.isError).toBe(true);
      expect(yielded).toEqual([]);
      expect((await client.callTool({ name: 'task_wait', arguments: { taskId: 'unknown' } })).isError).toBe(true);
      expect(yielded).toEqual([]);
      const last = await client.callTool({
        name: 'delegate_task',
        arguments: { targetId: 'other', title: 'Second', prompt: 'Review', waitForResults: true },
      });
      expect(last.isError).not.toBe(true);
      expect(yielded).toEqual(['dispatch']);
      expect(store.state.acpTasks.map(task => task.targetId)).toEqual(['worker', 'other']);
      finish('leader', 'dispatch');
      start('leader', 'next');
      expect((await client.callTool({ name: 'task_wait', arguments: { taskId: receipt.taskId } })).isError).toBe(true);
      expect(yielded).toEqual(['dispatch']);
      expect((await fetch(mount.url, { method: 'POST' })).status).toBe(401);
    } finally {
      await client.close();
      await mcp.close();
    }
  });
});
