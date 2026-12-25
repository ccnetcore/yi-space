import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { TurnTools } from '../src/main/capability-tools';
import { GitLabMcp } from '../src/main/plugins/gitlab-mcp';
import { Plugins } from '../src/main/plugins/manager';
import { QQMail } from '../src/main/plugins/qq-mail';
import { TencentDocs } from '../src/main/plugins/tencent-docs';
import { Store } from '../src/main/store';
import { Vault } from '../src/main/vault';
import type { GitLabSettings } from '../src/shared/plugins';

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from(text).reverse(),
    decryptString: (bytes: Buffer) => bytes.reverse().toString(),
  },
}));

const token = 'glpat-fixture-secret';
const settings = { url: 'https://gitlab.example.test:8443/internal/', project: 'org/group/app' };
const base = settings.url + 'api/v4';
const project = { id: 42, default_branch: 'main', path_with_namespace: settings.project };
const original = 'a'.repeat(40);
const head = 'b'.repeat(40);
const branch = (name: string, id = original) => ({
  name,
  protected: name === 'main',
  default: name === 'main',
  commit: { id },
});
const mr = {
  iid: 7,
  title: 'new feature',
  state: 'opened',
  web_url: 'https://gitlab.example.test/mr/7',
  source_branch: 'feature/test',
  target_branch: 'main',
  sha: head,
  source_project_id: 42,
  target_project_id: 42,
};
const changes = {
  commit_message: 'Add feature',
  confirm_write: true,
  actions: [{ action: 'update', file_path: 'src/main.ts', content: 'export {}', last_commit_id: original }],
};
const signal = new AbortController().signal;
const reply = (value: unknown) => Response.json(value);

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  let saved = '';
  const plugin = new GitLabMcp(
    () => saved,
    (value) => {
      saved = value;
    },
  );
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('unexpected fetch'));
  vi.stubGlobal('fetch', fetch);
  function valid() {
    fetch
      .mockResolvedValueOnce(reply({ id: 9 }))
      .mockResolvedValueOnce(reply(project))
      .mockResolvedValueOnce(reply(branch('main')));
  }
  async function configured(options: Partial<GitLabSettings> = {}) {
    valid();
    await plugin.configure({ token, settings: { ...settings, ...options } }, signal);
    const tools = plugin.tools(() => {});
    return { tools, call: (name: string, args = {}) => tools.call('gitlab_mcp_' + name, args) };
  }
  return { plugin, fetch, configured, valid, saved: () => saved };
}

it('binds the token to a self-hosted subpath and numeric project, with only read tools by default', async () => {
  const { fetch, configured } = fixture();
  const { tools, call } = await configured();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    base + '/user',
    base + '/projects/org%2Fgroup%2Fapp',
    base + '/projects/42/repository/branches/main',
  ]);
  const turn = new TurnTools([tools]);
  const catalog = JSON.stringify(await turn.invoke({}));
  expect(catalog).toContain('gitlab_mcp_list_tree');
  expect(catalog).not.toMatch(
    /create_branch|commit_files|create_merge_request|merge_merge_request|run_feature|glpat/,
  );
  for (const tool of [
    'create_branch',
    'commit_files',
    'create_merge_request',
    'merge_merge_request',
    'run_feature',
  ])
    expect((await call(tool, { ...changes, confirm_merge: true })).success).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(3);
  fetch.mockResolvedValueOnce(
    reply({
      content: Buffer.from('源码').toString('base64'),
      encoding: 'base64',
      last_commit_id: original,
      commit_id: head,
    }),
  );
  expect(
    JSON.stringify(
      await turn.invoke({
        tool: 'gitlab_mcp_get_file',
        args: { file_path: 'src/a #.ts', ref: 'feature/test' },
      }),
    ),
  ).toContain('源码');
  expect(fetch).toHaveBeenLastCalledWith(
    base + '/projects/42/repository/files/src%2Fa%20%23.ts?ref=feature%2Ftest',
    expect.objectContaining({
      redirect: 'error',
      headers: expect.objectContaining({ 'PRIVATE-TOKEN': token }),
    }),
  );
  await turn.close();
});

