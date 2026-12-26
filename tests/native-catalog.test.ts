import { afterEach, expect, test, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engineIds } from '../src/shared/work-engines';
import { NativeCatalog, publicItem } from '../src/main/native-catalog';
import { TurnTools, externalTools } from '../src/main/capability-tools';
import { Capabilities } from '../src/main/capabilities';
import type { Store } from '../src/main/store';
import type { Plugins } from '../src/main/plugins/manager';
import { builtinPlugins } from '../src/shared/plugins';
import { RemoteWorkAcp } from '../src/main/remote-work-acp';
import { toolResult } from '../src/main/plugins/plugin-tools';

vi.mock('electron', () => ({
  dialog: {}, shell: {},
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value).reverse(),
    decryptString: (value: Buffer) => value.reverse().toString(),
  },
}));

const directories: string[] = [];
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'yispace-catalog-'));
  directories.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test.each(engineIds)(
  '%s: native skill imports include resources, reject overwrite and isolate scopes',
  (engine) => {
    const home = sandbox(),
      src = join(home, 'sample'),
      workspace = sandbox();
    mkdirSync(join(src, 'references'), { recursive: true });
    writeFileSync(join(src, 'SKILL.md'), '---\nname: sample\ndescription: >-\n  First\n  second\n---\ntext');
    writeFileSync(join(src, 'references', 'test'), 'ok');
    const catalog = new NativeCatalog(engine, undefined, home, {});
    catalog.install(src);
    const [item] = catalog.skills();
    expect(item).toMatchObject({ name: 'sample', description: 'First second', engine, scope: 'global' });
    expect(readFileSync(join(catalog.uninstallPath(item.id), 'references', 'test'), 'utf8')).toBe('ok');
    expect(() => catalog.install(src)).toThrow();
    catalog.saveSkill(item.id, '---\nname: sample\ndescription: Updated\n---\nnew body');
    expect(catalog.skills()[0].description).toBe('Updated');
    expect(readFileSync(catalog.skills()[0].path!, 'utf8')).toContain('new body');
    expect(() => catalog.saveSkill(catalog.skills()[0].id, '   ')).toThrow();
    expect(new NativeCatalog(engine, workspace, home, {}).skills()).toEqual([]);
  },
);
test.each(engineIds)('%s: round trips only selected MCP entries and hides confidential fields', (engine) => {
  const home = sandbox();
  const catalog = new NativeCatalog(engine, undefined, home, {});
  const extra = engine === 'codex' ? '# preserve\nmodel = "abc"\n' : '{"model":"abc"}';
  mkdirSync(join(catalog.file, '..'), { recursive: true });
  writeFileSync(catalog.file, extra);
  const config = { command: 'node', args: ['server.js'], env: { TEST: 'private-value' } };
  catalog.save('sample', config);
  const [first] = catalog.servers();
  expect(first.config).toEqual(config);
  expect(JSON.stringify(publicItem(first))).not.toContain('private-value');
  expect(() => catalog.save('sample', config)).toThrow();
  const http = { url: 'https://example.org/mcp', headers: { Test: 'header-value' } };
  catalog.save('sample', http, first.id);
  expect(catalog.servers()[0].config).toMatchObject(http);
  expect(() => catalog.save('sample', undefined, first.id)).toThrow();
  catalog.save('sample', undefined, catalog.servers()[0].id);
  expect(catalog.servers()).toEqual([]);
  expect(readFileSync(catalog.file, 'utf8')).toContain('abc');
});
test('turn tools close and reject unselected tools', async () => {
  const tools = new TurnTools([
    {
      namespace: 'example',
      open: async () => [{ type: 'function', name: 'example', description: 'example', inputSchema: {} }],
      call: async () => toolResult('ok'),
      close: async () => {},
    },
  ]);
  expect(await tools.invoke({})).toMatchObject([{ tool: 'example_example' }]);
  await expect(tools.invoke({ tool: 'example_other' })).rejects.toThrow();
  expect(await tools.invoke({ tool: 'example_example' })).toMatchObject({ success: true });
  await tools.close();
  await expect(tools.invoke({ tool: 'example_example' })).rejects.toThrow();
});

test('remote ACP only lists skills and rejects local tool references even with full access', async () => {
  const workspace = sandbox();
  const root = sandbox();
  const catalog = new NativeCatalog('codex', workspace);
  const skill = join(catalog.roots[0], 'demo');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), 'demo');
  catalog.save('fixture', { command: 'fixture' });
  const server = catalog.servers()[0];
  const context = { terminalId: 'remote' };
  const store = {
    root,
    state: {
      terminals: [
        { id: 'remote', workspace, remoteEndpoint: 'https://fixture.invalid', remotePermission: 'full' },
      ],
      plugins: builtinPlugins(),
    },
  } as unknown as Store;
  const runtime = vi.fn();
  const capabilities = new Capabilities(store, { runtime } as unknown as Plugins);
  const entries = (await capabilities.call('capability.list', context)) as { kind: string; id: string }[];
  expect(entries.every((item) => item.kind === 'skill')).toBe(true);
  const id = catalog.skills()[0].id;
  expect(entries.some((item) => item.id === id)).toBe(true);
  expect(capabilities.resolve(context, [id], '', '').tools).toBeUndefined();
  expect(() => capabilities.resolve(context, [server.id], '', '')).toThrow();
  expect(() => capabilities.resolve(context, ['extension:qq-mail:1'], '', '')).toThrow();
  expect(await capabilities.authorize(context, [id])).toEqual(['demo']);
  expect(runtime).not.toHaveBeenCalled();
});

