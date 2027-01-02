import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { lstatSync, readFileSync } from 'node:fs';
import { CLIENT_VERSION } from '../shared/client-identity';
import type { UpdateState } from '../shared/types';

function desktopOnly(): never {
  throw new Error('此操作需要 YiSpace 桌面界面，无法在无头主机上执行');
}

export const app = {
  getVersion: () => CLIENT_VERSION,
  isPackaged: false,
  getAppMetrics: () => [] as { pid: number; type: string; name?: string; cpu?: { percentCPUUsage?: number }; memory?: { workingSetSize?: number; privateBytes?: number } }[],
};
export const dialog = {
  showOpenDialog: desktopOnly,
  showSaveDialog: desktopOnly,
  showMessageBox: desktopOnly,
};
export const clipboard = { read: desktopOnly, readText: desktopOnly, writeText: desktopOnly };
export const shell = {
  openPath: desktopOnly,
  openExternal: desktopOnly,
  trashItem: desktopOnly,
  showItemInFolder: desktopOnly,
};
export const nativeImage = { createFromPath: desktopOnly, createFromBuffer: desktopOnly };
export const utilityProcess = { fork: desktopOnly };

export class Updater extends EventEmitter {
  readonly state: UpdateState = { status: 'idle' };
  check = desktopOnly;
  download = desktopOnly;
  install = desktopOnly;
  changeSource = desktopOnly;
  dismissReminder = desktopOnly;
  startPolling() {}
  stopPolling() {}
}

let credentialKey: Buffer | undefined;

export function loadCredentialKey(path?: string) {
  if (!path) return;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size !== 32 || (process.platform !== 'win32' && stat.mode & 0o077))
    throw new Error('credentialKeyFile must be a private regular file containing exactly 32 raw bytes');
  credentialKey = readFileSync(path);
}

function key() {
  if (!credentialKey) throw new Error('无头主机未配置 credentialKeyFile，凭据存储已禁用');
  return credentialKey;
}

const prefix = Buffer.from('YSH1');
export const safeStorage = {
  isEncryptionAvailable: () => !!credentialKey,
  encryptString(value: string) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(), nonce);
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([prefix, nonce, cipher.getAuthTag(), data]);
  },
  decryptString(value: Buffer) {
    if (value.length < 32 || !value.subarray(0, 4).equals(prefix))
      throw new Error('无头主机无法读取桌面版或格式不正确的凭据');
    const decipher = createDecipheriv('aes-256-gcm', key(), value.subarray(4, 16));
    decipher.setAuthTag(value.subarray(16, 32));
    return Buffer.concat([decipher.update(value.subarray(32)), decipher.final()]).toString('utf8');
  },
};
