import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { agentPresets } from '../shared/presets';
import { DEFAULT_REASONING_EFFORT } from '../shared/reasoning';
import { id, type Store } from './store';
import { legacyAgentPresets, legacyCompanionV2, legacyAutonomyPresetsV3 } from './legacy-presets';

function createPresetAgent(store: Store, p: (typeof agentPresets)[number]) {
  const agentId = id();
  const workspace = join(store.state.settings.workspaceRoot, agentId);
  mkdirSync(workspace, { recursive: true });
  return {
    id: agentId,
    name: p.name,
    avatar: `builtin:${p.id}`,
    description: p.description,
    personality: p.personality,
    model: store.state.provider.defaultModel,
    reasoningEffort: DEFAULT_REASONING_EFFORT,
    workspace,
    memoryEnabled: true,
    permissionMode: 'full' as const,
    revision: 1,
    modelPending: !store.state.provider.defaultModel,
    deleted: false,
    createdAt: Date.now(),
    presetId: p.id,
  };
}

export function restorePresetAgent(store: Store, presetId: string) {
  const preset = agentPresets.find((p) => p.id === presetId);
  if (!preset) throw new Error('默认角色不存在');
  return store.mutate((s) => {
    const candidates = s.agents.filter((a) => a.presetId === presetId);
    const existing = candidates.find((a) => !a.deleted) ?? candidates[0];
    if (existing) {
      existing.deleted = false;
      return existing;
    }
    const agent = createPresetAgent(store, preset);
    s.agents.push(agent);
    return agent;
  });
}

export function seedPresetAgents(store: Store) {
  const version = store.state.settings.presetAgentsVersion ?? 0;
  if (version >= 4) return;
  const previousPresets = [
    ...(version < 2 ? legacyAgentPresets : []),
    legacyCompanionV2,
    ...legacyAutonomyPresetsV3,
  ];
  const additions = (
    version < 1 ? agentPresets : version < 2 ? agentPresets.filter((p) => p.id === 'finance') : []
  )
    .filter((p) => !store.state.agents.some((a) => a.name === p.name))
    .map((p) => createPresetAgent(store, p));
  store.mutate((s) => {
    for (const agent of s.agents) {
      if (agent.deleted || !agent.presetId) continue;
      const previous = previousPresets.filter((p) => p.id === agent.presetId);
      const current = agentPresets.find((p) => p.id === agent.presetId);
      if (!previous.length || !current) continue;
      const previousName = agent.name;
      let changed = false;
      for (const field of ['name', 'description', 'personality'] as const) {
        if (previous.some((p) => agent[field] === p[field]) && agent[field] !== current[field]) {
          agent[field] = current[field];
          changed = true;
        }
      }
      if (changed) agent.revision++;
      if (agent.name !== previousName)
        for (const conversation of s.conversations) {
          if (
            conversation.kind === 'direct' &&
            conversation.members[0] === agent.id &&
            conversation.name === previousName
          )
            conversation.name = agent.name;
        }
    }
    s.agents.push(...additions);
    s.settings.presetAgentsVersion = 4;
  });
}
