import { createHash, randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir } from 'node:fs/promises';
import { basename, isAbsolute, join, posix } from 'node:path';
import type { Stats } from 'ssh2-streams';
import type { SshFileRequest, SshListing } from '../shared/ssh-files';
import { sshArchive } from './ssh-archive';
import { withSftp, type Sftp, type SshConnection } from './ssh-sftp';

type Upload = { local: string; name: string; size: number; directory: boolean };
type RemoteFile = Awaited<ReturnType<Sftp['open']>>;
type Request = Omit<SshFileRequest, 'id' | 'action'> & {
  action: SshFileRequest['action'] | 'check';
  overwrite?: string[];
};
const textLimit = 2 * 1024 * 1024;

export async function uploadItems(paths: string[]) {
  const items: Upload[] = [];
  const names = new Set<string>();
  async function add(local: string, name: string) {
    if (!isAbsolute(local) || !name || names.has(name)) throw new Error('请选择名称不重复的文件或文件夹');
    names.add(name);
    const stat = await lstat(local);
    if (!stat.isFile() && !stat.isDirectory()) throw new Error('不上传链接或特殊文件：' + name);
    items.push({ local, name, directory: stat.isDirectory(), size: stat.size });
    if (stat.isDirectory()) {
      for (const part of await readdir(local)) await add(join(local, part), name + '/' + part);
    }
  }
  for (const local of paths) await add(local, basename(local));
  return items;
}

export function localName(part: string) {
  if (
    !part ||
    part === '.' ||
    part === '..' ||
    /[\/\\\0]/.test(part) ||
    (process.platform === 'win32' &&
      (/[<>:"|?*\x00-\x1f]|[ .]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)))
  )
    throw new Error('本机不支持此文件名：' + part);
  return part;
}

function childPath(path: string, name: string) {
  if (!name || name === '.' || name === '..' || /[\/\0]/.test(name)) throw new Error('远程文件名无效');
  return posix.join(path, name);
}

async function parallel(count: number, task: (index: number) => Promise<void>, limit = 24) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, count) }, async () => {
    try {
      while (next < count) await task(next++);
    } catch (error) {
      next = count;
      throw error;
    }
  });
  const failed = (await Promise.allSettled(workers)).find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
}

async function transfer(
  size: number,
  source: Pick<RemoteFile, 'read'> | Buffer,
  target: Pick<RemoteFile, 'write'> | Buffer,
) {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('文件大小无效');
  const chunkSize = 32768;
  await parallel(Math.ceil(size / chunkSize), async (index) => {
    const start = index * chunkSize;
    const length = Math.min(size - start, chunkSize);
    const buffer = Buffer.isBuffer(source)
      ? source.subarray(start, start + length)
      : Buffer.isBuffer(target)
        ? target.subarray(start, start + length)
        : Buffer.allocUnsafe(length);
    if (!Buffer.isBuffer(source)) {
      let offset = 0;
      while (offset < length) {
        const { bytesRead } = await source.read(buffer, offset, length - offset, start + offset);
        if (!bytesRead) throw new Error('传输中断，源文件可能已更改');
        offset += bytesRead;
      }
    }
    if (!Buffer.isBuffer(target)) {
      let offset = 0;
      while (offset < length) {
        const { bytesWritten } = await target.write(buffer, offset, length - offset, start + offset);
        if (!bytesWritten) throw new Error('写入文件失败');
        offset += bytesWritten;
      }
    }
  });
}

async function list(sftp: Sftp, path: string): Promise<SshListing> {
  const files = await sftp.readdir(path);
  const entries = files.map(({ filename: name, attrs }) => {
    childPath(path, name);
    const type = attrs.mode & constants.S_IFMT;
    return {
      name,
      directory: type === constants.S_IFDIR,
      link: type === constants.S_IFLNK,
      size: attrs.size,
      modified: attrs.mtime * 1000,
    };
  });
  const links = entries.filter((entry) => entry.link);
  await parallel(links.length, async (index) => {
    const entry = links[index];
    entry.directory = await sftp.stat(childPath(path, entry.name)).then(
      (info) => info.isDirectory(),
      () => false,
    );
  });
  return { path, entries };
}

async function readText(sftp: Sftp, path: string) {
  const info = await sftp.lstat(path);
  if (!info.isFile()) throw new Error('请选择普通文件，不支持设备或符号链接');
  if (info.size > textLimit) throw new Error('仅可编辑 2 MB 以内的文本，请下载后查看');
  const data = Buffer.alloc(info.size);
  const file = await sftp.open(path, 'r');
  try {
    await transfer(info.size, file, data);
  } finally {
    await file.close();
  }
  if (data.includes(0) || !isUtf8(data)) throw new Error('仅可编辑 UTF-8 文本，请下载后查看');
  return { text: data.toString('utf8'), revision: createHash('sha256').update(data).digest('hex'), info };
}

async function writeFile(
  sftp: Sftp,
  path: string,
  source: Pick<RemoteFile, 'read'> | Buffer,
  size: number,
  original?: Stats,
  mode = 0o600,
) {
  const stage = posix.join(posix.dirname(path), '.yispace-' + randomUUID());
  const file = await sftp.open(stage, 'wx');
  try {
    try {
      await transfer(size, source, file);
    } finally {
      await file.close();
    }
    if (original) {
      const latest = await sftp.lstat(path);
      if (!latest.isFile() || latest.size !== original.size || latest.mtime !== original.mtime)
        throw new Error('远程文件已更改，请重新确认');
      const temp = await sftp.lstat(stage);
      const owner =
        temp.uid !== original.uid || temp.gid !== original.gid
          ? { uid: original.uid, gid: original.gid }
          : {};
      await sftp.setstat(stage, { ...owner, mode: original.mode & 0o777 });
      await sftp.replace(stage, path);
    } else {
      if (mode !== 0o600) await sftp.setstat(stage, { mode: mode & 0o777 });
      await sftp.rename(stage, path);
    }
  } catch (error) {
    await sftp.unlink(stage).catch(() => {});
    throw error;
  }
}

