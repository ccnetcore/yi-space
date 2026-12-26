import { getLocaleMeta } from '../../registry';
import type { LocalePack, MessageCatalog } from '../../types';
import { jaJPApp } from './app';
import { jaJPCommon } from './common';
import { jaJPLogin } from './login';
import { jaJPCorePhrases } from './phrases/core';
import { jaJPPatterns } from './phrases/patterns';
import { jaJPSettingsPhrases } from './phrases/settings';
import { jaJPSettings } from './settings';

export const jaJPMessages: MessageCatalog = {
  ...jaJPCommon,
  ...jaJPLogin,
  ...jaJPApp,
  ...jaJPSettings,
};

export const jaJPPack: LocalePack = {
  meta: getLocaleMeta('ja-JP'),
  messages: jaJPMessages,
  phrases: {
    exact: {
      ...jaJPCorePhrases,
      ...jaJPSettingsPhrases,
    },
    patterns: jaJPPatterns,
  },
};