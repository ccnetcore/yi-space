import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';
import { toolDirectories } from './npm-command';
import { workEngines } from '../shared/work-engines';
import type { ToolEnvironment } from '../shared/workbench';

export const psQuote = (s: string) => "'" + s.replaceAll("'", "''") + "'";
export const powershellPath = () =>
  join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
export function runFile(
  file: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; allowFailure?: boolean } = {},
) {
  return new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        encoding: 'utf8',
        timeout: options.timeout ?? 30000,
        maxBuffer: 8 * 1024 * 1024,
        cwd: options.cwd,
        env: options.env ?? process.env,
      },
      (error, stdout, stderr) => {
        if (error && (!options.allowFailure || error.killed || typeof error.code !== 'number')) {
          reject(
            new Error(
              error.killed
                ? '操作超时，请检查环境和网络后重试'
                : (stderr || stdout || error.message).slice(-8000),
            ),
          );
        } else resolve({ stdout, stderr, code: error ? Number(error.code) || 1 : 0 });
      },
    );
  });
}
export function runPowerShell(script: string) {
  return runFile(powershellPath(), [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from('[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); ' + script, 'utf16le').toString(
      'base64',
    ),
  ]);
}
export function directory(path: string) {
  if (!path || !isAbsolute(path) || !existsSync(path) || !statSync(path).isDirectory())
    throw new Error('请选择存在的绝对文件夹路径');
  return realpathSync(path);
}
export class LocalTools {
  constructor(private readonly bundledCodex?: string) {}
  private detected?: ToolEnvironment;
  private detecting?: Promise<ToolEnvironment>;
  private environment = { ...process.env };
  async inspect(refresh = false): Promise<ToolEnvironment> {
    if (this.detecting) return this.detecting;
    if (this.detected && !refresh) return this.detected;
    this.detecting = this.detect().finally(() => { this.detecting = undefined; });
    return this.detecting;
  }
  private async detect(): Promise<ToolEnvironment> {
    if (process.platform === 'linux') {
      const directories = toolDirectories();
      const find = (name: string) => {
        for (const dir of directories) {
          const path = join(dir, name);
          try {
            accessSync(path, constants.X_OK);
            if (statSync(path).isFile()) return path;
          } catch {}
        }
        return '';
      };
      const engines = Object.fromEntries(Object.values(workEngines).flatMap(tool =>
        [[tool.cliPath, find(tool.command)], [tool.adapterPath, find(tool.adapter)]]));
      const packaged = resolve(__dirname, '../../codex-acp/index.mjs');
      const adapter = this.bundledCodex && existsSync(packaged) ? packaged : engines.adapter ||
        (this.bundledCodex ? require.resolve('@agentclientprotocol/codex-acp') : '');
      this.environment = { ...process.env };
      this.detected = {
        ...engines, windows: false, powershell: '', posixShell: find('bash') || find('sh'),
        codex: this.bundledCodex || engines.codex, adapter,
        node: find('node') || process.execPath, npm: find('npm'), git: find('git'),
      };
      return this.detected;
    }
    if (process.platform !== 'win32') return { windows: false, powershell: '', codex: '', npm: '', git: '' };
    const script = `
      $paths = @($env:Path, [Environment]::GetEnvironmentVariable('Path','User'), [Environment]::GetEnvironmentVariable('Path','Machine'), (Join-Path $env:APPDATA 'npm'), $env:npm_config_prefix, (Join-Path $env:LOCALAPPDATA 'agy\\bin'));
      $env:Path = ($paths | Where-Object { $_ }) -join ';';
      $result = @{path=$env:Path};
      foreach ($tool in @(${[...new Set(Object.values(workEngines).flatMap(tool => [tool.command, tool.adapter]))].map(psQuote).join(',')},'node','npm','git')) {
        $cmd = Get-Command ($tool + '.exe'), ($tool + '.cmd'), ($tool + '.ps1') -ErrorAction SilentlyContinue | Select-Object -First 1;
        $result[$tool] = if ($cmd) { $cmd.Source } else { '' };
      }
      $result | ConvertTo-Json -Compress
    `;
    const found = JSON.parse((await runPowerShell(script)).stdout.replace(/^\uFEFF/, '').trim());
    this.environment = { ...process.env };
    for (const key of Object.keys(this.environment))
      if (key.toLowerCase() === 'path') delete this.environment[key];
    this.environment.Path = found.path;
    const engines = Object.fromEntries(Object.values(workEngines).flatMap(tool =>
      [[tool.cliPath, found[tool.command]], [tool.adapterPath, found[tool.adapter]]]));
    this.detected = {
      ...engines,
      windows: true,
      powershell: powershellPath(),
      codex: found.codex,
      npm: found.npm,
      node: found.node,
      git: found.git,
    };
    return this.detected;
  }
  env() {
    return { ...this.environment };
  }
}
