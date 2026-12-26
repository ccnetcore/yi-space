import { getLocaleMeta } from '../../registry';
import type { LocalePack, MessageCatalog } from '../../types';
import { zhTWApp } from './app';
import { zhTWCommon } from './common';
import { convertToTraditionalChinese } from './converter';
import { zhTWLogin } from './login';
import { zhTWSettings } from './settings';

export const zhTWMessages: MessageCatalog = {
  ...zhTWCommon,
  ...zhTWLogin,
  ...zhTWApp,
  ...zhTWSettings,
};

export const zhTWPack: LocalePack = {
  meta: getLocaleMeta('zh-TW'),
  messages: zhTWMessages,
  phrases: {
    exact: {},
    patterns: [],
    transform: convertToTraditionalChinese,
  },
};