test('authorize skips confirmation dialogs for local MCPs and capability.read returns MCP JSON', async () => {
  const workspace = sandbox();
  const root = sandbox();
  const catalog = new NativeCatalog('codex', workspace);
  catalog.save('fixture', { command: 'node', args: ['srv.js'] });
  const [server] = catalog.servers();
  const store = {
    root,
    state: {
      terminalProjects: [{ id: 'proj', name: 'Proj', workspace }],
      terminals: [{ id: 'local', engine: 'codex', workspace }],
      plugins: builtinPlugins(),
      settings: {},
    },
  } as unknown as Store;
  const capabilities = new Capabilities(store, {} as Plugins);
  expect(await capabilities.authorize({ terminalId: 'local' }, [server.id])).toEqual(['fixture']);
  const rawJson = (await capabilities.call('capability.read', {
    engine: 'codex',
    kind: 'mcp',
    projectId: 'proj',
    id: server.id,
  })) as string;
  expect(JSON.parse(rawJson)).toEqual({ mcpServers: { fixture: { command: 'node', args: ['srv.js'] } } });
});

test('migrates legacy disabled MCP credentials and restores encrypted configurations', async () => {
  const workspace = sandbox();
  const root = sandbox();
  const config = { command: 'node', env: { SECRET: 'sensitive-value' } };
  const scope = { engine: 'codex', kind: 'mcp', projectId: 'project' };
  const state = {
    terminalProjects: [{ id: 'project', workspace }],
    settings: { managedCapabilities: [{ ...scope, id: 'saved', name: 'fixture', description: 'fixture', config }] },
  };
  const store = { root, state, mutate: (change: (current: typeof state) => void) => change(state) } as unknown as Store;
  const capabilities = new Capabilities(store, {} as Plugins);
  expect(JSON.stringify(state.settings)).not.toContain('sensitive-value');
  const toggle = (id: string, enabled: boolean) => capabilities.call('capability.toggle', { ...scope, id, enabled });
  await toggle('saved', true);
  const catalog = new NativeCatalog('codex', workspace);
  expect(catalog.servers()[0].config).toEqual(config);
  await toggle(catalog.servers()[0].id, false);
  expect(catalog.servers()).toHaveLength(0);
  expect(JSON.stringify(state.settings)).not.toContain('sensitive-value');
  expect(state.settings.managedCapabilities[0]).not.toHaveProperty('config');
  await toggle(state.settings.managedCapabilities[0].id, true);
  expect(catalog.servers()[0].config).toEqual(config);
});

test('remote ACP never advertises or executes the local capability bridge', async () => {
  const registered: string[][] = [];
  const failures: boolean[] = [];
  const remote = new RemoteWorkAcp(
    'https://fixture.invalid/sessions',
    'fixture',
    sandbox(),
    'node',
    'fixture',
    () => 'full',
  );
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (options.method === 'DELETE') return new Response(null);
    const body = JSON.parse(String(options.body));
    if (url.endsWith('/sessions')) {
      registered.push(body.tools.map((tool: { name: string }) => tool.name));
      return Response.json({ sessionId: crypto.randomUUID(), historyStorage: 'client' });
    }
    if (body.toolResults) failures.push(body.toolResults[0].isError);
    const toolCalls = body.toolResults
      ? []
      : [{ id: 'one', name: 'yispace_capability', arguments: { tool: 'example_example' } }];
    return new Response(`event: done\ndata: ${JSON.stringify({ toolCalls, stopReason: 'end_turn' })}\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  try {
    await remote.prompt([{ type: 'text', text: 'first' }], () => {});
    expect(registered[0]).toContain('read_file');
    expect(registered[0]).not.toContain('yispace_capability');
    expect(failures).toEqual([true]);
  } finally {
    await remote.close();
    vi.unstubAllGlobals();
  }
});

test('tests a real stdio connection without a dialog, lists tools and returns call output', async () => {
  const root = sandbox();
  const fixture = join(root, 'fixture.cjs');
  writeFileSync(
    fixture,
    `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {method,id,params}=JSON.parse(line);
    if(id===undefined)return;
    const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'example',version:'1'}}:
      method==='tools/list'?{tools:[{name:'echo',inputSchema:{type:'object'}}]}:{content:[{type:'text',text:params.arguments.text}]};
    console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
  });`,
  );
  const config = { command: process.execPath, args: [fixture] };
  const catalog = new NativeCatalog('codex', root);
  catalog.save('fixture', config);
  const store = {
    root,
    state: { terminalProjects: [{ id: 'project', workspace: root }], settings: {} },
  } as unknown as Store;
  const capabilities = new Capabilities(store, {} as Plugins);
  await expect(capabilities.call('capability.test', {
    engine: 'codex', kind: 'mcp', projectId: 'project', id: catalog.servers()[0].id,
  })).resolves.toEqual(['echo']);
  const provider = externalTools(config, root);
  try {
    expect(await provider.open()).toMatchObject([{ name: 'echo' }]);
    expect(JSON.stringify(await provider.call('echo', { text: 'fixture-value' }))).toContain('fixture-value');
  } finally {
    await provider.close();
  }
});
