import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { expect, it, onTestFinished } from 'vitest';
import { ChatAcpRuntime } from '../src/main/runtime/chat-acp-runtime';
import { Store } from '../src/main/store';
import { Scheduler } from '../src/main/scheduler';
import type { RuntimeEvent } from '../src/main/runtime/agent-runtime';
import { codexExecutable, waitUntil } from './fixtures/codex-session';

type SendEvent = (type: string, payload: object) => void;
async function localResponses(cwd: string, reply: (input: any[], send: SendEvent) => object[] | undefined) {
  let count = 0;
  const server = createServer(async (req, res) => {
    if (!req.url?.endsWith('/responses')) {
      res.end('{"data":[]}');
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { input } = JSON.parse(Buffer.concat(chunks).toString());
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send: SendEvent = (type, payload) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n');
    const response = { id: 'r-' + ++count, object: 'response', status: 'in_progress', output: [] };
    send('response.created', { response });
    const output = reply(input, send);
    if (output) send('response.completed', { response: { ...response, status: 'completed', output,
      usage: { input_tokens: 23, output_tokens: 11, total_tokens: 34 } } });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local fixture port');
  return {
    cwd,
    home: join(cwd, 'home'),
    executable: codexExecutable,
    model: 'gpt-6.1-sol',
    instructions: 'Local fixture.',
    apiKey: 'fixture-only',
    baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
    requestRetries: 0,
  };
}

function largePng() {
  const chunk = (name: string, data: Buffer) => {
    const payload = Buffer.concat([Buffer.from(name), data]);
    const length = Buffer.alloc(4),
      crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(payload));
    return Buffer.concat([length, payload, crc]);
  };
  const width = 6000,
    height = 500,
    stride = width * 3 + 1;
  const pixels = randomBytes(stride * height);
  for (let row = 0; row < height; row++) pixels[row * stride] = 0;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

it('keeps a completed native command visible when a truncated response exhausts the configured retry', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'YiSpace ACP retry '));
  onTestFinished(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }));
  let requests = 0;
  const options = await localResponses(cwd, (_input, send) => {
    requests++;
    if (requests === 1) {
      const item = {
        id: 'write',
        call_id: 'one-command',
        type: 'function_call',
        name: 'exec_command',
        arguments: JSON.stringify({
          cmd: 'Add-Content -LiteralPath ran.txt -Value executed',
          shell: 'powershell',
          login: false,
        }),
        status: 'completed',
      };
      send('response.output_item.added', {
        output_index: 0,
        item: { ...item, arguments: '', status: 'in_progress' },
      });
      send('response.output_item.done', { output_index: 0, item });
    }
    return undefined; // End both streams before response.completed.
  });
  const store = new Store(join(cwd, 'data'));
  const scheduler = new Scheduler(store, codexExecutable, () => 'fixture-only');
  try {
    store.mutate((s) => {
      Object.assign(s.provider, { baseUrl: options.baseUrl, hasKey: true, requestRetries: 1 });
      s.agents.push({
        id: 'writer',
        name: 'Writer',
        avatar: '',
        description: '',
        personality: '',
        workspace: cwd,
        model: 'gpt-6.1-sol',
        modelPending: false,
        memoryEnabled: false,
        revision: 1,
        deleted: false,
        createdAt: 1,
      });
      s.conversations.push({
        id: 'chat',
        kind: 'direct',
        name: 'Writer',
        avatar: '',
        members: ['writer'],
        leaderId: 'writer',
        createdAt: 1,
        updatedAt: 1,
        readSeq: 0,
      });
    });
    scheduler.send({ conversationId: 'chat', text: 'synthetic retry fixture' });
    await waitUntil(() => store.state.runs.length > 0 && !scheduler.busy);
    expect(requests).toBe(2);
    expect((await readFile(join(cwd, 'ran.txt'), 'utf8')).trim()).toBe('executed');
    const run = store.state.runs[0];
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/stream|response\.completed|disconnect/i);
    expect(run.error).toContain('重试前请核对工具记录');
    expect(run.error).toContain('ran.txt');
    expect(store.state.messages.some((m) => m.sender === 'system' && m.text.includes(run.error!))).toBe(true);
  } finally {
    await scheduler.stopAll();
    scheduler.dispose();
    store.close();
  }
}, 60000);

