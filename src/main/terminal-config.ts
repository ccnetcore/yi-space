import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { WorkEngine } from '../shared/work-engines';
import {
  terminalConfigFiles,
  type TerminalConfigFile,
  type TerminalConfigDocument,
  type TerminalQuickConfig,
} from '../shared/workbench';
import { geminiEnvironment, jsonSettings, quickSettings } from './terminal-quick-config';

const LIMIT = 1024 * 1024;

function configuredDir(environment: NodeJS.ProcessEnv, variable: string) {
  const setting = Object.entries(environment).find(([key]) => key.toUpperCase() === variable)?.[1];
  if (setting && !isAbsolute(setting)) throw new Error(variable + ' 必须是绝对文件夹路径');
  return setting ? resolve(setting) : undefined;
}

export function codexHomeFromEnvironment(environment: NodeJS.ProcessEnv) {
  return configuredDir(environment, 'CODEX_HOME') ?? join(homedir(), '.codex');
}

export function agyLaunchEnvironment(env: NodeJS.ProcessEnv) {
  const config = new TerminalConfig(() => env, 'antigravity');
  return geminiEnvironment(config.read('.env').content);
}

export class TerminalConfig {
  constructor(
    private environment: () => NodeJS.ProcessEnv,
    private engine: WorkEngine = 'codex',
  ) {}

  private file(requested: string): TerminalConfigFile {
    const name = terminalConfigFiles[this.engine].find((candidate) => candidate === requested);
    if (!name) throw new Error('不支持的配置文件');
    const env = this.environment();
    let root: string;
    if (this.engine === 'codex') root = codexHomeFromEnvironment(env);
    else if (this.engine === 'claudeCode') {
      root =
        configuredDir(env, 'CLAUDE_CONFIG_DIR') ??
        (name === '.claude.json' ? homedir() : join(homedir(), '.claude'));
    } else root = join(configuredDir(env, 'GEMINI_HOME') ?? join(homedir(), '.gemini'), 'antigravity-cli');
    const path = join(root, name);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('配置路径不是普通文件，无法在此编辑');
      return { name, path, exists: true, size: stat.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { name, path, exists: false, size: 0 };
      throw new Error('无法访问配置文件，请检查文件类型和访问权限');
    }
  }

  list() {
    return terminalConfigFiles[this.engine].map((name) => this.file(name));
  }

  read(name: string): TerminalConfigDocument {
    const file = this.file(name);
    if (!file.exists) return { ...file, content: '', revision: 'missing' };
    if (file.size > LIMIT) throw new Error('配置文件超过 1 MB，请使用外部编辑器');
    let bytes: Buffer;
    try {
      bytes = readFileSync(file.path);
    } catch {
      throw new Error('读取配置失败，请检查文件权限');
    }
    return {
      ...file,
      content: bytes.toString('utf8'),
      revision: createHash('sha256').update(bytes).digest('hex'),
    };
  }

  private quickDocuments() {
    const documents = terminalConfigFiles[this.engine].map((name) => this.read(name));
    const revision = createHash('sha256')
      .update(JSON.stringify(documents.map((file) => [file.path, file.revision])))
      .digest('hex');
    return { documents, revision };
  }

  quick(): TerminalQuickConfig {
    const { documents, revision } = this.quickDocuments();
    return { ...quickSettings(this.engine, documents[0], documents[1], this.environment()).values, revision };
  }

  saveQuick(input: TerminalQuickConfig) {
    const { documents, revision } = this.quickDocuments();
    if (revision !== input.revision) throw new Error('配置文件已被其他程序修改，请关闭后重新打开再编辑');
    const url = URL.parse(input.baseUrl);
    if (
      !url ||
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error('请填写有效的 HTTP 或 HTTPS Base URL，不包含账号、参数或片段');
    if ([input.baseUrl, input.apiKey, input.modelId].some((value) => !value.trim() || /[\0\r\n]/.test(value)))
      throw new Error('请填写 Base URL、API Key 和模型 ID，不能包含换行');
    const contents = quickSettings(this.engine, documents[0], documents[1]).update(input);
    this.write(documents.map((file, index) => ({ ...file, content: contents[index] })));
    return true;
  }

  save(name: string, content: string, revision: string, create: boolean) {
    const current = this.read(name);
    if (current.revision !== revision) throw new Error('配置文件已被其他程序修改，请关闭后重新打开再编辑');
    if (!current.exists && !create) throw new Error('配置文件不存在，请确认创建后保存');
    this.write([{ ...current, content }]);
    return this.read(name);
  }

  private write(documents: TerminalConfigDocument[]) {
    for (const { name, content } of documents) {
      if (Buffer.byteLength(content, 'utf8') > LIMIT || content.includes('\0'))
        throw new Error('配置内容无效或超过 1 MB');
      if (name.endsWith('.json')) jsonSettings(content, name);
    }
    const staged = documents.map((file) => ({ ...file, temporary: file.path + '.' + randomUUID() + '.tmp' }));
    try {
      for (const file of staged) {
        mkdirSync(dirname(file.path), { recursive: true });
        writeFileSync(file.temporary, file.content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      }
      for (const file of staged) {
        if (this.read(file.name).revision !== file.revision) throw new Error('conflict');
      }
      for (const file of staged) renameSync(file.temporary, file.path);
    } catch {
      throw new Error('保存失败：文件可能已变更或不可写，请重新打开后再保存');
    } finally {
      for (const file of staged) rmSync(file.temporary, { force: true });
    }
  }
}
