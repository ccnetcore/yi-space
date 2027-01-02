import { expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { TerminalConfig } from '../src/main/terminal-config';
import { workRuntimes } from '../src/main/work-engine-runtime';
import type { TerminalRecord } from '../src/shared/workbench';

function fixture() {
  const root = join(mkdtempSync(join(tmpdir(), 'yispace-codex-config-')), 'codex-settings');
  return { root, config: new TerminalConfig(() => ({ CODEX_HOME: root })) };
}

it('lists missing files without creating directories, then creates only after explicit confirmation', () => {
  const { root, config } = fixture();
  expect(config.list().map((file) => [file.name, file.exists])).toEqual([
    ['config.toml', false],
    ['auth.json', false],
  ]);
  expect(existsSync(root)).toBe(false);
  const document = config.read('config.toml');
  expect(document).toMatchObject({ content: '', revision: 'missing', exists: false });
  expect(() => config.save('config.toml', 'model = "fixture"\n', document.revision, false)).toThrow(
    '确认创建',
  );
  const saved = config.save('config.toml', 'model = "fixture"\n', document.revision, true);
  expect(saved.exists).toBe(true);
  expect(readFileSync(join(root, 'config.toml'), 'utf8')).toBe('model = "fixture"\n');
  expect(readdirSync(root)).toEqual(['config.toml']);
});

it('edits empty files and rejects stale revisions for updates or file creation', () => {
  const { root, config } = fixture();
  mkdirSync(root);
  writeFileSync(join(root, 'config.toml'), '');
  const original = config.read('config.toml');
  expect(original.exists).toBe(true);
  expect(original.content).toBe('');
  const saved = config.save('config.toml', '# fixture', original.revision, false);
  writeFileSync(join(root, 'config.toml'), '# changed externally');
  expect(() => config.save('config.toml', '# stale', saved.revision, false)).toThrow('其他程序修改');
  expect(readFileSync(join(root, 'config.toml'), 'utf8')).toBe('# changed externally');
  const missing = config.read('auth.json');
  writeFileSync(join(root, 'auth.json'), '{}');
  expect(() => config.save('auth.json', '{}', missing.revision, true)).toThrow('其他程序修改');
});

it('validates auth JSON without revealing input in errors and never lists credential contents', () => {
  const { config } = fixture();
  expect(() => config.save('auth.json', '{"fixture-secret":', 'missing', true)).toThrow('有效的 JSON 对象');
  expect(() => config.save('auth.json', '[]', 'missing', true)).toThrow('JSON 对象');
  const saved = config.save('auth.json', '{"OPENAI_API_KEY":"fixture-secret"}', 'missing', true);
  expect(saved.content).toContain('fixture-secret');
  expect(JSON.stringify(config.list())).not.toContain('fixture-secret');
  expect(() => config.read('../other' as 'auth.json')).toThrow('不支持');
});

it('writes Codex API credentials and edits the selected provider without replacing projects or comments', () => {
  const { config } = fixture();
  expect(config.quick()).toMatchObject({ baseUrl: 'https://yxai.chat/v1', apiKey: '', modelId: '' });
  config.saveQuick({ ...config.quick(), modelId: 'first', apiKey: 'fixture-only' });
  const created = parse(config.read('config.toml').content);
  expect(created).toMatchObject({
    model: 'first',
    model_provider: 'yispace',
    model_providers: {
      yispace: { wire_api: 'responses', base_url: 'https://yxai.chat/v1', requires_openai_auth: true },
    },
  });
  expect(config.read('config.toml').content).not.toContain('fixture-only');
  expect(JSON.parse(config.read('auth.json').content)).toMatchObject({
    OPENAI_API_KEY: 'fixture-only',
    auth_mode: 'apikey',
  });
  const original = [
    '# existing',
    'model = "first" # my model',
    'model_provider = "custom"',
    '[model_providers."custom"]',
    'base_url = "https://old.test/v1"',
    'name = "Old Provider"',
    '[model_providers.custom.http_headers]',
    'X-Test = "abc"',
    '[projects."/work"]',
    'trust_level = "trusted"',
  ].join('\n');
  config.save('config.toml', original, config.read('config.toml').revision, false);
  expect(config.quick()).toMatchObject({
    baseUrl: 'https://old.test/v1',
    modelId: 'first',
    apiKey: 'fixture-only',
  });
  config.saveQuick({ ...config.quick(), baseUrl: 'https://new.test/v1', modelId: 'second' });
  const result = config.read('config.toml').content;
  expect(result).toContain('model = "second" # my model');
  expect(parse(result)).toMatchObject({
    model_provider: 'custom',
    model_providers: {
      custom: { name: 'Old Provider', base_url: 'https://new.test/v1', http_headers: { 'X-Test': 'abc' } },
    },
    projects: { '/work': { trust_level: 'trusted' } },
  });
});

it('merges all Claude models, both tokens, high effort and onboarding, and rejects stale edits to either file', () => {
  const { root } = fixture();
  const config = new TerminalConfig(() => ({ CLAUDE_CONFIG_DIR: root }), 'claudeCode');
  expect(config.list().map((file) => file.path)).toEqual([
    join(root, 'settings.json'),
    join(root, '.claude.json'),
  ]);
  expect(config.quick().baseUrl).toBe('https://yxai.chat');
  config.save(
    'settings.json',
    JSON.stringify({
      permissions: { allow: [] },
      env: {
        KEEP_ME: 'other',
        ANTHROPIC_API_KEY: 'old',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'old-model',
      },
    }),
    'missing',
    true,
  );
  const stale = config.quick();
  expect(stale).toMatchObject({ apiKey: 'old', modelId: 'old-model' });
  config.save('.claude.json', '{"projects":{"work":{}}}', 'missing', true);
  expect(() => config.saveQuick({ ...stale, modelId: 'unexpected' })).toThrow('其他程序修改');
  expect(config.quick().modelId).toBe('old-model');
  const fields = { modelId: 'claude-opus-4-8', baseUrl: 'https://example.test', apiKey: 'new-fixture' };
  config.saveQuick({ ...config.quick(), ...fields });
  expect(config.quick()).toMatchObject(fields);
  expect(JSON.parse(config.read('settings.json').content)).toEqual({
    permissions: { allow: [] },
    env: {
      KEEP_ME: 'other',
      ANTHROPIC_AUTH_TOKEN: fields.apiKey,
      ANTHROPIC_API_KEY: fields.apiKey,
      ANTHROPIC_BASE_URL: fields.baseUrl,
      ANTHROPIC_MODEL: fields.modelId,
      ANTHROPIC_REASONING_MODEL: fields.modelId,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: fields.modelId,
      ANTHROPIC_DEFAULT_OPUS_MODEL: fields.modelId,
      ANTHROPIC_DEFAULT_SONNET_MODEL: fields.modelId,
      CLAUDE_CODE_EFFORT_LEVEL: 'high',
    },
  });
  expect(JSON.parse(config.read('.claude.json').content)).toEqual({
    projects: { work: {} },
    hasCompletedOnboarding: true,
  });
  expect(() => config.read('auth.json')).toThrow('不支持');
  expect(() => config.save('settings.json', '[]', config.read('settings.json').revision, false)).toThrow(
    'JSON 对象',
  );
});

it('loads only the three AGY variables into new local ACP and terminal processes', () => {
  const { root } = fixture();
  const env = { GEMINI_HOME: root, OTHER: 'parent' };
  const config = new TerminalConfig(() => env, 'antigravity');
  const directory = join(root, 'antigravity-cli');
  expect(config.list().map((file) => file.path)).toEqual([
    join(directory, 'settings.json'),
    join(directory, '.env'),
  ]);
  expect(config.quick()).toMatchObject({ baseUrl: 'https://yxai.chat', apiKey: '', modelId: '' });
  const inherited = new TerminalConfig(
    () => ({ ...env, GEMINI_MODEL: 'inherited', GEMINI_API_KEY: 'env-fixture' }),
    'antigravity',
  );
  expect(inherited.quick()).toMatchObject({ modelId: 'inherited', apiKey: 'env-fixture' });
  config.save('settings.json', '{"keep":true}', 'missing', true);
  config.save(
    '.env',
    '# local\nOTHER=ignored\nexport GEMINI_MODEL=previous\nGEMINI_API_KEY="test#only"\n',
    'missing',
    true,
  );
  const previous = config.quick();
  expect(previous).toMatchObject({ modelId: 'previous', apiKey: 'test#only' });
  const record: TerminalRecord = {
    id: 's',
    name: 'test',
    engine: 'antigravity',
    workspace: root,
    createdAt: 1,
    updatedAt: 1,
  };
  const running = workRuntimes.antigravity.acpEnvironment(record, env, root);
  config.saveQuick({ ...previous, modelId: 'gemini-example', apiKey: 'new#key' });
  expect(JSON.parse(config.read('settings.json').content)).toEqual({ keep: true, modelProvider: 'gemini' });
  expect(config.read('.env').content).toContain('# local\nOTHER=ignored');
  expect(config.read('.env').content).toContain('GOOGLE_GEMINI_BASE_URL=https://yxai.chat');
  expect(inherited.quick()).toMatchObject({ modelId: 'gemini-example', apiKey: 'new#key' });
  expect(config.quick()).toMatchObject({ modelId: 'gemini-example', apiKey: 'new#key' });
  const expected = {
    GOOGLE_GEMINI_BASE_URL: 'https://yxai.chat',
    GEMINI_API_KEY: 'new#key',
    GEMINI_MODEL: 'gemini-example',
  };
  expect(running.GEMINI_MODEL).toBe('previous');
  expect(workRuntimes.antigravity.acpEnvironment(record, env, root)).toEqual({ ...env, ...expected });
  const terminal = workRuntimes.antigravity.terminal(record, root, root, env);
  expect(terminal.environment).toEqual(expected);
  expect(terminal.args.join(' ')).not.toContain('new#key');
  expect(() => config.saveQuick({ ...config.quick(), modelId: 'invalid\nOTHER=bad' })).toThrow('换行');
  expect(() => config.saveQuick({ ...config.quick(), baseUrl: 'file:///test' })).toThrow('HTTP');
  expect(() => config.read('.claude.json')).toThrow('不支持');
});
