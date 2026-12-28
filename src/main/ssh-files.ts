import { app, dialog, type BrowserWindow, type NativeImage } from 'electron';
import { mkdtemp, rename, rm, lstat } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { dirname, isAbsolute, join, posix } from 'node:path';
import { z } from 'zod';
import { findServer, sshFileConnection } from './ssh';
import { localName, sshRequest, uploadItems } from './ssh-file-transfer';
import type { Store } from './store';

const remotePath = z
  .string()
  .max(4096)
  .regex(/^\/[^\0]*$/, '请输入以 / 开头的服务器绝对路径')
  .refine((path) => !path.split('/').some((part) => part === '.' || part === '..'), '请输入完整路径');
const request = z
  .object({
    id: z.string().uuid(),
    path: remotePath,
    action: z.enum([
      'list',
      'read',
      'write',
      'create',
      'mkdir',
      'rename',
      'copy',
      'delete',
      'compress',
      'extract',
      'upload',
      'download',
      'drag',
      'stat',
      'usage',
      'chmod',
    ]),
    destination: remotePath.optional(),
    text: z.string().max(2097152).optional(),
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    listingId: z.string().uuid().optional(),
    paths: z.array(z.string().refine(isAbsolute)).min(1).optional(),
    directory: z.boolean().optional(),
    mode: z.number().int().min(0).max(0o7777).optional(),
  })
  .strict();
const staged = new Map<string, { folder: string; file: string }>();
const dragFolders = new Set<string>();

export function disposeSshDrags() {
  for (const folder of dragFolders) {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {}
  }
  dragFolders.clear();
  staged.clear();
}

export async function sshFiles(store: Store, window: BrowserWindow, icon: NativeImage, raw: unknown) {
  const { id, action, path, destination, paths, directory, revision, listingId, text, mode } = request.parse(raw);
  const record = store.state.terminals.find((item) => item.id === id && !item.archivedAt);
  if (record?.target?.kind !== 'ssh') throw new Error('请选择 SSH 会话');
  const server = findServer(store, record.target.serverId);
  const connection = sshFileConnection(server);
  if (action === 'upload') {
    const local =
      paths ??
      (
        await dialog.showOpenDialog(window, {
          title: directory ? '上传文件夹' : '上传文件',
          properties: [directory ? 'openDirectory' : 'openFile', 'multiSelections'],
        })
      ).filePaths;
    if (!local.length) return {};
    const items = await uploadItems(local);
    const conflicts = await sshRequest<string[]>(connection, { action: 'check', path }, items);
    let overwrite = false;
    if (conflicts.length) {
      const { response } = await dialog.showMessageBox(window, {
        type: 'question',
        title: '上传文件',
        message: `服务器上已有 ${conflicts.length} 个同名文件`,
        detail: `${server.name} · ${path}\n${conflicts.slice(0, 5).join('\n')}${conflicts.length > 5 ? '\n…' : ''}\n保留原文件将跳过同名文件，其他项目继续上传。`,
        buttons: ['保留原文件', '覆盖', '取消'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      });
      if (response === 2) return {};
      overwrite = response === 1;
    }
    const skipped = new Set(overwrite ? [] : conflicts);
    const selected = items.filter((item) => !skipped.has(item.name));
    if (selected.length)
      await sshRequest(connection, { action, path, overwrite: overwrite ? conflicts : [] }, selected);
    return { notice: `上传完成${skipped.size ? `，已保留 ${skipped.size} 个同名文件` : ''}` };
  }
  if (action === 'drag' || action === 'download') {
    const name = localName(posix.basename(path));
    const key = JSON.stringify([id, server.id, server.host, server.port, server.username, path, listingId]);
    const cached = staged.get(key);
    if (action === 'drag' && cached) {
      staged.delete(key);
      window.webContents.startDrag({ file: cached.file, icon: icon.resize({ width: 32, height: 32 }) });
      return {};
    }
    let target: string | undefined;
    if (action === 'download') {
      if (directory) {
        const folder = (
          await dialog.showOpenDialog(window, {
            title: '下载到文件夹',
            properties: ['openDirectory', 'createDirectory'],
          })
        ).filePaths[0];
        if (!folder) return {};
        target = join(folder, name);
        if (await lstat(target).catch(() => undefined)) throw new Error('本地已有同名文件夹，请选择其他目录');
      } else {
        target = (await dialog.showSaveDialog(window, { title: '下载到本机', defaultPath: name })).filePath;
        if (!target) return {};
      }
    }
    const stage = await mkdtemp(join(target ? dirname(target) : app.getPath('temp'), '.yispace-ssh-'));
    const file = join(stage, name);
    try {
      await sshRequest(connection, { action: 'download', path }, undefined, stage);
      if (target) {
        await rename(file, target);
        return { notice: '已下载到 ' + target };
      }
      dragFolders.add(stage);
      staged.set(key, { folder: stage, file });
      setTimeout(() => {
        if (staged.get(key)?.folder === stage) staged.delete(key);
        void rm(stage, { recursive: true, force: true, maxRetries: 3 })
          .then(() => dragFolders.delete(stage))
          .catch(() => {});
      }, 300000).unref();
      window.webContents.startDrag({ file, icon: icon.resize({ width: 32, height: 32 }) });
      return { notice: '文件已就绪，如已松开鼠标，请再次拖出' };
    } finally {
      if (!dragFolders.has(stage)) await rm(stage, { recursive: true, force: true });
    }
  }
  return sshRequest(connection, { action, path, destination, text, revision, mode });
}
