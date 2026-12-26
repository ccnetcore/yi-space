import type { PhraseCatalog } from '../../../types';
import { chatPhrases } from './chat';
import { extraPhrases } from './extra';
import { integrationsPhrases } from './integrations';
import { patternPhrases } from './patterns';
import { settingsPhrases } from './settings';
import { tasksPhrases } from './tasks';
import { workbenchPhrases } from './workbench';

export const enUSPhrases: PhraseCatalog = {
  exact: {
    ...chatPhrases,
    ...workbenchPhrases,
    ...tasksPhrases,
    ...integrationsPhrases,
    ...settingsPhrases,
    ...extraPhrases,
  },
  patterns: patternPhrases,
};