import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path/win32';
import { promisify } from 'node:util';
import { build } from '../../package.json';

const run = promisify(execFile);
const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

async function registeredHere(hive: 'HKCU' | 'HKLM', directory: string) {
  try {
    // reg.exe compares the path natively, including non-ASCII installation paths.
    const { stdout } = await run(join(system32, 'reg.exe'), [
      'query', `${hive}\\Software\\${build.nsis.guid}`, '/f', directory, '/d', '/e', '/reg:64',
    ], { windowsHide: true, timeout: 5000 });
    return /^\s*InstallLocation\s+REG_SZ\s+/im.test(stdout);
  } catch (error) {
    if ((error as { code?: string | number }).code === 1) return false;
    throw error;
  }
}

export async function needsAdministratorInstall(executable: string) {
  const directory = dirname(executable);
  // A machine install is valid even if a previous per-user registration still exists.
  if (await registeredHere('HKLM', directory) || !(await registeredHere('HKCU', directory))) return false;

  // Check the effective token only for a confirmed per-user installation.
  const { stdout } = await run(join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
    '-NoProfile', '-NonInteractive', '-Command',
    '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
  ], { windowsHide: true, timeout: 10000 });
  return stdout.trim().toLowerCase() !== 'true';
}