async function upload(sftp: Sftp, request: Request, items: Upload[]) {
  const { path, action, overwrite = [] } = request;
  if (!(await sftp.stat(path)).isDirectory()) throw new Error('上传目标不是目录');
  const targets = items.map((item) => item.name.split('/').reduce(childPath, path));
  const existing = new Map<string, Stats>();
  await parallel(items.length, async (index) => {
    const item = items[index];
    const info = await sftp.lookup(targets[index]);
    if (!info) return;
    if (item.directory ? !info.isDirectory() : !info.isFile())
      throw new Error('同名项目类型不同或为链接：' + item.name);
    existing.set(item.name, info);
  });
  const conflicts = items
    .filter((item) => !item.directory && existing.has(item.name))
    .map((item) => item.name);
  if (action === 'check') return conflicts;
  const approved = new Set(overwrite);
  if (conflicts.some((name) => !approved.has(name))) throw new Error('目标已变化，请重新上传并确认覆盖');
  const files: number[] = [];
  for (const [index, item] of items.entries()) {
    if (!item.directory) files.push(index);
    else if (!existing.has(item.name)) await sftp.mkdir(targets[index]);
  }
  await parallel(
    files.length,
    async (position) => {
      const index = files[position];
      const item = items[index];
      const stat = await lstat(item.local);
      if (!stat.isFile() || stat.size !== item.size) throw new Error('上传前文件已更改：' + item.name);
      const source = await open(item.local, 'r');
      try {
        await writeFile(sftp, targets[index], source, item.size, existing.get(item.name));
      } finally {
        await source.close();
      }
    },
    4,
  );
  return true;
}

async function download(sftp: Sftp, path: string, target: string) {
  const info = await sftp.lstat(path);
  if (info.isDirectory()) {
    await mkdir(target);
    for (const { filename } of await sftp.readdir(path)) {
      await download(sftp, childPath(path, filename), join(target, localName(filename)));
    }
    return;
  }
  if (!info.isFile()) throw new Error('下载不跟随链接或特殊文件：' + path);
  const source = await sftp.open(path, 'r');
  try {
    const output = await open(target, 'wx', 0o600);
    try {
      await transfer(info.size, source, output);
    } finally {
      await output.close();
    }
  } finally {
    await source.close();
  }
}

async function remove(sftp: Sftp, path: string) {
  if (!(await sftp.lstat(path)).isDirectory()) return sftp.unlink(path);
  for (const { filename } of await sftp.readdir(path)) await remove(sftp, childPath(path, filename));
  await sftp.rmdir(path);
}

async function copy(sftp: Sftp, path: string, destination: string) {
  const info = await sftp.lstat(path);
  if (info.isDirectory()) {
    await sftp.mkdir(destination);
    for (const { filename } of await sftp.readdir(path))
      await copy(sftp, childPath(path, filename), childPath(destination, filename));
    return;
  }
  if (!info.isFile()) throw new Error('复制不跟随链接或特殊文件：' + path);
  const source = await sftp.open(path, 'r');
  try {
    await writeFile(sftp, destination, source, info.size, undefined, info.mode);
  } finally {
    await source.close();
  }
}

export async function sshRequest<T = unknown>(
  connection: SshConnection,
  request: Request,
  items?: Upload[],
  stage?: string,
): Promise<T> {
  const { action, destination, text, revision } = request;
  const path = posix.resolve('/', request.path);
  if (path === '/' && !['list', 'check', 'upload'].includes(action)) throw new Error('不能修改或传输根目录');
  if (action === 'compress' || action === 'extract') {
    if (!destination) throw new Error('请指定目标路径');
    return (await sshArchive(connection, action, path, destination)) as T;
  }
  return (await withSftp(connection, async (sftp) => {
    if (action === 'list') return list(sftp, path);
    if (action === 'check' || action === 'upload') return upload(sftp, request, items ?? []);
    if (action === 'read') {
      const result = await readText(sftp, path);
      return { text: result.text, revision: result.revision };
    }
    if (action === 'write' && text !== undefined) {
      const current = await readText(sftp, path);
      if (current.revision !== revision) throw new Error('远程文件已更改，请重新打开');
      const data = Buffer.from(text);
      if (data.length > textLimit) throw new Error('文本不能超过 2 MB');
      await writeFile(sftp, path, data, data.length, current.info);
    } else if (action === 'download' && stage)
      await download(sftp, path, join(stage, localName(posix.basename(path))));
    else if (action === 'delete') await remove(sftp, path);
    else if (action === 'mkdir') await sftp.mkdir(path);
    else if (action === 'create') await (await sftp.open(path, 'wx')).close();
    else if ((action === 'copy' || action === 'rename') && destination) {
      if (await sftp.lookup(destination)) throw new Error('目标已存在，请换一个名称');
      if (action === 'rename') await sftp.rename(path, destination);
      else {
        const parent = await sftp.realpath(posix.dirname(destination));
        const base = await sftp.realpath(path);
        if (parent === base || parent.startsWith(base + '/')) throw new Error('不能复制到自身目录');
        await copy(sftp, path, destination);
      }
    } else throw new Error('无效的文件操作');
    return true;
  })) as T;
}
