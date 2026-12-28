import type { Provider } from './types';
import { BUILTIN_DEFAULT_MODEL } from './provider';

export interface ModelOption {
  id: string;
  name: string;
  provider?: string;
  logo?: string;
  multiplier?: number;
  alsoListedIn?: string[];
}

export interface YxCatalog {
  models: ModelOption[];
  messagesModels?: ModelOption[];
  generateContentModels?: ModelOption[];
  antigravityAcpModels?: ModelOption[];
  unsupported: string[];
}

export function usesYxCatalog(base: string) {
  try {
    return new URL(base).origin === 'https://yxai.chat';
  } catch {
    return false;
  }
}

export function unsupportedModel(provider: Pick<Provider, 'baseUrl' | 'yxCatalog'>, id: string) {
  return usesYxCatalog(provider.baseUrl) && !!provider.yxCatalog?.unsupported.includes(id);
}

export function modelChoices(provider: Provider, extra: string[] = []): ModelOption[] {
  const official = usesYxCatalog(provider.baseUrl);
  const catalog = official ? provider.yxCatalog : undefined;
  const choices = new Map(catalog?.models.map((item) => [item.id, item]));
  const excluded = new Set(catalog?.unsupported);
  const ids = official
    ? [
        ...(catalog ? [] : [BUILTIN_DEFAULT_MODEL]),
        ...(provider.customModels ?? provider.models),
        ...extra,
      ]
    : [...provider.models, ...(provider.customModels ?? []), provider.defaultModel, ...extra];
  for (const id of ids) {
    if (id && !choices.has(id) && !excluded.has(id))
      choices.set(id, { id, name: id, provider: official ? '自定义模型' : provider.name });
  }
  return [...choices.values()];
}

export function savedCustomModelIds(provider: Provider) {
  if (provider.customModels) return provider.customModels;
  const official = usesYxCatalog(provider.baseUrl);
  const catalogIds = new Set(official ? provider.yxCatalog?.models.map(item => item.id) : []);
  return provider.models.filter(id => (!official || id !== BUILTIN_DEFAULT_MODEL) && !catalogIds.has(id));
}

interface ModelGroup {
  label: string;
  models: ModelOption[];
}

export type AcpModelProtocol = 'Responses' | 'Messages' | 'native' | 'AntigravityAcp';

export function acpModelChoiceGroups(
  provider: Provider,
  protocol: AcpModelProtocol,
  reported: { value: string; name: string }[],
): ModelGroup[] {
  const catalog = provider.yxCatalog;
  const reportedIds = new Set(reported.map(choice => choice.value));
  const asModels = (ids: string[]) => ids.map(id => ({ id, name: id }));
  const official = usesYxCatalog(provider.baseUrl);
  const discovered = protocol === 'Responses' && !official;
  const custom = savedCustomModelIds(provider);
  const customIds = new Set(custom);
  const providerIds = [...new Set([...provider.models, provider.defaultModel])].filter(id => id && !customIds.has(id));
  const curated = protocol === 'Responses'
    ? official ? catalog?.models ?? asModels([BUILTIN_DEFAULT_MODEL]) : asModels(providerIds)
    : protocol === 'Messages' ? catalog?.messagesModels ?? []
    : protocol === 'AntigravityAcp' ? catalog?.antigravityAcpModels ?? []
    : catalog?.generateContentModels?.filter(item => reportedIds.has(item.id)) ?? [];
  const groups = [
    { label: discovered ? '供应商模型' : '意心Ai模型库', models: curated },
    { label: '自定义模型库', models: asModels(custom) },
    { label: protocol === 'AntigravityAcp' ? '远程工具模型库' : '本地工具模型库',
      models: reported.filter(({ value }) => protocol !== 'AntigravityAcp' || !curated.some(item => item.id === value + '-acp'))
        .map(({ value, name }) => ({ id: value, name })) },
  ];
  const seen = new Map<string, { model: ModelOption; label: string }>();
  return groups.map(({ label, models }) => ({
    label,
    models: models.flatMap(item => {
      const earlier = seen.get(item.id);
      if (earlier) {
        if (earlier.label !== label && !earlier.model.alsoListedIn?.includes(label))
          (earlier.model.alsoListedIn ??= []).push(label);
        return [];
      }
      const model = { ...item };
      seen.set(item.id, { model, label });
      return [model];
    }),
  })).filter(group => group.models.length);
}

export function modelChoiceGroups(provider: Provider, extra: string[] = []): ModelGroup[] {
  const official = usesYxCatalog(provider.baseUrl);
  const catalog = official ? provider.yxCatalog : undefined;
  const custom = new Set(provider.customModels ?? []);
  const discovered = new Set(official
    ? catalog?.models.map((model) => model.id) ?? [BUILTIN_DEFAULT_MODEL]
    : provider.models.filter((id) => !custom.has(id)));
  const groups = [
    { label: official ? (catalog ? '意心Ai模型库' : '默认模型') : '供应商模型', models: [] as ModelOption[] },
    { label: '自定义模型', models: [] as ModelOption[] },
  ];
  for (const model of modelChoices(provider, extra))
    groups[discovered.has(model.id) ? 0 : 1].models.push(model);
  return groups.filter((group) => group.models.length);
}
