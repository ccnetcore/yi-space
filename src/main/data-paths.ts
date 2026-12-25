import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Keep existing absolute workspace/attachment paths and Electron credential storage intact.
export function resolveDataRoot(userHome: string, env: NodeJS.ProcessEnv = process.env) {
  const override = env.YISPACE_DATA_DIR || env.YIBOT_DATA_DIR;
  if (override) return resolve(override);
  const hidden = join(userHome, '.yispace');
  const current = join(userHome, 'yispace');
  const legacy = join(userHome, 'yibot');
  const roots = [hidden, current, legacy];
  return roots.find(root => existsSync(databasePath(root))) ??
    roots.find(root => existsSync(join(root, 'config'))) ?? hidden;
}

export function databasePath(root: string) {
  const current = join(root, 'config', 'yispace.sqlite');
  const legacy = join(root, 'config', 'yibot.sqlite');
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}