it('runs native tools in configured additional directories on new and resumed sessions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'YiSpace ACP workspaces '));
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const primary = join(root, '前端');
  const secondary = join(root, '后端 workspace');
  const resumedDirectory = join(root, '排程');
  for (const dir of [primary, secondary, resumedDirectory]) await mkdir(dir);
  await writeFile(join(secondary, 'source.txt'), 'secondary contents');
  await writeFile(join(resumedDirectory, 'source.txt'), 'resumed contents');
  let directory = secondary;
  let turn = 0;
  const options = await localResponses(primary, (items, send) => {
    const callId = 'workspace-command-' + turn;
    const item = items.some((item) => item.type === 'function_call_output' && item.call_id === callId)
      ? { id: 'result-' + turn, type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: 'done', annotations: [] }] }
      : { id: 'command-' + turn, call_id: callId, type: 'function_call', name: 'exec_command', status: 'completed',
        arguments: JSON.stringify({ cmd: 'Copy-Item -LiteralPath source.txt -Destination artifact.txt',
          workdir: directory, shell: 'powershell', login: false }) };
    send('response.output_item.added', { output_index: 0, item: item.type === 'message'
      ? { ...item, content: [] } : { ...item, arguments: '', status: 'in_progress' } });
    if (item.type === 'message')
      send('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: 'done' });
    send('response.output_item.done', { output_index: 0, item });
    return [item];
  });
  const run = async (threadId?: string) => {
    turn++;
    const runtime = new ChatAcpRuntime({ ...options, threadId, additionalDirectories: [directory] });
    const events: RuntimeEvent[] = [];
    runtime.onEvent = (event) => events.push(event);
    try {
      const receipt = await runtime.start({ text: 'local workspace fixture', images: [], clientId: randomUUID() });
      await waitUntil(() => events.some((event) => event.type === 'done'));
      expect(events.find((event) => event.type === 'done')).toMatchObject({ status: 'completed' });
      return receipt.threadId;
    } finally {
      await runtime.close();
    }
  };
  const threadId = await run();
  expect(await readFile(join(secondary, 'artifact.txt'), 'utf8')).toBe('secondary contents');
  directory = resumedDirectory;
  expect(await run(threadId)).toBe(threadId);
  expect(await readFile(join(resumedDirectory, 'artifact.txt'), 'utf8')).toBe('resumed contents');
}, 60000);

