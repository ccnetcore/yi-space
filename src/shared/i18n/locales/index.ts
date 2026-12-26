import type { LocaleCode, LocalePack } from '../types';
import { enUSPack } from './en-US';
import { jaJPPack } from './ja-JP';
import { zhCNPack } from './zh-CN';
import { zhTWPack } from './zh-TW';

const registry = new Map<LocaleCode, LocalePack>([
  ['zh-CN', zhCNPack],
  ['zh-TW', zhTWPack],
  ['en-US', enUSPack],
  ['ja-JP', jaJPPack],
]);

export function getLocalePack(locale: LocaleCode): LocalePack {
  return registry.get(locale) ?? zhCNPack;
}

/**
 * Register or override a locale pack at runtime.
 * Makes extending YiSpace with additional languages straightforward.
 */
export function registerLocalePack(pack: LocalePack): void {
  registry.set(pack.meta.code, pack);
}

export function listLocalePacks(): readonly LocalePack[] {
  return [...registry.values()];
}