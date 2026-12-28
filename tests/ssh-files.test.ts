import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow, NativeImage } from 'electron';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Store } from '../src/main/store';
import { sshFiles } from '../src/main/ssh-files';
import { localName, sshRequest } from '../src/main/ssh-file-transfer';
import { sshArchive } from '../src/main/ssh-archive';
import { runFile } from '../src/main/local-tools';

const confirmUpload = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: {}, dialog: { showMessageBox: confirmUpload } }));
vi.mock('../src/main/local-tools', () => ({ runFile: vi.fn() }));
vi.mock('../src/main/ssh', async (original) => ({
  ...(await original<typeof import('../src/main/ssh')>()),
  findServer: () => ({ name: '测试主机' }),
  sshFileConnection: () => ({ file: 'ssh', args: [] }),
}));
vi.mock('../src/main/ssh-file-transfer', async (original) => ({
  ...(await original<typeof import('../src/main/ssh-file-transfer')>()),
  sshRequest: vi.fn(),
}));

const id = randomUUID();
const store = {
  state: { terminals: [{ id, target: { kind: 'ssh', serverId: randomUUID() } }] },
} as unknown as Store;
const call = (request: object) => sshFiles(store, {} as BrowserWindow, {} as NativeImage, { id, ...request });
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'yispace-ssh-test-'));
});
afterEach(() => {
  vi.resetAllMocks();
  rmSync(root, { recursive: true, force: true });
});

test.each([0, 1, 2])(
  'folder upload checks nested conflicts before the user decision %i',
  async (response) => {
    const folder = join(root, '中文 folder');
    mkdirSync(join(folder, 'empty'), { recursive: true });
    for (const name of ['old.txt', 'new.txt']) writeFileSync(join(folder, name), 'text');
    const conflicts = ['中文 folder/old.txt'];
    vi.mocked(sshRequest).mockResolvedValueOnce(conflicts).mockResolvedValueOnce(true);
    confirmUpload.mockImplementation(async () => {
      expect(sshRequest).toHaveBeenCalledTimes(1);
      expect(vi.mocked(sshRequest).mock.calls[0][1]).toEqual({ action: 'check', path: '/tmp' });
      return { response };
    });
    await call({ action: 'upload', path: '/tmp', paths: [folder] });
    expect(confirmUpload).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        buttons: ['保留原文件', '覆盖', '取消'],
        defaultId: 0,
        cancelId: 2,
      }),
    );
    if (response === 2) {
      expect(sshRequest).toHaveBeenCalledTimes(1);
      return;
    }
    const [, request, items] = vi.mocked(sshRequest).mock.calls[1];
    expect(request).toEqual({ action: 'upload', path: '/tmp', overwrite: response === 1 ? conflicts : [] });
    const names = items?.map((item) => item.name);
    expect(names).toEqual(
      expect.arrayContaining(['中文 folder', '中文 folder/empty', '中文 folder/new.txt']),
    );
    expect(names?.includes(conflicts[0])).toBe(response === 1);
  },
);

test('rejects an unrelated session, invalid chmod mode and unsafe local download components', async () => {
  await expect(call({ id: randomUUID(), action: 'list', path: '/' })).rejects.toThrow('SSH 会话');
  await expect(call({ action: 'delete', path: '/tmp/..' })).rejects.toThrow();
  await expect(call({ action: 'chmod', path: '/tmp/a', mode: 0o10000 })).rejects.toThrow();
  await expect(call({ action: 'chmod', path: '/tmp/a', mode: -1 })).rejects.toThrow();
  expect(sshRequest).not.toHaveBeenCalled();
  for (const name of ['..', '.', '', 'dir/file', 'dir\\file']) expect(() => localName(name)).toThrow();
});

const connection = { file: 'ssh', args: ['-T', 'fixture'] };
test.each([
  ['compress', '.zip', 'apt 0 zip', 'apt install zip'],
  ['extract', '.zip', 'dnf 1001 unzip', 'sudo dnf install unzip'],
  ['extract', '.tgz', 'apk 0 tar gzip', 'apk add tar gzip'],
  ['compress', '.tar', 'pacman 0 tar', 'pacman -S tar'],
  ['compress', '.tar.gz', 'unknown 0 gzip', ''],
] as const)(
  'missing archive tools only suggest a manual command: %s %s %s',
  async (action, suffix, missing, expected) => {
    const path = "/tmp/a 'file $1";
    const archive = path + suffix;
    vi.mocked(runFile).mockResolvedValue({
      code: 42,
      stdout: 'YISPACE_MISSING ' + missing + '\n',
      stderr: '',
    });
    const result = await sshArchive(
      connection,
      action,
      action === 'compress' ? path : archive,
      action === 'compress' ? archive : path,
    );
    expect(result).toEqual({ install: expected, notice: expect.stringContaining('服务器终端') });
    expect(runFile).toHaveBeenCalledTimes(1);
    const command = vi.mocked(runFile).mock.calls[0][1].at(-1)!;
    expect(command).toContain('command -v');
    expect(command).toContain("'/tmp/a '\\''file $1'");
    expect(command).not.toContain(' install ');
  },
);

test('invalid formats never run a command and normal archive failures are not installation suggestions', async () => {
  await expect(sshArchive(connection, 'compress', '/tmp/a', '/tmp/a.rar')).rejects.toThrow('支持');
  expect(runFile).not.toHaveBeenCalled();
  vi.mocked(runFile).mockResolvedValue({ code: 1, stdout: '', stderr: '目标已存在' });
  await expect(sshArchive(connection, 'extract', '/tmp/a.tar', '/tmp/a')).rejects.toThrow('目标已存在');
});