it('sends large local images, preserves only reasoning summaries and reconciles a retained batch with its native turn', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'YiSpace ACP # '));
  onTestFinished(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const image = largePng();
  const images = await Promise.all(
    ['甲.png', '乙.png', '丙.png'].map(async (name) => {
      const path = join(cwd, name);
      await writeFile(path, image);
      return path;
    }),
  );
  const input = {
    text: 'local fixture',
    images,
    clientId: Array.from({ length: 7 }, () => randomUUID()).join('.'),
  };
  let requests = 0,
    imageCount = 0;
  const options = await localResponses(cwd, (items, send) => {
    requests++;
    imageCount = items.flatMap((i) => i.content ?? []).filter((c) => c.type === 'input_image').length;
    const thought = { id: 'rs', type: 'reasoning', summary: [] };
    const message = {
      id: 'msg',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'done', annotations: [] }],
    };
    send('response.output_item.added', { output_index: 0, item: thought });
    send('response.reasoning_text.delta', {
      item_id: 'rs',
      output_index: 0,
      content_index: 0,
      delta: 'synthetic-private-field',
    });
    send('response.reasoning_summary_text.delta', {
      item_id: 'rs',
      output_index: 0,
      summary_index: 0,
      delta: 'public summary',
    });
    send('response.output_item.done', {
      output_index: 0,
      item: { ...thought, summary: [{ type: 'summary_text', text: 'public summary' }] },
    });
    send('response.output_item.added', { output_index: 1, item: { ...message, content: [] } });
    send('response.output_text.delta', { item_id: 'msg', output_index: 1, content_index: 0, delta: 'done' });
    send('response.output_item.done', { output_index: 1, item: message });
    return [message];
  });
  const run = async (threadId?: string) => {
    const runtime = new ChatAcpRuntime({ ...options, threadId });
    const events: RuntimeEvent[] = [];
    runtime.onEvent = (event) => events.push(event);
    try {
      const receipt = await runtime.start(input);
      await waitUntil(() => events.some((event) => event.type === 'done'));
      expect(events).toContainEqual(expect.objectContaining({ type: 'done', status: 'completed' }));
      expect(events).toContainEqual(expect.objectContaining({ type: 'textDone', text: 'done' }));
      return { receipt, events };
    } finally {
      await runtime.close();
    }
  };
  const first = await run();
  expect(first.receipt.turnId).toMatch(/^[\da-f]{8}-[\da-f-]{27}$/i);
  expect(first.events).toContainEqual(expect.objectContaining({ type: 'usage', usage: expect.objectContaining({
    inputTokens: 23, outputTokens: 11, totalTokens: 34,
  }) }));
  expect(
    first.events
      .filter((event) => event.type === 'thinking')
      .map((event) => event.detail)
      .join(''),
  ).toBe('public summary');
  expect(JSON.stringify(first.events)).not.toContain('synthetic-private-field');
  const replay = await run(first.receipt.threadId);
  expect(replay.receipt).toEqual(first.receipt);
  expect(replay.events.find((event) => event.type === 'textDone')).toMatchObject({
    itemId: first.events.find((event) => event.type === 'textDone')?.itemId,
    recovered: true,
  });
  expect(requests).toBe(1);
  expect(imageCount).toBe(3);
}, 60000);

it('records a terminal action as successful before ending the turn without a follow-up model request', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'YiSpace terminal action '));
  onTestFinished(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const inputs: any[][] = [];
  const options = await localResponses(cwd, (items, send) => {
    inputs.push(items);
    const item =
      inputs.length === 1
        ? {
            type: 'function_call',
            id: 'action',
            call_id: 'call-terminal',
            status: 'completed',
            namespace: 'mcp__chat',
            name: 'yibot_action',
            arguments: JSON.stringify({ action: 'report_result', text: 'result' }),
          }
        : {
            type: 'message',
            id: 'reply',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: 'done', annotations: [] }],
          };
    send('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress' } });
    send('response.output_item.done', { output_index: 0, item });
    return [item];
  });
  let threadId: string | undefined;
  const reportId = randomUUID();
  for (const prompt of ['report', 'retry receipt', 'continue']) {
    const runtime: ChatAcpRuntime = new ChatAcpRuntime({ ...options, threadId });
    const events: RuntimeEvent[] = [];
    runtime.onEvent = (event) => {
      events.push(event);
      if (event.type === 'interaction')
        runtime.respond(
          event.requestId,
          { success: true, contentItems: [{ type: 'inputText', text: 'confirmed-receipt' }] },
          { finish: true },
        );
    };
    try {
      threadId = (
        await runtime.start({
          clientId: prompt === 'continue' ? randomUUID() : reportId,
          text: prompt === 'continue' ? prompt : 'report',
          images: [],
        })
      ).threadId;
      await waitUntil(() => events.some((event) => event.type === 'done'));
      expect(events).toContainEqual(expect.objectContaining({ type: 'done', status: 'completed' }));
      if (prompt !== 'continue') expect(inputs).toHaveLength(1);
      if (prompt === 'report') {
        expect(events).toContainEqual(
          expect.objectContaining({
            type: 'tool',
            status: 'completed',
            taskAction: { action: 'report_result', text: 'result' },
            detail: expect.stringContaining('confirmed-receipt'),
          }),
        );
      }
    } finally {
      await runtime.close();
    }
  }
  const result = inputs[1].find((i) => i.type === 'function_call_output' && i.call_id === 'call-terminal');
  expect(JSON.stringify(result)).toContain('confirmed-receipt');
  expect(JSON.stringify(inputs[1])).not.toContain('<turn_aborted>');
}, 60000);
