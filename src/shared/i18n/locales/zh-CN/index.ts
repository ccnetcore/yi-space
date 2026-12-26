import { getLocaleMeta } from '../../registry';
import { zhCNApp } from './app';
import { zhCNCommon } from './common';
import { zhCNLogin } from './login';
import { zhCNSettings } from './settings';

export const zhCNMessages = {
  ...zhCNCommon,
  ...zhCNLogin,
  ...zhCNApp,
  ...zhCNSettings,
} as const;

export const zhCNPack = {
  meta: getLocaleMeta('zh-CN'),
  messages: zhCNMessages,
} as const;