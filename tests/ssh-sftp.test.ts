import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { SFTPStream } from 'ssh2-streams';
import { afterEach, expect, test, vi } from 'vitest';
import { sshRequest } from '../src/main/ssh-file-transfer';
import { withSftp } from '../src/main/ssh-sftp';
import { publicKeyOptions } from '../src/shared/ssh';

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: vi.fn(),
}));

const connection = {
  file: 'ssh',
  args: ['-T', ...publicKeyOptions, '-o', 'StrictHostKeyChecking=yes', 'fixture'],
};
const attributes = { mode: 0o100600, uid: 10, gid: 10, atime: 100, mtime: 100, size: 0 };

function subsystem() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    kill: vi.fn(),
  });
  const server = new SFTPStream({ server: true });
  child.stdin.pipe(server).pipe(child.stdout);
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);
  server.on('CLOSE', (id) => server.status(id, SFTPStream.STATUS_CODE.OK));
  return { server, child };
}

afterEach(() => vi.resetAllMocks());

test('uses the OpenSSH SFTP subsystem for reads, including short packets and UTF-8 names', async () => {
  const { server, child } = subsystem();
  const path = "/tmp/文件 ' $1.txt";
  const text = '中文 test'.repeat(6300);
  const data = Buffer.from(text);
  const paths: string[] = [];
  server.on('LSTAT', (id, name) => {
    paths.push(name);
    server.attrs(id, { ...attributes, size: data.length });
  });
  server.on('OPEN', (id, name) => {
    paths.push(name);
    server.handle(id, Buffer.from('handle'));
  });
  server.on('READ', (id, _handle, offset, length) =>
    server.data(id, data.subarray(offset, offset + Math.min(length, 8000))),
  );
  await expect(sshRequest(connection, { action: 'read', path })).resolves.toEqual({
    text,
    revision: createHash('sha256').update(data).digest('hex'),
  });
  expect(paths).toEqual([path, path]);
  expect(spawn).toHaveBeenCalledWith('ssh', ['-s', ...connection.args, 'sftp'], { windowsHide: true });
  expect(child.kill).toHaveBeenCalled();
});

test('rejects an unconfirmed file that appeared after upload preflight, before opening a file', async () => {
  const { server } = subsystem();
  const opened = vi.fn();
  server.on('OPEN', opened);
  server.on('STAT', (id) => server.attrs(id, { ...attributes, mode: 0o40700 }));
  server.on('LSTAT', (id) => server.attrs(id, attributes));
  await expect(
    sshRequest(connection, { action: 'upload', path: '/tmp' }, [
      { name: 'new.txt', local: 'unused', directory: false, size: 0 },
    ]),
  ).rejects.toThrow('确认覆盖');
  expect(opened).not.toHaveBeenCalled();
});

test('refuses to treat a symlink as an upload directory or delete the remote root', async () => {
  await expect(sshRequest(connection, { action: 'delete', path: '/' })).rejects.toThrow('根目录');
  expect(spawn).not.toHaveBeenCalled();
  const { server } = subsystem();
  server.on('STAT', (id) => server.attrs(id, { ...attributes, mode: 0o40700 }));
  server.on('LSTAT', (id) => server.attrs(id, { ...attributes, mode: 0o120777 }));
  await expect(
    sshRequest(connection, { action: 'check', path: '/' }, [
      { name: 'folder', local: 'unused', directory: true, size: 0 },
    ]),
  ).rejects.toThrow('链接');
});

test('reports a missing SFTP subsystem instead of running a fallback server script', async () => {
  const { child } = subsystem();
  const request = sshRequest(connection, { action: 'list', path: '/' });
  child.stderr.write('subsystem request failed on channel 0');
  child.emit('close', 255);
  await expect(request).rejects.toThrow('未启用 SFTP');
  expect(spawn).toHaveBeenCalledTimes(1);
});

test('restores the original file when basic SFTP cannot publish an overwrite', async () => {
  const { server } = subsystem();
  const moves: string[][] = [];
  server.on('RENAME', (id, from, to) => {
    moves.push([from, to]);
    server.status(id, from === '/stage' ? SFTPStream.STATUS_CODE.FAILURE : SFTPStream.STATUS_CODE.OK);
  });
  await expect(withSftp(connection, (client) => client.replace('/stage', '/original'))).rejects.toThrow();
  expect(moves).toEqual([
    ['/original', '/stage.previous'],
    ['/stage', '/original'],
    ['/stage.previous', '/original'],
  ]);
});
