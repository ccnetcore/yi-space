import { beforeEach, describe, expect, it, vi } from 'vitest';
import { build } from '../package.json';
import { needsAdministratorInstall } from '../src/main/windows-install';

const run = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}));

const directory = 'D:\\软件 安装\\YiSpace';
const executable = directory + '\\YiSpace.exe';
const registered = { stdout: '    InstallLocation    REG_SZ    ' + directory };
const absent = Object.assign(new Error('No matching registration'), { code: 1 });

describe('Windows installation permissions', () => {
  beforeEach(() => {
    run.mockReset();
  });

  it('opens a machine-wide installation without requiring elevation at startup', async () => {
    run.mockResolvedValueOnce(registered);
    await expect(needsAdministratorInstall(executable)).resolves.toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][1]).toEqual([
      'query', 'HKLM\\Software\\' + build.nsis.guid, '/f', directory, '/d', '/e', '/reg:64',
    ]);
  });

  it.each([['False', true], ['True', false]])(
    'checks the effective administrator token for a per-user installation (%s)',
    async (role, needsInstall) => {
      run.mockRejectedValueOnce(absent)
        .mockResolvedValueOnce(registered)
        .mockResolvedValueOnce({ stdout: role + '\r\n' });
      await expect(needsAdministratorInstall(executable)).resolves.toBe(needsInstall);
      expect(run.mock.calls[1][1]).toContain('HKCU\\Software\\' + build.nsis.guid);
      expect(run.mock.calls[2][0]).toMatch(/powershell\.exe$/i);
    },
  );

  it('does not treat an unpacked executable as a registered per-user install', async () => {
    run.mockRejectedValue(absent);
    await expect(needsAdministratorInstall(executable)).resolves.toBe(false);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
