import { isDeepStrictEqual, parseEnv } from 'node:util';
import { parse, stringify } from 'smol-toml';
import { BUILTIN_PROVIDER_BASE } from '../shared/provider';
import type { WorkEngine } from '../shared/work-engines';
import type { TerminalConfigDocument, TerminalQuickConfig } from '../shared/workbench';

type Settings = Record<string, unknown>;
type Fields = Omit<TerminalQuickConfig, 'revision'>;
const claudeModels = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_REASONING_MODEL',
];
const geminiKeys = ['GOOGLE_GEMINI_BASE_URL', 'GEMINI_API_KEY', 'GEMINI_MODEL'];

function object(value: unknown, label: string): Settings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' 必须是对象');
  return value as Settings;
}

export function jsonSettings(content: string, name: string): Settings {
  try {
    return object(JSON.parse(content.replace(/^\uFEFF/, '')), name);
  } catch {
    throw new Error(name + ' 必须是有效的 JSON 对象，例如 {}');
  }
}

function readJson(document: TerminalConfigDocument) {
  return document.content.trim() ? jsonSettings(document.content, document.name) : {};
}

function json(data: Settings) {
  return JSON.stringify(data, null, 2) + '\n';
}

function text(value: unknown) {
  return typeof value === 'string' ? value : '';
}

function readToml(content: string): Settings {
  try {
    return parse(content.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('config.toml 格式有误，请先在配置文件中修正');
  }
}

function patchToml(content: string, provider: string, root: Settings, fields: Settings) {
  const pending = { ...root };
  const options = { ...fields };
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  let section: Settings | undefined = pending;
  let found = false;
  const result: string[] = [];
  function append(values: Settings) {
    if (Object.keys(values).length) result.push(stringify(values).trimEnd().replaceAll('\n', newline));
  }
  for (const line of content ? content.split(/\r?\n/) : []) {
    if (/^\s*\[/.test(line)) {
      if (section) append(section);
      const header = /^\s*\[\s*model_providers\s*\.\s*([^\]]+)\]/.exec(line)?.[1].trim();
      section =
        header && [provider, JSON.stringify(provider), "'" + provider + "'"].includes(header)
          ? options
          : undefined;
      if (section) found = true;
    }
    const assignment = /^(\s*([\w-]+)\s*=\s*)(?:"(?:[^"\\]|\\.)*"|'[^']*'|true|false)(\s*(?:#.*)?)$/.exec(
      line,
    );
    if (section && assignment && Object.hasOwn(section, assignment[2])) {
      result.push(assignment[1] + JSON.stringify(section[assignment[2]]) + assignment[3]);
      delete section[assignment[2]];
    } else result.push(line);
  }
  if (section) append(section);
  if (!found) append({ model_providers: { [provider]: fields } });
  return result.join(newline).trimEnd() + newline;
}

function codexConfig(primary: TerminalConfigDocument, secondary: TerminalConfigDocument) {
  const config = readToml(primary.content);
  const auth = readJson(secondary);
  const providers = object(config.model_providers ?? {}, 'model_providers');
  const selected = text(config.model_provider);
  const existing = Object.hasOwn(providers, selected) ? object(providers[selected], '模型供应商') : {};
  const provider =
    selected && selected !== 'openai' && !existing.env_key && !existing.experimental_bearer_token
      ? selected
      : 'yispace';
  const current = Object.hasOwn(providers, provider) ? object(providers[provider], '模型供应商') : {};
  return {
    values: {
      baseUrl: text(existing.base_url) || text(config.openai_base_url) || BUILTIN_PROVIDER_BASE,
      apiKey: text(auth.OPENAI_API_KEY),
      modelId: text(config.model),
    },
    update({ baseUrl, apiKey, modelId }: Fields) {
      if (current.env_key || current.experimental_bearer_token)
        throw new Error('此供应商使用独立认证，请先在 config.toml 中确认认证方式');
      const root = { model: modelId, model_provider: provider, cli_auth_credentials_store: 'file' };
      const fields = {
        name: text(current.name) || 'YiSpace',
        base_url: baseUrl,
        wire_api: 'responses',
        requires_openai_auth: true,
      };
      const output = patchToml(primary.content, provider, root, fields);
      const expected = {
        ...config,
        ...root,
        model_providers: { ...providers, [provider]: { ...current, ...fields } },
      };
      if (!isDeepStrictEqual(structuredClone(readToml(output)), structuredClone(expected)))
        throw new Error('无法安全更新此 TOML，请在配置文件中手动编辑');
      return [output, json({ ...auth, auth_mode: 'apikey', OPENAI_API_KEY: apiKey })];
    },
  };
}

