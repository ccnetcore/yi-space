import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { SFTPStream } from 'ssh2-streams';
import { afterEach, expect, test, vi } from 'vitest';
import { runFile } from '../src/main/local-tools';
import { formatOctal, formatPermissions, sshRequest } from '../src/main/ssh-file-transfer';
import { withSftp } from '../src/main/ssh-sftp';
import { publicKeyOptions } from '../src/shared/ssh';

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: vi.fn(),
}));
vi.mock('../src/main/local-tools', () => ({ runFile: vi.fn() }));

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

test('formats POSIX permission strings and octal values including special bits', () => {
  expect(formatPermissions(0o100644)).toBe('-rw-r--r--');
  expect(formatPermissions(0o040755)).toBe('drwxr-xr-x');
  expect(formatPermissions(0o120777)).toBe('lrwxrwxrwx');
  expect(formatPermissions(0o104755)).toBe('-rwsr-xr-x');
  expect(formatPermissions(0o041777)).toBe('drwxrwxrwt');
  expect(formatOctal(0o100644)).toBe('0644');
  expect(formatOctal(0o104755)).toBe('4755');
});

test('returns file properties via SFTP lstat/readlink, supports dir usage and chmod with root/symlink guards', async () => {
  vi.mocked(runFile).mockResolvedValueOnce({
    code: 0,
    stdout: 'deploy\tstaff\t1700000500\t98765\t2\n',
    stderr: '',
  });
  const { server } = subsystem();
  server.on('LSTAT', (id) =>
    server.attrs(id, { mode: 0o120777, uid: 1000, gid: 20, atime: 200, mtime: 300, size: 12 }),
  );
  server.on('READLINK', (id) => server.name(id, [{ filename: '/opt/app/current', longname: '', attrs: attributes }]));
  server.on('STAT', (id) => server.attrs(id, { ...attributes, mode: 0o040755 }));

  const stat = await sshRequest<{
    name: string;
    type: string;
    directory: boolean;
    link: boolean;
    linkTarget?: string;
    permissions: string;
    octal: string;
    owner?: string;
    group?: string;
    ctime?: number;
    inode?: number;
    links?: number;
  }>(connection, { action: 'stat', path: '/tmp/app-link' });

  expect(stat).toMatchObject({
    name: 'app-link',
    type: 'symlink',
    directory: true,
    link: true,
    linkTarget: '/opt/app/current',
    permissions: 'lrwxrwxrwx',
    octal: '0777',
    owner: 'deploy',
    group: 'staff',
    ctime: 1700000500000,
    inode: 98765,
    links: 2,
  });

  // Dir usage fast shell path
  vi.mocked(runFile).mockResolvedValueOnce({ code: 0, stdout: '65536\t12\t4\n', stderr: '' });
  await expect(sshRequest(connection, { action: 'usage', path: '/tmp' })).resolves.toEqual({
    bytes: 65536,
    files: 12,
    directories: 4,
  });

  // Reject chmod on root
  await expect(sshRequest(connection, { action: 'chmod', path: '/', mode: 0o755 })).rejects.toThrow('根目录');

  // Chmod on regular file updates mode via SETSTAT (gracefully tolerates failed shell stat probe)
  vi.mocked(runFile).mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'no shell' });
  const { server: chmodServer } = subsystem();
  let currentMode = 0o100644;
  const appliedModes: number[] = [];
  chmodServer.on('LSTAT', (id) =>
    chmodServer.attrs(id, { ...attributes, mode: currentMode, size: 42 }),
  );
  chmodServer.on('SETSTAT', (id, _path, attrs) => {
    const mode = Number(attrs.mode);
    appliedModes.push(mode);
    currentMode = 0o100000 | (mode & 0o7777);
    chmodServer.status(id, SFTPStream.STATUS_CODE.OK);
  });

  const updated = await sshRequest<{ mode: number; permissions: string; octal: string }>(connection, {
    action: 'chmod',
    path: '/tmp/script.sh',
    mode: 0o755,
  });
  expect(appliedModes).toEqual([0o755]);
  expect(updated).toMatchObject({ mode: 0o755, permissions: '-rwxr-xr-x', octal: '0755' });
});
