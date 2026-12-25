import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { RemoteAcpHistory } from '../src/main/remote-acp-history';
import { RemoteWorkAcp } from '../src/main/remote-work-acp';
import { WorkAcp } from '../src/main/work-acp';
import { readTokenUsage, YxUsageReporter, type ReportableTokenUsage } from '../src/main/yxai-usage-report';
import type { TerminalRecord } from '../src/shared/workbench';

const roots: string[] = [];
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'yispace-usage-report-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sse(events: Array<[string, unknown]>) {
  const payload = events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
  return new Response(payload, { headers: { 'content-type': 'text/event-stream' } });
}

it('parses cache/thought/gemini/openai token usage fields and ignores all-zero payloads', () => {
  expect(readTokenUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 })).toBeUndefined();
  expect(readTokenUsage({ used: 4000, size: 128000 })).toBeUndefined();

  expect(
    readTokenUsage({
      input_tokens: 1000,
      output_tokens: 200,
      thought_tokens: 800,
      cache_read_tokens: 5000,
      cache_write_tokens: 100,
      total_tokens: 7100,
    }),
  ).toEqual({
    inputTokens: 1000,
    outputTokens: 1000,
    cachedReadTokens: 5000,
    cachedWriteTokens: 100,
    totalTokens: 7100,
  });

  // OpenAI Responses API: output_tokens already includes reasoning_tokens; never double count.
  expect(
    readTokenUsage({
      input_tokens: 50,
      output_tokens: 100,
      input_tokens_details: { cached_tokens: 20 },
      output_tokens_details: { reasoning_tokens: 40 },
      total_tokens: 150,
    }),
  ).toEqual({
    inputTokens: 50,
    outputTokens: 100,
    cachedReadTokens: 20,
    totalTokens: 150,
  });

  // Gemini native GenerateContent usage metadata.
  expect(
    readTokenUsage({
      promptTokenCount: 6000,
      cachedContentTokenCount: 5000,
      candidatesTokenCount: 200,
      thoughtsTokenCount: 800,
      totalTokenCount: 7000,
    }),
  ).toEqual({
    inputTokens: 6000,
    outputTokens: 1000,
    cachedReadTokens: 5000,
    totalTokens: 7000,
  });
});

it('distinguishes included reasoning from separate thoughts without a total', () => {
  expect(readTokenUsage({ input_tokens: 100, output_tokens: 50, output_tokens_details: { reasoning_tokens: 30 } }))
    .toEqual({ inputTokens: 100, outputTokens: 50 });
  expect(readTokenUsage({ completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 30 } }))
    .toEqual({ outputTokens: 50 });
  expect(readTokenUsage({ outputTokens: 50, reasoningTokens: 30 })).toEqual({ outputTokens: 50 });
  expect(readTokenUsage({ candidatesTokenCount: 50, thoughtsTokenCount: 30 })).toEqual({ outputTokens: 80 });
});

it('merges partial usage snapshots and done once per remote round', async () => {
  const remote = new RemoteWorkAcp('https://fixture.invalid/sessions', 'fixture-key', sandbox(), process.execPath,
    'gemini-4-neon-acp', () => 'read-only');
  vi.stubGlobal('fetch', async (url: string) => url.endsWith('/sessions')
    ? Response.json({ sessionId: crypto.randomUUID(), historyStorage: 'client' })
    : sse([
      ['usage', { usage: { inputTokens: 80000, outputTokens: 50, totalTokens: 80050 } }],
      ['usage', { usage: { cachedReadTokens: 5000 } }],
      ['done', { stopReason: 'end_turn', usage: { outputTokens: 100 } }],
    ]));
  const reported: ReportableTokenUsage[] = [];
  await remote.prompt([], () => {}, undefined, usage => reported.push(usage));
  expect(reported).toEqual([{ inputTokens: 80000, cachedReadTokens: 5000, outputTokens: 100, totalTokens: 80100 }]);
});