it('rejects invalid endpoints and incompatible permissions before sending any credentials', async () => {
  const { plugin, fetch } = fixture();
  for (const invalid of [
    { url: 'http://gitlab.lan' },
    { url: 'https://secret@host' },
    { url: 'file:///tmp' },
    { url: 'https://host/api/v4' },
    { url: 'https://host?secret' },
    { url: 'https://host#token' },
    { project: '../repo' },
    { automation: 'commit' },
    { access: 'write', automation: 'merge' },
  ])
    await expect(
      plugin.configure({ token, settings: { ...settings, ...invalid } }, signal),
    ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps the previous encrypted configuration on failure and hides error bodies and credentials', async () => {
  const { plugin, fetch, configured, saved } = fixture();
  const { call } = await configured({ url: 'http://gitlab.lan:8080', allowHttp: true, project: '42' });
  const before = saved();
  fetch.mockResolvedValueOnce(new Response(token, { status: 401 }));
  await expect(plugin.configure({ settings, token }, signal)).rejects.toThrow(/HTTP 401/);
  expect(saved()).toEqual(before);
  fetch.mockRejectedValueOnce(new Error(token));
  expect(JSON.stringify(await call('get_project'))).not.toContain(token);
  fetch.mockResolvedValueOnce(reply({ ...project, path_with_namespace: token }));
  expect(JSON.stringify(await call('get_project'))).not.toContain(token);
  plugin.clear();
  expect((await call('get_project')).success).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(6);
});

it('gates manual writes, validates paths and commit preconditions, and cannot escalate to merge', async () => {
  const { configured, fetch } = fixture();
  const { call } = await configured({ access: 'write' });
  const args = { ...changes, branch: 'feature/test' };
  for (const invalid of [
    { branch: 'main' },
    { confirm_write: false },
    { project: 'other' },
    { force: true },
    { actions: [{ ...changes.actions[0], file_path: '../test' }] },
    { actions: [{ ...changes.actions[0], last_commit_id: undefined }] },
  ])
    expect((await call('commit_files', { ...args, ...invalid })).success).toBe(false);
  expect((await call('merge_merge_request', { iid: 7, sha: head, confirm_merge: true })).success).toBe(false);
  expect((await call('run_feature', changes)).success).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(3);
  fetch.mockResolvedValueOnce(reply({ ...branch(args.branch), protected: true }));
  expect((await call('commit_files', args)).success).toBe(false);
  fetch
    .mockResolvedValueOnce(reply(branch(args.branch)))
    .mockResolvedValueOnce(reply({ id: head, parent_ids: [original] }));
  expect((await call('commit_files', args)).success).toBe(true);
  expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toEqual({
    branch: args.branch,
    actions: changes.actions,
    commit_message: changes.commit_message,
  });
  expect(fetch).toHaveBeenCalledTimes(6);
});

it('requires separate confirmation and rejects changed, foreign, or retargeted MRs before PUT', async () => {
  const { configured, fetch } = fixture();
  const { call } = await configured({ access: 'merge' });
  const args = { iid: 7, sha: head };
  expect((await call('merge_merge_request', args)).success).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(3);
  for (const unsafe of [
    { sha: original },
    { source_project_id: 43 },
    { target_project_id: 43 },
    { target_branch: 'release' },
    { source_branch: 'main' },
    { draft: true },
    { has_conflicts: true },
    { state: 'closed' },
  ]) {
    fetch.mockResolvedValueOnce(reply({ ...mr, ...unsafe }));
    expect((await call('merge_merge_request', { ...args, confirm_merge: true })).success).toBe(false);
  }
  expect(fetch.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);
});

it.each(['commit', 'mr', 'merge'] as const)(
  'runs the configured workflow through %s and no further',
  async (automation) => {
    const { configured, fetch } = fixture();
    const { call } = await configured({ access: automation === 'merge' ? 'merge' : 'write', automation });
    const args = { ...changes, ...(automation !== 'commit' && { title: mr.title }) };
    if (automation === 'merge') expect((await call('run_feature', args)).success).toBe(false);
    let source = '';
    fetch
      .mockImplementationOnce(async (_, options) => {
        source = JSON.parse(String(options?.body)).branch;
        return reply(branch(source));
      })
      .mockResolvedValueOnce(reply({ id: head, parent_ids: [original] }))
      .mockImplementationOnce(async () => reply({ ...mr, source_branch: source }))
      .mockImplementationOnce(async () => reply({ ...mr, source_branch: source }))
      .mockImplementationOnce(async () => reply(branch(source, head)))
      .mockImplementationOnce(async () => reply({ ...mr, source_branch: source, state: 'merged' }));
    const result = await call('run_feature', {
      ...args,
      ...(automation === 'merge' && { confirm_merge: true }),
    });
    expect(result.success, result.contentItems[0].text).toBe(true);
    expect(source).toMatch(/^feature\/[a-f0-9-]+$/);
    const writes = fetch.mock.calls
      .filter(([, options]) => options?.method !== 'GET')
      .map(([url, options]) => [
        String(url).slice((base + '/projects/42').length),
        options?.method,
        JSON.parse(String(options?.body)),
      ]);
    expect(writes).toEqual([
      ['/repository/branches', 'POST', { branch: source, ref: 'main' }],
      [
        '/repository/commits',
        'POST',
        { branch: source, actions: changes.actions, commit_message: changes.commit_message },
      ],
      ...(automation === 'commit'
        ? []
        : [['/merge_requests', 'POST', { source_branch: source, target_branch: 'main', title: mr.title }]]),
      ...(automation === 'merge' ? [['/merge_requests/7/merge', 'PUT', { sha: head }]] : []),
    ]);
  },
);

it('stops mid-workflow on revocation and reports completed steps without retrying', async () => {
  const { configured, fetch, plugin } = fixture();
  const { call } = await configured({ access: 'write', automation: 'mr' });
  fetch
    .mockImplementationOnce(async (_, options) => reply(branch(JSON.parse(String(options?.body)).branch)))
    .mockImplementationOnce(async () => {
      plugin.clear();
      return reply({ id: head, parent_ids: [original] });
    });
  const result = await call('run_feature', { ...changes, title: mr.title });
  expect(result.success).toBe(false);
  expect(JSON.parse(result.contentItems[0].text).progress.commit.id).toBe(head);
  expect(fetch).toHaveBeenCalledTimes(5);
});

it('does not retry a GitLab merge rejection or claim success, and returns the MR for follow-up', async () => {
  const { configured, fetch } = fixture();
  const { call } = await configured({ access: 'merge', automation: 'merge' });
  let source = '';
  fetch
    .mockImplementationOnce(async (_, options) => {
      source = JSON.parse(String(options?.body)).branch;
      return reply(branch(source));
    })
    .mockResolvedValueOnce(reply({ id: head, parent_ids: [original] }))
    .mockImplementationOnce(async () => reply({ ...mr, source_branch: source }))
    .mockImplementationOnce(async () => reply({ ...mr, source_branch: source }))
    .mockImplementationOnce(async () => reply(branch(source, head)))
    .mockResolvedValueOnce(new Response(token, { status: 405 }));
  const result = await call('run_feature', { ...changes, title: mr.title, confirm_merge: true });
  expect(result.success).toBe(false);
  expect(result.contentItems[0].text).not.toContain(token);
  expect(JSON.parse(result.contentItems[0].text)).toMatchObject({
    error: expect.stringContaining('405'),
    progress: { mr: { iid: 7 } },
  });
  expect(fetch.mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
});

it('routes only selected turns, invalidates stale tools and clears the dedicated vault on reset', async () => {
  const { valid } = fixture();
  const root = mkdtempSync(join(tmpdir(), 'yi-gitlab-'));
  const store = new Store(root);
  const vault = new Vault(root);
  const gitlab = new GitLabMcp(
    () => vault.getGitLabMcpConfig(),
    (value) => vault.saveGitLabMcpConfig(value),
  );
  const plugins = new Plugins(
    store,
    new QQMail(() => '', vi.fn()),
    new TencentDocs(() => '', vi.fn()),
    undefined,
    undefined,
    gitlab,
  );
  const id = 'gitlab-mcp';
  try {
    await plugins.call('plugin.check', { id });
    valid();
    await plugins.call('plugin.configure', { id, settings, token });
    const file = join(root, 'config', 'gitlab-mcp.bin');
    expect(readFileSync(file).includes(token)).toBe(false);
    expect(JSON.stringify(store.state.plugins)).not.toContain(token);
    expect(JSON.stringify(await plugins.call('plugin.detail', { id }))).not.toContain(token);
    expect(plugins.runtime('chat', 'agent', 'model').pluginTools).toHaveLength(0);
    const runtime = plugins.runtime('chat', 'agent', 'model', [id]);
    expect(JSON.stringify(runtime)).not.toContain(token);
    expect(runtime.instructions).toContain('gitlab_mcp_run_feature');
    await plugins.call('plugin.toggle', { id, enabled: false });
    await expect(runtime.pluginTools[0].open()).rejects.toThrow('已关闭');
    valid();
    await plugins.call('plugin.toggle', { id, enabled: true });
    await expect(runtime.pluginTools[0].open()).rejects.toThrow('已更改');
    const reconnected = plugins.runtime('chat', 'agent', 'model', [id]);
    valid();
    await plugins.call('plugin.configure', { id, settings, token });
    await expect(reconnected.pluginTools[0].open()).rejects.toThrow('已更改');
    plugins.reset();
    expect(existsSync(file)).toBe(false);
  } finally {
    store.close();
  }
});
