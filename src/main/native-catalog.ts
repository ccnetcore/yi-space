import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'smol-toml';
import { parse as yaml } from 'yaml';
import { z } from 'zod';
import type { Capability } from '../shared/capabilities';
import type { WorkEngine } from '../shared/work-engines';

const strings = z.record(z.string(), z.string());
export const serverName = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,80}$/)
  .refine((name) => !['__proto__', 'constructor', 'prototype', 'yispace', 'chat'].includes(name));
export const serverSchema = z.union([
  z
    .object({
      type: z.literal('stdio').optional(),
      command: z.string().trim().min(1),
      args: z.array(z.string()).optional(),
      env: strings.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('http').optional(),
      url: z.url({ protocol: /^https?$/ }),
      headers: strings.optional(),
    })
    .strict(),
]);
export type ServerConfig = z.infer<typeof serverSchema>;
export type NativeItem = Capability & { config?: ServerConfig; raw?: Record<string, unknown> };
export function publicItem({ config, raw, ...item }: NativeItem): Capability {
  return item;
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function within(root: string, file: string) {
  const rel = relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}
function checkRoot(root: string, target: string) {
  let existing = target;
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
  if (!within(realpathSync(root), realpathSync(existing))) throw new Error('目标目录指向工作区之外');
}
function metadata(file: string) {
  const buffer = Buffer.alloc(16384);
  const handle = openSync(file, 'r');
  try {
    const header = buffer
      .toString('utf8', 0, readSync(handle, buffer))
      .replace(/^\uFEFF/, '')
      .match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    return header ? yaml(header[1], { maxAliasCount: 0 }) : {};
  } finally {
    closeSync(handle);
  }
}
export function scanSkills(root: string, scope: Capability['scope'], engine?: WorkEngine): NativeItem[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .slice(0, 512)
    .flatMap((entry) => {
      const file = join(root, entry.name, 'SKILL.md');
      try {
        if (!(entry.isDirectory() || entry.isSymbolicLink()) || !lstatSync(file).isFile()) return [];
        const meta = metadata(file);
        const name = typeof meta?.name === 'string' ? meta.name.slice(0, 120) : entry.name;
        const description = typeof meta?.description === 'string' ? meta.description.slice(0, 500) : '';
        return [
          {
            id: digest([engine, file, realpathSync(file)]),
            kind: 'skill' as const,
            scope,
            engine,
            name,
            description,
            path: file,
          },
        ];
      } catch {
        return [];
      }
    });
}
export class NativeCatalog {
  readonly roots: string[];
  readonly file: string;
  readonly scope: 'project' | 'global';
  readonly base: string;
  constructor(
    readonly engine: WorkEngine,
    workspace?: string,
    home = homedir(),
    env = process.env,
  ) {
    this.scope = workspace ? 'project' : 'global';
    this.base = workspace || home;
    const codex = workspace ? join(workspace, '.codex') : env.CODEX_HOME || join(home, '.codex');
    const claude = workspace ? join(workspace, '.claude') : env.CLAUDE_CONFIG_DIR || join(home, '.claude');
    const gemini = workspace ? join(workspace, '.gemini') : env.GEMINI_HOME || join(home, '.gemini');
    const agents = join(this.base, '.agents');
    this.roots = (
      engine === 'codex'
        ? [agents, codex]
        : engine === 'claudeCode'
          ? [claude]
          : workspace
            ? [agents, join(workspace, '.agent'), gemini]
            : [join(gemini, 'config'), join(gemini, 'antigravity-cli'), join(gemini, 'antigravity')]
    ).map((dir) => join(dir, 'skills'));
    this.file =
      engine === 'codex'
        ? join(codex, 'config.toml')
        : engine === 'claudeCode'
          ? workspace
            ? join(workspace, '.mcp.json')
            : env.CLAUDE_CONFIG_DIR
              ? join(claude, '.claude.json')
              : join(home, '.claude.json')
          : join(workspace ? agents : join(gemini, 'config'), 'mcp_config.json');
  }
  skills() {
    return this.roots.flatMap((root) => scanSkills(root, this.scope, this.engine));
  }
  install(source: string, folder = basename(source)) {
    if (!folder || /[\\/:*?"<>|]|[. ]$/.test(folder) || folder === '..') throw new Error('无效技能目录名');
    const src = realpathSync(source);
    if (!lstatSync(join(src, 'SKILL.md')).isFile()) throw new Error('请选择包含 SKILL.md 的技能文件夹');
    metadata(join(src, 'SKILL.md'));
    const root = this.roots[0];
    if (this.scope === 'project') checkRoot(this.base, root);
    const dest = join(root, folder);
    if (existsSync(dest) || within(src, resolve(dest))) throw new Error('目标技能已存在或目录重叠');
    mkdirSync(root, { recursive: true });
    const temp = join(root, '.import-' + randomUUID());
    try {
      cpSync(src, temp, {
        recursive: true,
        filter: (path) => {
          if (lstatSync(path).isSymbolicLink()) throw new Error('技能中包含链接，请改用实际文件');
          return basename(path) !== '.git';
        },
      });
      renameSync(temp, dest);
    } finally {
      if (existsSync(temp)) rmSync(temp, { recursive: true });
    }
  }
  uninstallPath(id: string) {
    const file = this.skills().find((item) => item.id === id)?.path;
    if (!file) throw new Error('技能已变更，请刷新');
    const dir = dirname(file);
    if (this.scope === 'project') checkRoot(this.base, dir);
    if (!this.roots.includes(dirname(dir)) || lstatSync(dir).isSymbolicLink())
      throw new Error('请手动管理链接目录');
    return dir;
  }
  saveSkill(id: string, content: string) {
    if (!content.trim() || Buffer.byteLength(content, 'utf8') > 512000 || content.includes('\0'))
      throw new Error('技能说明不能为空且不能超过 500 KB');
    const file = this.skills().find((item) => item.id === id)?.path;
    if (!file) throw new Error('技能已变更，请刷新');
    const dir = dirname(file);
    if (this.scope === 'project') checkRoot(this.base, file);
    if (!this.roots.includes(dirname(dir)) || lstatSync(dir).isSymbolicLink() || lstatSync(file).isSymbolicLink())
      throw new Error('请手动管理链接目录');
    const header = content.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (header) {
      try {
        yaml(header[1], { maxAliasCount: 0 });
      } catch {
        throw new Error('技能前置元数据（YAML Frontmatter）格式无效');
      }
    }
    const temp = file + '.' + randomUUID();
    try {
      writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      renameSync(temp, file);
    } finally {
      if (existsSync(temp)) rmSync(temp, { force: true });
    }
  }
  private read() {
    if (this.scope === 'project') checkRoot(this.base, this.file);
    const text = existsSync(this.file) ? readFileSync(this.file, 'utf8') : '';
    const toml = this.engine === 'codex';
    const key = toml ? 'mcp_servers' : 'mcpServers';
    let data;
    try {
      data = text.trim() ? (toml ? parse(text) : JSON.parse(text.replace(/^\uFEFF/, ''))) : {};
    } catch {
      throw new Error(`无法解析原生配置，请检查 ${this.file}`);
    }
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error('MCP 配置格式错误');
    const servers: Record<string, Record<string, unknown>> = data[key] ?? {};
    if (
      Array.isArray(servers) ||
      typeof servers !== 'object' ||
      Object.values(servers).some((server) => !server || typeof server !== 'object' || Array.isArray(server))
    )
      throw new Error('MCP 配置格式错误');
    return { text, data, key, servers, toml };
  }
  servers(): NativeItem[] {
    const { servers } = this.read();
    return Object.entries(servers).map(([name, raw]) => {
      const { enabled, disabled, serverUrl, http_headers, ...rest } = raw;
      const parsed = serverSchema.safeParse({
        ...rest,
        ...(serverUrl ? { url: serverUrl } : {}),
        ...(http_headers ? { headers: http_headers } : {}),
      });
      const config = parsed.success ? parsed.data : undefined;
      const unavailable =
        disabled || enabled === false
          ? '原生配置已禁用'
          : !config
            ? '高级配置，请在原生客户端使用'
            : undefined;
      return {
        id: digest([this.file, name, raw]),
        kind: 'mcp',
        scope: this.scope,
        engine: this.engine,
        name,
        path: this.file,
        raw,
        config,
        unavailable,
        description: !config
          ? '原生配置'
          : 'command' in config
            ? `stdio · ${basename(config.command)}`
            : `HTTP · ${new URL(config.url).origin}`,
      };
    });
  }
  save(name: string, config?: ServerConfig, expectedId?: string) {
    this.saveAll({ [name]: config }, expectedId);
  }
  saveAll(changes: Record<string, ServerConfig | undefined>, expectedId?: string) {
    const { text, data, key, servers, toml } = this.read();
    let output = text;
    for (const [name, config] of Object.entries(changes)) {
      serverName.parse(name);
      const current = Object.hasOwn(servers, name) ? servers[name] : undefined;
      if (current ? digest([this.file, name, current]) !== expectedId : !!expectedId || !config)
        throw new Error('同名配置已存在或配置已改变，请刷新');
      if (config) {
        const { type, ...fields } = serverSchema.parse(config);
        servers[name] =
          'url' in fields
            ? this.engine === 'antigravity'
              ? { serverUrl: fields.url, ...(fields.headers && { headers: fields.headers }) }
              : toml
                ? { url: fields.url, ...(fields.headers && { http_headers: fields.headers }) }
                : { type: 'http', ...fields }
            : fields;
      } else delete servers[name];
      if (toml) {
        const section = new RegExp(`^\\s*\\[mcp_servers\\.(?:${name}|"${name}"|'${name}')(?:\\.|\\])`);
        let omit = false;
        output = output
          .split(/(?<=\n)/)
          .filter((line) => {
            if (/^\s*\[/.test(line)) omit = section.test(line);
            return !omit || /^\s*#/.test(line);
          })
          .join('');
        if (config) output += '\n' + stringify({ mcp_servers: { [name]: servers[name] } }) + '\n';
      }
    }
    data[key] = servers;
    if (toml) {
      const verified = parse(output);
      verified[key] ??= {};
      if (!isDeepStrictEqual(structuredClone(verified), structuredClone(data)))
        throw new Error('无法安全修改此 TOML，请在原生工具中编辑');
    } else output = JSON.stringify(data, null, 2) + '\n';
    if (existsSync(this.file) && !lstatSync(this.file).isFile())
      throw new Error('请通过原生工具管理链接配置');
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = this.file + '.' + randomUUID();
    try {
      writeFileSync(temp, output, { flag: 'wx', mode: 0o600 });
      if ((existsSync(this.file) ? readFileSync(this.file, 'utf8') : '') !== text)
        throw new Error('配置已被其他程序更新，请刷新');
      renameSync(temp, this.file);
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