it('accumulates every /turn round in RemoteWorkAcp without double counting or zeroing out', async () => {
  const workspace = sandbox();
  writeFileSync(join(workspace, 'note.txt'), 'hello', 'utf8');
  const remote = new RemoteWorkAcp(
    'https://fixture.invalid/acp/api/sessions',
    'fixture-key',
    workspace,
    process.execPath,
    'gemini-4-neon-acp',
    () => 'read-only',
  );

  let turnIndex = 0;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return new Response(null);
    if (url.endsWith('/sessions')) {
      return Response.json({
        sessionId: crypto.randomUUID(),
        historyStorage: 'client',
        currentModelId: 'gemini-4-neon-acp',
        models: [{ id: 'gemini-4-neon-acp' }],
      });
    }
    turnIndex++;
    if (turnIndex === 1) {
      return sse([
        ['usage', { used: 1000, size: 100000 }],
        ['tool_call', { id: 'c1', name: 'list_dir', arguments: { path: '.' } }],
        [
          'done',
          {
            stopReason: 'end_turn',
            toolCalls: [{ id: 'c1', name: 'list_dir', arguments: { path: '.' } }],
            usage: { inputTokens: 1000, outputTokens: 100, thoughtTokens: 200, cachedReadTokens: 300, totalTokens: 1600 },
          },
        ],
      ]);
    }
    if (turnIndex === 2) {
      return sse([
        ['usage', { used: 3000, size: 100000, input_tokens: 2000, output_tokens: 150, cache_read_tokens: 900 }],
        ['tool_call', { id: 'c2', name: 'read_file', arguments: { path: 'note.txt' } }],
        [
          'done',
          {
            stopReason: 'end_turn',
            toolCalls: [{ id: 'c2', name: 'read_file', arguments: { path: 'note.txt' } }],
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          },
        ],
      ]);
    }
    return sse([
      ['usage', { used: 5000, size: 100000, usage: { inputTokens: 500, outputTokens: 250, totalTokens: 750 } }],
      ['message', { text: 'done' }],
      [
        'done',
        {
          stopReason: 'end_turn',
          usage: { inputTokens: 500, outputTokens: 300, cachedReadTokens: 2500, totalTokens: 3300 },
        },
      ],
    ]);
  });

  const uiUsageUpdates: Array<{ used: number; size: number }> = [];
  const reportedRounds: ReportableTokenUsage[] = [];
  try {
    const result = await remote.prompt(
      [{ type: 'text', text: 'inspect workspace' }],
      (event) => {
        if (event.sessionUpdate === 'usage_update')
          uiUsageUpdates.push({ used: event.used, size: event.size });
      },
      () => [],
      (usage) => reportedRounds.push(usage),
    );
    expect(result.stopReason).toBe('end_turn');
    expect(turnIndex).toBe(3);
    expect(uiUsageUpdates).toEqual([
      { used: 1000, size: 100000 },
      { used: 3000, size: 100000 },
      { used: 5000, size: 100000 },
    ]);
    expect(reportedRounds).toEqual([
      { inputTokens: 1000, outputTokens: 300, cachedReadTokens: 300, totalTokens: 1600 },
      { inputTokens: 2000, outputTokens: 150, cachedReadTokens: 900 },
      { inputTokens: 500, outputTokens: 300, cachedReadTokens: 2500, totalTokens: 3300 },
    ]);
  } finally {
    await remote.close();
  }
});

it('preserves usage from completed rounds even when a later round errors', async () => {
  const workspace = sandbox();
  const remote = new RemoteWorkAcp(
    'https://fixture.invalid/acp/api/sessions',
    'fixture-key',
    workspace,
    process.execPath,
    'gemini-4-neon-acp',
    () => 'read-only',
  );

  let turnIndex = 0;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return new Response(null);
    if (url.endsWith('/sessions')) {
      return Response.json({ sessionId: crypto.randomUUID(), historyStorage: 'client', models: [] });
    }
    turnIndex++;
    if (turnIndex === 1) {
      return sse([
        ['tool_call', { id: 'c1', name: 'list_dir', arguments: { path: '.' } }],
        [
          'done',
          {
            stopReason: 'end_turn',
            toolCalls: [{ id: 'c1', name: 'list_dir', arguments: { path: '.' } }],
            usage: { inputTokens: 4000, outputTokens: 500, totalTokens: 4500 },
          },
        ],
      ]);
    }
    return sse([['error', { message: 'upstream failed' }]]);
  });

  const reported: ReportableTokenUsage[] = [];
  try {
    await expect(
      remote.prompt(
        [{ type: 'text', text: 'fail on second round' }],
        () => {},
        () => [],
        (usage) => reported.push(usage),
      ),
    ).rejects.toThrow('upstream failed');
    expect(reported).toEqual([{ inputTokens: 4000, outputTokens: 500, totalTokens: 4500 }]);
  } finally {
    await remote.close();
  }
});