export function geminiEnvironment(content: string) {
  const values = parseEnv(content.replace(/^\uFEFF/, ''));
  return Object.fromEntries(
    geminiKeys.filter((key) => values[key] !== undefined).map((key) => [key, values[key]]),
  );
}

function updateEnv(content: string, values: Record<string, string>) {
  const lines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => {
      const key = /^\s*(?:export\s+)?([\w]+)\s*=/.exec(line)?.[1];
      return !key || !Object.hasOwn(values, key);
    });
  while (lines.at(-1) === '') lines.pop();
  for (const [key, value] of Object.entries(values)) {
    const literal = /[\s#'"]/.test(value) && !value.includes("'") ? "'" + value + "'" : value;
    lines.push(key + '=' + literal);
  }
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const output = lines.join(newline) + newline;
  if (!isDeepStrictEqual(geminiEnvironment(output), values))
    throw new Error('请检查 .env 中的引号和输入内容');
  return output;
}

export function quickSettings(
  engine: WorkEngine,
  primary: TerminalConfigDocument,
  secondary: TerminalConfigDocument,
  environment: NodeJS.ProcessEnv = {},
) {
  if (engine === 'codex') return codexConfig(primary, secondary);
  const settings = readJson(primary);
  const defaultBase = new URL(BUILTIN_PROVIDER_BASE).origin;
  if (engine === 'claudeCode') {
    const onboarding = readJson(secondary);
    const env = object(settings.env ?? {}, 'settings.json 中的 env');
    return {
      values: {
        baseUrl: text(env.ANTHROPIC_BASE_URL) || defaultBase,
        apiKey: text(env.ANTHROPIC_AUTH_TOKEN) || text(env.ANTHROPIC_API_KEY),
        modelId: claudeModels.map((key) => text(env[key])).find(Boolean) || '',
      },
      update({ baseUrl, apiKey, modelId }: Fields) {
        const updated = {
          ...env,
          ANTHROPIC_AUTH_TOKEN: apiKey,
          ANTHROPIC_API_KEY: apiKey,
          ANTHROPIC_BASE_URL: baseUrl,
          ...Object.fromEntries(claudeModels.map((key) => [key, modelId])),
          CLAUDE_CODE_EFFORT_LEVEL: 'high',
        };
        return [json({ ...settings, env: updated }), json({ ...onboarding, hasCompletedOnboarding: true })];
      },
    };
  }
  const env = geminiEnvironment(secondary.content);
  return {
    values: {
      baseUrl: (env.GOOGLE_GEMINI_BASE_URL ?? environment.GOOGLE_GEMINI_BASE_URL) || defaultBase,
      apiKey: env.GEMINI_API_KEY ?? environment.GEMINI_API_KEY ?? '',
      modelId: env.GEMINI_MODEL ?? environment.GEMINI_MODEL ?? '',
    },
    update({ baseUrl, apiKey, modelId }: Fields) {
      return [
        json({ ...settings, modelProvider: 'gemini' }),
        updateEnv(secondary.content, {
          GOOGLE_GEMINI_BASE_URL: baseUrl,
          GEMINI_API_KEY: apiKey,
          GEMINI_MODEL: modelId,
        }),
      ];
    },
  };
}
