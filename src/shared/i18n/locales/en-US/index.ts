import { getLocaleMeta } from '../../registry';
import type { LocalePack, MessageCatalog } from '../../types';
import { enUSApp } from './app';
import { enUSCommon } from './common';
import { enUSLogin } from './login';
import { enUSPhrases } from './phrases';
import { enUSSettings } from './settings';

export const enUSMessages: MessageCatalog = {
  ...enUSCommon,
  ...enUSLogin,
  ...enUSApp,
  ...enUSSettings,
};

export const enUSPack: LocalePack = {
  meta: getLocaleMeta('en-US'),
  messages: enUSMessages,
  phrases: enUSPhrases,
};