it('persists and flushes summed multi-round remote ACP usage with fallback model id via WorkAcp', async () => {
  const root = sandbox();
  const workspace = join(root, 'work');
  writeFileSync(join(root, 'dummy.txt'), 'ok', 'utf8');
  const uploaded: Array<Record<string, unknown>> = [];
  let turnIndex = 0;

  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === 'https://yxai.chat/yispace/usage') {
      uploaded.push(JSON.parse(String(init?.body)));
      return new Response('{}', { status: 200 });
    }
    if (init?.method === 'DELETE') return new Response(null);
    if (url.endsWith('/sessions')) {
      return Response.json({
        sessionId: crypto.randomUUID(),
        historyStorage: 'client',
        currentModelId: 'gemini-4-neon-acp',
        models: [],
      });
    }
    turnIndex++;
    if (turnIndex === 1) {
      return sse([
        ['usage', { used: 1500, size: 100000 }],
        ['tool_call', { id: 'c1', name: 'list_dir', arguments: { path: '.' } }],
        [
          'done',
          {
            stopReason: 'end_turn',
            toolCalls: [{ id: 'c1', name: 'list_dir', arguments: { path: '.' } }],
            usage: { inputTokens: 1200, outputTokens: 300, cachedReadTokens: 100, totalTokens: 1600 },
          },
        ],
      ]);
    }
    return sse([
      ['usage', { used: 4000, size: 100000 }],
      ['message', { text: 'all done' }],
      [
        'done',
        {
          stopReason: 'end_turn',
          usage: { inputTokens: 800, outputTokens: 400, cachedReadTokens: 2000, totalTokens: 3200 },
        },
      ],
    ]);
  });

  const reporter = new YxUsageReporter(root, () => 'yi-fixture-key');
  const history = new RemoteAcpHistory(join(root, 'history.sqlite'));
  const remote = new RemoteWorkAcp(
    'https://yxai.chat/acp/api/sessions',
    'yi-fixture-key',
    root,
    process.execPath,
    'gemini-4-neon-acp',
    () => 'read-only',
  );
  const record: TerminalRecord = {
    id: 'term-1',
    name: 'Remote AGY',
    projectId: 'proj-1',
    workspace,
    mode: 'acp',
    engine: 'antigravity',
    remoteEndpoint: 'https://yxai.chat/acp/api/sessions',
    remoteDefaultModel: 'gemini-4-neon-acp',
    remotePermission: 'read-only',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  let done!: () => void;
  const completed = new Promise<void>((resolve) => {
    done = resolve;
  });
  const pendingAdds: Promise<void>[] = [];
  const acp = new WorkAcp(
    record,
    undefined,
    {},
    () => {},
    remote,
    history,
    undefined,
    [],
    {
      started: () => {},
      finished: () => done(),
      discarded: () => {},
    },
    undefined,
    (model, usage) => {
      pendingAdds.push(reporter.add(model, usage));
    },
  );

  try {
    await reporter.flush();
    await acp.open();
    await acp.send('check workspace');
    await completed;
    await Promise.all(pendingAdds);

    expect(acp.state.usage).toEqual({ used: 4000, size: 100000 });
    const stored = JSON.parse(await readFile(join(root, 'yispace-usage.json'), 'utf8')) as Array<Record<string, unknown>>;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      model: 'gemini-4-neon-acp',
      inputTokens: 2000,
      outputTokens: 700,
      cachedReadTokens: 2100,
      cachedWriteTokens: 0,
      totalTokens: 4800,
    });

    await reporter.flush();
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]).toMatchObject({
      model: 'gemini-4-neon-acp',
      inputTokens: 2000,
      outputTokens: 700,
      cacheReadTokens: 2100,
      cacheWriteTokens: 0,
      totalTokens: 4800,
    });
  } finally {
    await acp.close();
    await reporter.close();
  }
});
