import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { WorkAcp } from '../src/main/work-acp';
import { RemoteAcpHistory } from '../src/main/remote-acp-history';
import { RemoteWorkAcp } from '../src/main/remote-work-acp';
import { acpControls, agyOptions } from '../src/main/agy-options';
import type { TerminalRecord } from '../src/shared/workbench';

const record: TerminalRecord = {
  id: 'agy', name: 'Test', engine: 'antigravity', mode: 'acp', projectId: 'test',
  workspace: process.cwd(), createdAt: 1, updatedAt: 1,
};
const choices = (...values: string[]) => values.map(value => ({ value, name: value }));

it('merges grouped model settings and availableModels without inventing levels for other models', () => {
  const controls = acpControls([{ id: 'model', currentValue: 'flash-low', options: [{ options: choices('flash-low', 'pro') }] }]);
  const catalog = agyOptions(controls, {
    id: 'model', kind: 'model', value: 'flash-low', choices: choices('flash-high', 'pro:high', 'pro:medium', 'solo-max'),
  });
  expect(catalog.options[0].choices.map(item => item.value)).toEqual(['flash', 'pro', 'solo-max']);
  expect(catalog.options[1].choices.map(item => item.value)).toEqual(['low', 'high']);
  expect(catalog.resolveModel('pro', 'high')).toBe('pro:high');
  expect(catalog.resolveModel('pro', 'low')).toBe('pro');
});

it('switches variant-only AGY over stdio and preserves compatible effort across model families', async () => {
  const script = [
    "const ids = ['flash-low', 'flash-high', 'pro:low', 'pro:high', 'plain'];",
    "const models = { currentModelId: ids[0], availableModels: ids.map(modelId => ({ modelId, name: modelId })) };",
    "require('node:readline').createInterface({input:process.stdin}).on('line', line => {",
    '  const {id,method,params} = JSON.parse(line);',
    '  let result = {};',
    "  if (method === 'initialize') result = { protocolVersion: 1, agentCapabilities: {} };",
    "  if (method === 'session/new') result = {sessionId: crypto.randomUUID(), models};",
    "  if (method === 'session/set_model' && ids.includes(params.modelId)) models.currentModelId = params.modelId;",
    "  if (method.startsWith('session/set')) result = {models};",
    "  console.log(JSON.stringify({jsonrpc:'2.0', id, result}));",
    '});',
  ].join('\n');
  const session = new WorkAcp(record, undefined, process.env, () => {}, undefined, undefined, undefined,
    [], undefined, undefined, undefined, { file: process.execPath, args: ['-e', script], cwd: record.workspace });
  try {
    await session.open();
    expect(session.state.options?.map(option => option.value)).toEqual(['flash', 'low']);
    expect(await session.tryConfigure('thinking_level', 'high')).toBe(true);
    expect(await session.tryConfigure('model', 'pro')).toBe(true);
    expect(session.state.options?.map(option => option.value)).toEqual(['pro', 'high']);
    expect(await session.tryConfigure('model', 'plain')).toBe(true);
    expect(session.state.options?.map(option => option.value)).toEqual(['plain']);
  } finally {
    await session.close();
  }
});

it('uses native thinking_level on remote AGY and restores it after a model change and reconnect', async () => {
  let model = 'flash', level = 'low';
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'DELETE') return new Response(null);
    const body = JSON.parse(String(init.body));
    if (url.endsWith('/config')) {
      expect(body.configId).toBe('thinking_level');
      level = body.value;
      requests.push(level);
    } else {
      model = body.modelId;
      level = 'low';
      requests.push(model);
    }
    return Response.json({ sessionId: randomUUID(), historyStorage: 'client', currentModelId: model,
      models: [{ id: 'flash' }, { id: 'pro' }], configOptions: [
        { type: 'select', id: 'thinking_level', currentValue: level, options: choices('low', 'high') },
      ] });
  });
  const remote = new RemoteWorkAcp('https://fixture.invalid/api/sessions', 'fixture', record.workspace,
    process.execPath, 'flash', () => 'read-only');
  const session = new WorkAcp(record, undefined, {}, () => {}, remote, new RemoteAcpHistory(':memory:'));
  try {
    await session.open();
    expect(await session.tryConfigure('thinking_level', 'high')).toBe(true);
    expect(await session.tryConfigure('model', 'pro')).toBe(true);
    await remote.close();
    await remote.open();
    expect(requests).toEqual(['flash', 'high', 'pro', 'high', 'pro', 'high']);
  } finally {
    await session.close();
    vi.unstubAllGlobals();
  }
});
