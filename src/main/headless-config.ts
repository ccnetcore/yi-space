import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parseDocument } from 'yaml';
import { z } from 'zod';

const absolutePath = z.string().trim().min(1).max(4096).refine(isAbsolute, 'Expected an absolute path');
const configSchema = z.strictObject({
  hostName: z.string().trim().min(1).max(80).default('YiSpace headless host'),
  dataDir: absolutePath.optional(),
  codexExecutable: absolutePath.optional(),
  credentialKeyFile: absolutePath.optional(),
  listen: z
    .strictObject({
      enabled: z.boolean().default(false),
      port: z.number().int().min(1024).max(65535).default(17788),
      host: z.enum(['127.0.0.1', '0.0.0.0']).default('127.0.0.1'),
      allowedIps: z.array(z.ipv4()).min(1).max(256).optional(),
    })
    .prefault({}),
});

function readYaml(path: string) {
  const document = parseDocument(readFileSync(path, 'utf8'), { uniqueKeys: true, prettyErrors: false });
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem) throw new Error(`Invalid YAML in ${path}: ${problem.code}`);
  return document;
}

export function setListenEnabled(path: string, enabled: boolean) {
  const metadata = lstatSync(path);
  if (!metadata.isFile()) throw new Error('请直接修改配置文件，不能替换符号链接');
  const document = readYaml(path);
  const current = configSchema.parse(document.toJS({ maxAliasCount: 0 }));
  if (current.listen.enabled === enabled) return false;
  document.setIn(['listen', 'enabled'], enabled);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, document.toString(), { flag: 'wx', mode: 0o600 });
    if (process.platform !== 'win32') {
      chownSync(temporary, metadata.uid, metadata.gid);
      chmodSync(temporary, metadata.mode & 0o777);
    }
    configSchema.parse(readYaml(temporary).toJS({ maxAliasCount: 0 }));
    renameSync(temporary, path);
    return true;
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function loadHeadlessConfig(args: string[], env: NodeJS.ProcessEnv = process.env) {
  const { values } = parseArgs({
    args,
    options: {
      config: { type: 'string', multiple: true },
      'check-config': { type: 'boolean' },
      pair: { type: 'boolean' },
    },
  });
  if (values.config && (values.config.length !== 1 || !values.config[0].trim()))
    throw new Error('Specify --config once with a non-empty path');
  const defaultPath = join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'yispace', 'headless.yaml');
  const explicit = values.config?.[0] ?? env.YISPACE_CONFIG?.trim();
  const path = explicit ? resolve(explicit) : existsSync(defaultPath) ? defaultPath : undefined;
  const result = configSchema.safeParse(path ? readYaml(path).toJS({ maxAliasCount: 0 }) : {});
  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`,
    );
    throw new Error(`Invalid headless config: ${issues.join('; ')}`);
  }
  const config = result.data;
  if (values.pair && !config.listen.enabled) throw new Error('--pair requires listen.enabled: true');
  const dataDir =
    config.dataDir ??
    resolve(
      env.YISPACE_DATA_DIR ||
        join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'yispace-headless'),
    );
  return {
    config: { ...config, dataDir },
    path,
    check: !!values['check-config'],
    pair: !!values.pair,
  };
}

export function codexVendorPath(root: string, platform: NodeJS.Platform, arch: string) {
  const target =
    platform === 'linux' && arch === 'x64'
      ? 'x86_64-unknown-linux-musl'
      : platform === 'linux' && arch === 'arm64'
        ? 'aarch64-unknown-linux-musl'
        : platform === 'win32' && arch === 'x64'
          ? 'x86_64-pc-windows-msvc'
          : undefined;
  if (!target) throw new Error(`Unsupported Codex platform: ${platform}/${arch}`);
  const executable = join(target, 'bin', platform === 'win32' ? 'codex.exe' : 'codex');
  const packaged = join(root, 'codex', executable);
  if (existsSync(packaged)) return packaged;
  return join(root, 'node_modules', '@openai', `codex-${platform}-${arch}`, 'vendor', executable);
}
