import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { SFTPStream } from 'ssh2-streams';

export type SshConnection = { file: string; args: string[] };

function client(stream: SFTPStream) {
  const lstat = promisify(stream.lstat.bind(stream));
  const close = promisify(stream.close.bind(stream));
  const read = promisify(stream.readData.bind(stream));
  const write = promisify(stream.writeData.bind(stream));
  const rename = promisify(stream.rename.bind(stream));
  const unlink = promisify(stream.unlink.bind(stream));
  const posixRename = promisify(stream.ext_openssh_rename.bind(stream));
  return {
    lstat,
    stat: promisify(stream.stat.bind(stream)),
    readlink: promisify(stream.readlink.bind(stream)),
    realpath: promisify(stream.realpath.bind(stream)),
    readdir: promisify(stream.readdir.bind(stream)),
    mkdir: promisify(stream.mkdir.bind(stream)),
    rmdir: promisify(stream.rmdir.bind(stream)),
    unlink,
    rename,
    async replace(stage: string, path: string) {
      try {
        return await posixRename(stage, path);
      } catch (error) {
        const reason = error as { code?: number; message?: string };
        if (
          reason.code !== SFTPStream.STATUS_CODE.OP_UNSUPPORTED &&
          reason.message !== 'Server does not support this extended request'
        )
          throw error;
      }
      const previous = stage + '.previous';
      await rename(path, previous);
      try {
        await rename(stage, path);
      } catch (error) {
        try {
          await rename(previous, path);
        } catch {
          throw new Error('替换失败，原文件保留在：' + previous);
        }
        throw error;
      }
      await unlink(previous).catch(() => {
        throw new Error('已保存，请手动清理原文件：' + previous);
      });
    },
    setstat: promisify(stream.setstat.bind(stream)),
    async lookup(path: string) {
      try {
        return await lstat(path);
      } catch (error) {
        if ((error as { code?: number }).code === SFTPStream.STATUS_CODE.NO_SUCH_FILE) return undefined;
        throw error;
      }
    },
    async open(path: string, flags: 'r' | 'wx') {
      const handle = await new Promise<Buffer>((resolve, reject) => {
        stream.open(path, flags, { mode: 0o600 }, (error, result) =>
          error ? reject(error) : resolve(result),
        );
      });
      return {
        close: () => close(handle),
        async read(buffer: Buffer, offset: number, length: number, position: number) {
          const bytesRead = await read(handle, buffer, offset, length, position);
          return { bytesRead };
        },
        async write(buffer: Buffer, offset: number, length: number, position: number) {
          await write(handle, buffer, offset, length, position);
          return { bytesWritten: length };
        },
      };
    },
  };
}

export type Sftp = ReturnType<typeof client>;

export async function withSftp<T>(connection: SshConnection, operation: (sftp: Sftp) => Promise<T>) {
  const stream = new SFTPStream();
  const child = spawn(connection.file, ['-s', ...connection.args, 'sftp'], { windowsHide: true });
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    if (errors.length < 2048) errors += chunk;
  });
  let fail: (error: Error) => void;
  const interrupted = new Promise<never>((_, reject) => {
    fail = reject;
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.stdout.on('error', reject);
    stream.on('error', reject);
    child.on('close', () => reject(new Error('SFTP 连接中断，请确认服务器已启用 SFTP')));
  });
  const timeout = setTimeout(() => fail(new Error('SFTP 文件操作超时，请检查网络连接')), 60000);
  const ready = once(stream, 'ready');
  child.stdout.on('data', () => timeout.refresh());
  child.stdout.pipe(stream).pipe(child.stdin);
  try {
    await Promise.race([ready, interrupted]);
    return await Promise.race([operation(client(stream)), interrupted]);
  } catch (error) {
    if (/subsystem request failed/i.test(errors)) throw new Error('服务器未启用 SFTP，请检查 SSH 服务配置');
    if (errors.trim()) throw new Error(errors.trim());
    const code = (error as { code?: number }).code;
    if (code === SFTPStream.STATUS_CODE.NO_SUCH_FILE) throw new Error('服务器上的文件或目录不存在');
    if (code === SFTPStream.STATUS_CODE.PERMISSION_DENIED) throw new Error('没有权限操作该文件或目录');
    throw error;
  } finally {
    clearTimeout(timeout);
    child.stdout.unpipe(stream);
    stream.unpipe(child.stdin);
    stream.end();
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}
