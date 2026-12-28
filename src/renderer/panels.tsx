import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CodexImportPanel } from './codex-import';
import type { CodexSessionPreview } from '../shared/codex-import';
import {
  FolderOpen,
  Plus,
  Search,
  Trash2,
  Check,
  ShieldCheck,
  RefreshCw,
  Users,
  X,
  Github,
  ExternalLink,
  MessageSquare,
  Cpu,
  MonitorSmartphone,
  TerminalSquare,
  Palette,
  Bell,
  Database,
  ScrollText,
  Info,
} from 'lucide-react';
import { NotificationsSettingsPanel } from './notifications';
import { LearningChecklistPanel, LearningSidebarEntry } from './learning-panel';
import { trackLearning } from './learning-tracker';
import { LanguageSelect, useI18n } from './i18n';
import type { Agent, Conversation, Memory, Settings, Snapshot } from '../shared/types';
import { defaultGroupName, MAX_ADDITIONAL_WORKSPACES } from '../shared/conversation';
import { Avatar, IconButton, Modal, type Act } from './ui';
import { CopyButton } from './copy-button';
import { ConversationAvatar } from './conversation-avatar';
import { ArchivedConversations } from './session-archive';
import { LogsPanel } from './logs-panel';
import { ModelInput } from './model-input';
import { modelChoices, savedCustomModelIds, usesYxCatalog } from '../shared/model-catalog';
import { AgentModelsDialog } from './agent-models-dialog';
import { ContextLimitInput, modelContextLimit } from './context-limit';
import { ReasoningSelect } from './reasoning-select';
import { engineIds, type WorkEngine } from '../shared/work-engines';
import { UpdatePanel } from './update-panel';
import { HostsSettings } from './hosts-settings';
import type { YiSpaceDeepLink } from '../shared/remote-host';
import { AiToolsSettings } from './ai-tools-settings';
import { SshSettings } from './ssh-settings';
import { SshMark } from './ssh-ui';
import { FEEDBACK_URL } from '../shared/update-source';
import { DEFAULT_REASONING_EFFORT, type ReasoningEffort } from '../shared/reasoning';
import { avatarPresets, defaultAvatar } from '../shared/presets';
import {
  BUILTIN_DEFAULT_MODEL,
  DEFAULT_REQUEST_RETRIES,
  MAX_REQUEST_RETRIES,
  BUILTIN_PROVIDER_BASE,
  BUILTIN_PROVIDER_NAME,
  USER_CONSOLE_URL,
} from '../shared/provider';

export function ProviderForm({
  state,
  act,
  onDone,
  first = false,
  showBrand = true,
}: {
  state: Snapshot;
  act: Act;
  onDone?: () => void;
  first?: boolean;
  showBrand?: boolean;
}) {
  const { locale, t, translateText } = useI18n();
  const p = state.provider;
  const [builtin, setBuiltin] = useState(p.name === BUILTIN_PROVIDER_NAME);
  const [customBase, setCustomBase] = useState(p.name === BUILTIN_PROVIDER_NAME ? '' : p.baseUrl);
  const name = builtin ? BUILTIN_PROVIDER_NAME : '自定义供应商';
  const base = builtin ? BUILTIN_PROVIDER_BASE : customBase;
  const [key, setKey] = useState('');
  const [model, setModel] = useState(p.defaultModel);
  const [contextLimit, setContextLimit] = useState(String(modelContextLimit(p, p.defaultModel) ?? ''));
  const [requestRetries, setRequestRetries] = useState(String(p.requestRetries ?? DEFAULT_REQUEST_RETRIES));
  const [customDraft, setCustomDraft] = useState<string>();
  const [fetched, setFetched] = useState<string[]>();
  const official = usesYxCatalog(base);
  const sameBase = base.replace(/\/+$/, '') === p.baseUrl;
  const catalogIds = new Set(official ? p.yxCatalog?.models.map((item) => item.id) : []);
  const savedCustom = sameBase ? savedCustomModelIds(p) : [];
  const customText = customDraft ?? savedCustom.join('\n');
  const customIds = [...new Set(customText.split('\n').map((id) => id.trim()).filter(Boolean))];
  const discovered = fetched ?? (sameBase ? p.models.filter((id) => !savedCustom.includes(id)) : []);
  const ids = official ? customIds : [...new Set([...discovered, ...customIds])];
  const choices = modelChoices({
    ...p,
    baseUrl: base,
    name,
    defaultModel: sameBase ? p.defaultModel : '',
    models: ids,
    customModels: customIds,
  });
  useEffect(() => {
    if (official) void window.yispace.call('provider.models', { baseUrl: BUILTIN_PROVIDER_BASE }).catch(() => {});
  }, [official]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [showAgentModels, setShowAgentModels] = useState(false);
  const agentCount = state.agents.filter((agent) => !agent.deleted).length;
  const hasKey = !!key.trim() || (p.hasKey && base === p.baseUrl);
  const loadModels = async () => {
    if (busy || !base.trim() || (!official && !hasKey)) return;
    setBusy(true);
    const result = await act('provider.models', { baseUrl: base, apiKey: key.trim() || undefined, force: true });
    setBusy(false);
    if (result) {
      if (!official) setFetched(result);
      setMessage(
        result.length ? t('provider.modelsFetched', { count: result.length }) : t('provider.noModels'),
      );
    }
  };
  const save = async () => {
    setBusy(true);
    const customModels = official && model.trim() && !catalogIds.has(model.trim()) && model.trim() !== BUILTIN_DEFAULT_MODEL
      ? [...new Set([...customIds, model.trim()])] : customIds;
    const ok = await act('provider.save', {
      name,
      baseUrl: base,
      apiKey: key || undefined,
      defaultModel: model,
      ...(!first && { defaultModelContextLimit: contextLimit ? Number(contextLimit) : null }),
      ...(!first && { requestRetries: Number(requestRetries) }),
      models: ids,
      customModels,
    });
    setBusy(false);
    if (ok) {
      setKey('');
      setMessage(first ? t('provider.savedFirst') : t('provider.savedLater'));
      onDone?.();
    }
  };
  return (
    <form
      className="provider-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {first && showBrand && (
        <div className="login-brand">
          <button
            type="button"
            className="brand-mark big"
            aria-label="打开意心 Ai 用户中心"
            onClick={() => void act('link.open', USER_CONSOLE_URL)}
          >
            <img src="./icon.png" alt="YiSpace" />
          </button>
          <h1>
            YiSpace {(locale === 'zh-CN' || locale === 'zh-TW') && <span>{t('login.brandSub')}</span>}
          </h1>
          <p>{t('login.providerTagline')}</p>
        </div>
      )}
      <label>
        {t('provider.sectionLabel')}
        <select
          aria-label={t('provider.sectionLabel')}
          value={builtin ? '意心 Ai' : 'custom'}
          disabled={busy}
          onChange={(e) => {
            setBuiltin(e.target.value !== 'custom');
            setKey('');
            setModel(e.target.value === 'custom' ? '' : BUILTIN_DEFAULT_MODEL);
            setContextLimit(
              e.target.value === 'custom' || p.name !== BUILTIN_PROVIDER_NAME
                ? ''
                : String(modelContextLimit(p, BUILTIN_DEFAULT_MODEL) ?? ''),
            );
            setCustomDraft(undefined);
            setFetched(undefined);
            setMessage('');
          }}
        >
          <option value="意心 Ai">{locale === 'zh-CN' || locale === 'zh-TW' ? '意心 Ai' : 'YiXin AI'}</option>
          <option value="custom">{t('provider.customName')}</option>
        </select>
      </label>
      {!builtin && (
        <label>
          {t('provider.baseUrlLabel')}
          <input
            aria-label={t('provider.baseUrlLabel')}
            value={customBase}
            disabled={busy}
            onChange={(e) => {
              setCustomBase(e.target.value);
              setCustomDraft(undefined);
              setFetched(undefined);
            }}
            placeholder="https://example.com/v1"
            required
          />
        </label>
      )}
      <label>
        API Key
        <input
          aria-label="API Key"
          type="password"
          required={first && !p.hasKey}
          disabled={busy}
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onBlur={() => {
            if (key.trim() && !official) void loadModels();
          }}
          placeholder={p.hasKey && base === p.baseUrl ? t('provider.apiKeyKeepPlaceholder') : t('provider.apiKeyEnterPlaceholder')}
        />
      </label>
      <label>
        {t('provider.defaultModelLabel')}
        <div className="input-action">
          <ModelInput
            label={t('provider.defaultModelLabel')}
            value={model}
            onChange={(next) => {
              setModel(next);
              setContextLimit(base === p.baseUrl ? String(modelContextLimit(p, next.trim()) ?? '') : '');
            }}
            models={choices}
            placeholder={t('provider.defaultModelPlaceholder')}
          />
          <button
            type="button"
            disabled={busy || (!official && !hasKey) || !base.trim()}
            onClick={() => void loadModels()}
          >
            <RefreshCw size={15} />
            {busy ? t('provider.fetchingModels') : t('provider.fetchModels')}
          </button>
        </div>
      </label>
      <small
        className="single-line"
        title={t('provider.defaultModelHintTitle')}
      >
        {t('provider.defaultModelHint')}
      </small>
      {!first && (
        <ContextLimitInput value={contextLimit} onChange={setContextLimit} disabled={!model.trim()} />
      )}
      {!first && (
        <label>
          {t('provider.customModelsLabel')}
          <textarea
            rows={3}
            value={customText}
            placeholder={t('provider.customModelsPlaceholder')}
            onChange={(e) => setCustomDraft(e.target.value)}
          />
          <small>{t('provider.customModelsHint')}</small>
        </label>
      )}
      {!first && (
        <label>
          {t('provider.retriesLabel')}
          <input
            type="number"
            min={0}
            max={MAX_REQUEST_RETRIES}
            step={1}
            required
            value={requestRetries}
            onChange={(e) => setRequestRetries(e.target.value)}
          />
          <small>
            {t('provider.retriesHint', { max: MAX_REQUEST_RETRIES })}
          </small>
        </label>
      )}
      {first ? (
        <div className="row">
          <button
            type="button"
            disabled={busy || !model || !hasKey || !base.trim()}
            onClick={async () => {
              setBusy(true);
              const result = await act('provider.test', { baseUrl: base, model, apiKey: key || undefined });
              setBusy(false);
              if (result) setMessage(`${result.ok ? '✓' : '×'} ${result.detail}`);
            }}
          >
            <ShieldCheck size={16} />
            {t('provider.testConnection')}
          </button>
          <button className="primary" disabled={busy || !hasKey || !model.trim()} type="submit">
            {busy ? t('common.pleaseWait') : t('provider.saveAndEnter')}
          </button>
        </div>
      ) : (
        <div className="provider-actions-bar">
          <div className="provider-actions-secondary">
            <button
              type="button"
              disabled={busy || !model || !hasKey || !base.trim()}
              onClick={async () => {
                setBusy(true);
                const result = await act('provider.test', { baseUrl: base, model, apiKey: key || undefined });
                setBusy(false);
                if (result) setMessage(`${result.ok ? '✓' : '×'} ${result.detail}`);
              }}
            >
              <ShieldCheck size={15} />
              {t('provider.testConnection')}
            </button>
            <button
              type="button"
              disabled={busy || !agentCount}
              onClick={() => setShowAgentModels(true)}
              title={t('provider.applyAllAgentsTitle')}
            >
              <Users size={15} />
              {t('provider.applyAllAgents')}
            </button>
          </div>
          <button className="primary provider-save-btn" disabled={busy} type="submit">
            {busy ? t('common.pleaseWait') : t('provider.saveConfig')}
          </button>
        </div>
      )}
      {!first && showAgentModels && (
        <AgentModelsDialog
          initialModel={model.trim() || p.defaultModel}
          initialContextLimit={contextLimit}
          models={choices}
          count={agentCount}
          act={act}
          onClose={() => setShowAgentModels(false)}
          onApplied={(count) => {
            setShowAgentModels(false);
            setMessage(t('provider.appliedToAgents', { count }));
          }}
        />
      )}
      {message && (
        <p className="notice provider-notice single-line" title={translateText(message)} role="status">
          {translateText(message)}
        </p>
      )}
      {first ? (
        <button type="button" className="text-button skip" onClick={() => void act('onboard.skip')}>
          {t('login.skipLogin')}
        </button>
      ) : (
        <div className="provider-danger-zone">
          <p className="muted single-line" title={t('provider.switchProviderHintTitle')}>
            {t('provider.switchProviderHint')}
          </p>
          <button
            type="button"
            className="danger"
            onClick={async () => {
              if (await act('provider.logout')) {
                setKey('');
                setMessage(t('provider.loggedOutNotice'));
              }
            }}
          >
            {t('provider.logoutAndClear')}
          </button>
        </div>
      )}
      {first && state.settings.signedOut && (
        <small className="single-line">{t('login.signedOutProviderNotice')}</small>
      )}
    </form>
  );
}

export function AgentForm({
  state,
  agent,
  act,
  onDone,
}: {
  state: Snapshot;
  agent?: Agent;
  act: Act;
  onDone: () => void;
}) {
  const [name, setName] = useState(agent?.name ?? '');
  const [avatar, setAvatar] = useState(agent?.avatar ?? defaultAvatar);
  const [description, setDescription] = useState(agent?.description ?? '');
  const [personality, setPersonality] = useState(agent?.personality ?? '');
  const [model, setModel] = useState(agent?.model ?? state.provider.defaultModel);
  const [contextLimit, setContextLimit] = useState(String(agent?.contextLimit ?? ''));
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(
    agent?.reasoningEffort ?? DEFAULT_REASONING_EFFORT,
  );
  const [workspace, setWorkspace] = useState(agent?.workspace ?? '');
  const [memoryEnabled, setMemoryEnabled] = useState(agent?.memoryEnabled ?? true);
  return (
    <form
      className="form-content"
      onSubmit={async (e) => {
        e.preventDefault();
        const saved = await act('agent.save', {
          id: agent?.id,
          name,
          avatar,
          description,
          personality,
          model,
          reasoningEffort,
          contextLimit: contextLimit ? Number(contextLimit) : null,
          workspace,
          memoryEnabled,
        });
        if (saved) onDone();
      }}
    >
      <div className="avatar-picker">
        <Avatar value={avatar} size={64} />
        <div className="row">
          {avatarPresets.map((x) => (
            <button
              key={x.id}
              type="button"
              aria-label={`选择${x.label}头像`}
              title={x.label}
              className={`portrait-choice ${avatar === `builtin:${x.id}` ? 'selected' : ''}`}
              onClick={() => setAvatar(`builtin:${x.id}`)}
            >
              <Avatar value={`builtin:${x.id}`} size={38} />
            </button>
          ))}
          <button
            type="button"
            onClick={async () => {
              const image = await act('avatar.pick');
              if (image) setAvatar(image);
            }}
          >
            上传头像
          </button>
        </div>
      </div>
      <label>
        姓名
        <input
          autoFocus
          aria-label="联系人姓名"
          required
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="给你的 AI 伙伴起个名字"
        />
      </label>
      <label>
        简介
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={500}
          placeholder="例如：擅长写作、整理资料"
        />
      </label>
      <label>
        人格与工作偏好
        <textarea
          aria-label="人格指令"
          rows={4}
          value={personality}
          onChange={(e) => setPersonality(e.target.value)}
          placeholder="描述角色、语气与专长。"
        />
      </label>
      <label>
        该联系人的模型
        <ModelInput
          label="联系人模型"
          value={model}
          onChange={setModel}
          models={modelChoices(state.provider)}
          placeholder="可以留空，保存为联系人草稿"
        />
      </label>
      <label>
        思考等级
        <ReasoningSelect value={reasoningEffort} onChange={setReasoningEffort} />
      </label>
      <small className="single-line" title="思考等级越高通常等待越久；可用等级取决于模型和供应商。">
        思考越深入，通常等待越久。
      </small>
      <ContextLimitInput
        value={contextLimit}
        onChange={setContextLimit}
        placeholder={
          modelContextLimit(state.provider, model)
            ? `跟随模型 · ${modelContextLimit(state.provider, model)?.toLocaleString()}`
            : undefined
        }
      />
      <small>
        {model && state.provider.verified[model]
          ? state.provider.verified[model].detail
          : '此模型尚未验证。供应商在全局设置中配置。'}
      </small>
      <label>
        工作目录
        <div className="input-action">
          <input
            value={workspace}
            onChange={(e) => setWorkspace(e.target.value)}
            placeholder={`${state.settings.workspaceRoot}\\<联系人 ID>`}
          />
          <button
            type="button"
            onClick={async () => {
              const path = await act('directory.pick');
              if (path) setWorkspace(path);
            }}
          >
            <FolderOpen size={17} />
            选择
          </button>
        </div>
      </label>
      <label className="check">
        <input type="checkbox" checked={memoryEnabled} onChange={(e) => setMemoryEnabled(e.target.checked)} />
        启用已确认的长期记忆
      </label>
      <p className="muted">人格、模型、目录与记忆修改从下一轮执行生效。共享目录的执行会依次进行。</p>
      <div className="row end">
        <button type="button" onClick={onDone}>
          取消
        </button>
        <button className="primary" type="submit">
          保存联系人
        </button>
      </div>
    </form>
  );
}

export function AdditionalWorkspaces({ paths, onAdd, onRemove, disabled }: {
  paths: string[];
  onAdd: () => void;
  onRemove: (path: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="additional-workspaces">
      {paths.map((path) => (
        <div key={path}>
          <span title={path}>{path}</span>
          <IconButton title={'移除附加工作目录：' + path} disabled={disabled} onClick={() => onRemove(path)}>
            <X size={14} />
          </IconButton>
        </div>
      ))}
      <button type="button" disabled={disabled || paths.length >= MAX_ADDITIONAL_WORKSPACES} onClick={onAdd}>
        <Plus size={14} />
        添加附加工作目录
      </button>
    </div>
  );
}

export function GroupForm({
  state,
  conversation,
  act,
  onDone,
  mode = 'create',
  onBusy,
}: {
  state: Snapshot;
  conversation?: Conversation;
  act: Act;
  onDone: (id?: string) => void;
  onBusy: (busy: boolean) => void;
  mode?: 'create' | 'add' | 'remove';
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [leader, setLeader] = useState(conversation?.leaderId ?? '');
  const [workspace, setWorkspace] = useState('');
  const [additionalWorkspaces, setAdditionalWorkspaces] = useState<string[]>([]);
  const [source, setSource] = useState<CodexSessionPreview>();
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const contacts = state.agents.filter(
    (x) =>
      !x.deleted &&
      x.name.toLowerCase().includes(query.toLowerCase()) &&
      (mode === 'add'
        ? !conversation?.members.includes(x.id)
        : mode === 'remove'
          ? conversation?.members.includes(x.id)
          : true),
  );
  const chosen = selected.map((id) => state.agents.find((a) => a.id === id)!).filter(Boolean);
  const resultingMembers = !conversation
    ? selected
    : mode === 'remove'
      ? conversation.members.filter((id) => !selected.includes(id))
      : [...conversation.members, ...selected];
  const resultingLeader = resultingMembers.includes(leader) ? leader : (resultingMembers[0] ?? '');
  function toggle(a: Agent) {
    const next = selected.includes(a.id) ? selected.filter((x) => x !== a.id) : [...selected, a.id];
    setSelected(next);
    if (!conversation && !next.includes(leader)) setLeader(next[0] ?? '');
  }
  return (
    <form
      className="group-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (saving) return;
        setSaving(true);
        onBusy(true);
        const c = await act('conversation.saveGroup', {
          id: conversation?.id,
          ...(!conversation && {
            workspace: workspace || undefined,
            additionalWorkspaces: additionalWorkspaces.length ? additionalWorkspaces : undefined,
            sourceKey: source?.session.key,
          }),
          members: resultingMembers,
          leaderId: resultingLeader,
          ...(conversation ? { avatar: conversation.avatar } : {}),
        });
        setSaving(false);
        onBusy(false);
        if (c) onDone(c.id);
      }}
    >
      <div className="member-select">
        <label className="search-box">
          <Search size={17} />
          <input
            aria-label="搜索建聊联系人"
            placeholder="搜索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <p className="muted">
          {mode === 'remove' ? '选择要移除的群成员' : mode === 'add' ? '选择要新增的伙伴' : '联系人'}
        </p>
        <div className="member-select-list">
          {contacts.map((a) => (
            <button
              type="button"
              aria-label={a.name}
              aria-pressed={selected.includes(a.id)}
              key={a.id}
              className="member-option"
              onClick={() => toggle(a)}
            >
              <span className={`round-check ${selected.includes(a.id) ? 'checked' : ''}`}>
                {selected.includes(a.id) && <Check size={16} />}
              </span>
              <Avatar value={a.avatar} />
              <span>{a.name}</span>
              {!conversation && a.id === resultingLeader && (
                <small className="group-leader-badge">负责人</small>
              )}
            </button>
          ))}
          {!contacts.length && (
            <p className="muted">{mode === 'add' ? '没有可添加的伙伴' : '没有匹配的联系人'}</p>
          )}
        </div>
      </div>
      <div className="group-settings">
        <h3>{mode === 'add' ? '新增群成员' : mode === 'remove' ? '移除群成员' : '选择联系人'}</h3>
        <p className="muted">
          已选择 {selected.length} 位联系人 · {mode === 'remove' ? '移除后' : ''}含你共{' '}
          {resultingMembers.length + 1} 人
        </p>
        <div className="selected-member-list">
          {chosen.map((a) => (
            <div key={a.id}>
              <Avatar value={a.avatar} size={36} />
              <span>{a.name}</span>
              {!conversation && a.id === resultingLeader && (
                <small className="group-leader-badge">负责人</small>
              )}
              <IconButton title={`移除 ${a.name}`} onClick={() => toggle(a)}>
                <X size={16} />
              </IconButton>
            </div>
          ))}
        </div>
        {conversation ? (
          <label>
            主 Agent
            <select aria-label="主 Agent" value={resultingLeader} onChange={(e) => setLeader(e.target.value)}>
              {resultingMembers
                .map((id) => state.agents.find((a) => a.id === id)!)
                .filter(Boolean)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </label>
        ) : (
          <div className="creation-preview">
            <strong>{selected.length ? '创建群聊' : '选择一起交谈的伙伴'}</strong>
            {selected.length > 0 && (
              <div className="group-avatar-preview">
                <ConversationAvatar
                  conversation={
                    {
                      kind: 'group',
                      name: defaultGroupName(
                        chosen.map((a) => a.name),
                        state.settings.userProfile,
                      ),
                      members: selected,
                    } as Conversation
                  }
                  agents={state.agents}
                  userAvatar={state.settings.userProfile?.avatar}
                  size={56}
                />
                <p>
                  {defaultGroupName(
                    chosen.map((a) => a.name),
                    state.settings.userProfile,
                  )}
                </p>
              </div>
            )}
            <small>
              {selected.length > 0
                ? `负责人：${chosen[0]?.name}，之后可在群管理中修改。`
                : '首位选中的 AI 伙伴将成为负责人。'}
            </small>
          </div>
        )}
        {!conversation && (
          <div className="group-create-options">
            <div>
              <small>主工作目录 · 共享串行（选填）</small>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  const path = await act('directory.pick');
                  if (path) {
                    setWorkspace(path);
                    setAdditionalWorkspaces((paths) => paths.filter((item) => item !== path));
                  }
                }}
                title={workspace || (source?.workspaceExists ? source.session.cwd : '')}
              >
                <FolderOpen size={15} />
                <span>{workspace || (source?.workspaceExists ? source.session.cwd : '选择文件夹')}</span>
              </button>
              {workspace && (
                <IconButton title="清除全部工作目录" disabled={saving} onClick={() => {
                  setWorkspace('');
                  setAdditionalWorkspaces([]);
                }}>
                  <X size={14} />
                </IconButton>
              )}
            </div>
            {workspace && (
              <AdditionalWorkspaces
                paths={additionalWorkspaces}
                disabled={saving}
                onAdd={async () => {
                  const path: string | undefined = await act('directory.pick');
                  if (path && path !== workspace)
                    setAdditionalWorkspaces((paths) => paths.includes(path) ? paths : [...paths, path]);
                }}
                onRemove={(path) => setAdditionalWorkspaces((paths) => paths.filter((item) => item !== path))}
              />
            )}
            <div>
              <small>聊天历史 · 选填</small>
              <button type="button" disabled={saving} onClick={() => setPicking(true)}>
                <span>{source?.session.title || '从 Codex 导入'}</span>
              </button>
              {source && (
                <IconButton title="移除所选历史" onClick={() => setSource(undefined)}>
                  <X size={14} />
                </IconButton>
              )}
            </div>
          </div>
        )}
        <div className="row end group-form-actions">
          <button type="button" disabled={saving} onClick={() => onDone()}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={saving || !selected.length || !resultingMembers.length || !resultingLeader}
          >
            {saving ? '保存中…' : mode === 'add' ? '添加成员' : mode === 'remove' ? '移除成员' : '完成'}
          </button>
        </div>
      </div>
      {picking &&
        createPortal(
          <Modal title="选择 Codex 会话" className="codex-import-modal" onClose={() => setPicking(false)}>
            <CodexImportPanel
              onSelect={(preview) => {
                setSource(preview);
                setPicking(false);
              }}
            />
          </Modal>,
          document.body,
        )}
    </form>
  );
}

export function MemoryPanel({
  state,
  agentId,
  conversationId,
  act,
}: {
  state: Snapshot;
  agentId: string;
  conversationId?: string;
  act: Act;
}) {
  const [editing, setEditing] = useState<Memory>();
  const [text, setText] = useState('');
  const [scope, setScope] = useState(conversationId ?? '');
  const [source, setSource] = useState('用户手动添加');
  const [enabled, setEnabled] = useState(true);
  const memories = state.memories.filter((x) => x.agentId === agentId);
  const conversations = state.conversations.filter((x) => x.members.includes(agentId));
  return (
    <div className="form-content">
      <p className="muted">仅注入已启用、作用域匹配的记忆。删除后下一轮不再注入；原聊天记录保留。</p>
      {memories.map((m) => (
        <article className="memory-card" key={m.id}>
          <div className="row between">
            <small>
              {m.conversationId
                ? (state.conversations.find((x) => x.id === m.conversationId)?.name ?? '原会话')
                : '此联系人所有会话'}{' '}
              · {m.enabled ? '已启用' : '已停用'}
            </small>
            <div className="row">
              <button
                onClick={() => {
                  setEditing(m);
                  setText(m.text);
                  setScope(m.conversationId ?? 'all');
                  setSource(m.source);
                  setEnabled(m.enabled);
                }}
              >
                编辑
              </button>
              <IconButton title="删除记忆" onClick={() => void act('memory.delete', m.id)}>
                <Trash2 size={15} />
              </IconButton>
            </div>
          </div>
          <p>{m.text}</p>
          <small className="muted">来源：{m.source}</small>
        </article>
      ))}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!scope) return;
          const ok = await act('memory.save', {
            id: editing?.id,
            agentId,
            conversationId: scope === 'all' ? undefined : scope,
            text,
            source,
            enabled,
          });
          if (ok) {
            setEditing(undefined);
            setText('');
            setSource('用户手动添加');
            setEnabled(true);
          }
        }}
      >
        <h3>{editing ? '编辑记忆' : '添加记忆'}</h3>
        <label>
          作用域
          <select required aria-label="记忆作用域" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="">请选择当前会话</option>
            {conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.kind === 'direct' ? '单聊' : '群聊'}
              </option>
            ))}
            <option value="all">显式共享给此联系人的所有会话</option>
          </select>
        </label>
        <label>
          记忆内容
          <textarea
            required
            aria-label="记忆内容"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
          />
        </label>
        <label>
          来源
          <input value={source} onChange={(e) => setSource(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          启用此记忆
        </label>
        <button type="submit" className="primary">
          保存记忆
        </button>
      </form>
    </div>
  );
}

const normalizeSettingsTab = (tab?: string) =>
  tab === 'contact' ? 'about' : tab === 'directory' ? 'data' : tab || 'appearance';

export function SettingsPanel({
  state,
  act,
  initial = 'appearance',
  rev,
  autoOpenPair = false,
  deepLink,
  onClose,
}: {
  state: Snapshot;
  act: Act;
  initial?: string;
  rev?: number;
  autoOpenPair?: boolean;
  deepLink?: { id: number; link: YiSpaceDeepLink };
  onClose?: () => void;
}) {
  const { locale, setLocale, t, translateText } = useI18n();
  const [tab, setTab] = useState(() => normalizeSettingsTab(initial));
  const [settings, setSettings] = useState({ ...state.settings });
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState('');
  const [purge, setPurge] = useState(false);
  useEffect(() => setTab(normalizeSettingsTab(initial)), [initial, rev]);
  useEffect(() => {
    setSettings((prev) => (prev.locale === locale ? prev : { ...prev, locale }));
  }, [locale]);
  useEffect(() => {
    if (tab === 'about') trackLearning('about_visited');
  }, [tab]);
  const save = async () => {
    const { workspaceRoot, concurrency, theme, fontSize, terminalFontSize } = settings;
    const desktopAcpDefaults = Object.fromEntries(engineIds.map(engine => [engine,
      settings.desktopAcpDefaults?.[engine] ?? { model: 'default', reasoningEffort: 'default' },
    ])) as NonNullable<Settings['desktopAcpDefaults']>;
    if (await act('settings.save', { workspaceRoot, concurrency, theme, locale, fontSize, terminalFontSize, desktopAcpDefaults }))
      setNotice(t('settings.saved'));
  };
  const updateDesktopAcpDefault = (engine: WorkEngine, value: Partial<{ model: string; reasoningEffort: ReasoningEffort }>) => {
    const current = settings.desktopAcpDefaults?.[engine] ?? { model: 'default', reasoningEffort: 'default' as const };
    setSettings({
      ...settings,
      desktopAcpDefaults: { ...settings.desktopAcpDefaults, [engine]: { ...current, ...value } },
    });
  };
  const tabs = [
    { id: 'appearance', name: t('settings.tab.appearance'), icon: <Palette size={17} aria-hidden="true" /> },
    { id: 'notifications', name: t('settings.tab.notifications'), icon: <Bell size={17} aria-hidden="true" /> },
    { id: 'provider', name: t('settings.tab.provider'), icon: <Cpu size={17} aria-hidden="true" /> },
    { id: 'desktopAcp', name: t('settings.tab.desktopAcp'), icon: <TerminalSquare size={17} aria-hidden="true" /> },
    { id: 'hosts', name: t('settings.tab.hosts'), icon: <MonitorSmartphone size={17} aria-hidden="true" /> },
    { id: 'ssh', name: t('settings.tab.ssh'), icon: <SshMark size={17} /> },
    { id: 'data', name: t('settings.tab.data'), icon: <Database size={17} aria-hidden="true" /> },
    { id: 'logs', name: t('settings.tab.logs'), icon: <ScrollText size={17} aria-hidden="true" /> },
    { id: 'about', name: t('settings.tab.about'), icon: <Info size={17} aria-hidden="true" /> },
  ];
  const currentTab = tabs.find((x) => x.id === tab);
  return (
    <div className="settings-layout">
      <aside className="settings-sidebar">
        <div className="settings-sidebar-nav">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              className={tab === item.id ? 'selected' : ''}
              onClick={() => {
                setTab(item.id);
                setNotice('');
              }}
            >
              {item.icon}
              <span>{item.name}</span>
            </button>
          ))}
        </div>
        <LearningSidebarEntry
          learning={state.settings.learning}
          selected={tab === 'learning'}
          onSelect={() => {
            setTab('learning');
            setNotice('');
          }}
        />
      </aside>
      <div className="settings-main">
        {onClose && (
          <div className="settings-close-bar">
            <IconButton title={t('common.closePanel')} onClick={onClose}>
              <X size={18} />
            </IconButton>
          </div>
        )}
        <div className={`settings-content${tab === 'learning' ? ' settings-content-learning' : ''}`}>
          {!['hosts', 'desktopAcp', 'ssh', 'learning'].includes(tab) && (
            <h2 className="settings-page-title">{currentTab?.name}</h2>
          )}
          {tab === 'notifications' && <NotificationsSettingsPanel state={state} act={act} />}
          {tab === 'learning' && (
            <LearningChecklistPanel
              learning={state.settings.learning}
              onClose={onClose}
              onChanged={async () => {
                await act('snapshot');
              }}
            />
          )}
          {tab === 'ssh' && (
            <SshSettings
              servers={state.settings.sshServers}
              idleTimeoutMinutes={state.settings.sshIdleTimeoutMinutes}
              remote={state.hostContext?.mode === 'remote'}
            />
          )}
          {tab === 'provider' && <ProviderForm state={state} act={act} />}
          {tab === 'hosts' && <HostsSettings autoOpenPair={autoOpenPair} deepLink={deepLink} />}
          {tab === 'desktopAcp' && (
            <AiToolsSettings
              defaults={settings.desktopAcpDefaults}
              onUpdateDefault={updateDesktopAcpDefault}
              onSave={save}
              act={act}
            />
          )}
          {tab === 'logs' && <LogsPanel act={act} />}
          {tab === 'appearance' && (
            <div className="settings-grouped-pane">
              <div className="settings-section-block">
                <div className="settings-group-title">{t('settings.appearance.group')}</div>
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">{t('settings.appearance.themeLabel')}</div>
                    <p className="settings-row-desc">{t('settings.appearance.themeDesc')}</p>
                  </div>
                  <select
                    aria-label={t('settings.appearance.themeLabel')}
                    className="settings-compact-select"
                    value={settings.theme}
                    onChange={(e) => {
                      const nextTheme = e.target.value as typeof settings.theme;
                      setSettings({ ...settings, theme: nextTheme });
                      if (nextTheme !== settings.theme) trackLearning('theme_switch');
                    }}
                  >
                    <option value="dark">{t('settings.appearance.themeDark')}</option>
                    <option value="light">{t('settings.appearance.themeLight')}</option>
                    <option value="system">{t('settings.appearance.themeSystem')}</option>
                  </select>
                </div>
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">{t('settings.appearance.languageLabel')}</div>
                    <p className="settings-row-desc">{t('settings.appearance.languageDesc')}</p>
                  </div>
                  <LanguageSelect
                    variant="select"
                    ariaLabel={t('settings.appearance.languageLabel')}
                    value={locale}
                    onChange={async (nextLocale) => {
                      setSettings((prev) => ({ ...prev, locale: nextLocale }));
                      await setLocale(nextLocale);
                    }}
                  />
                </div>
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">{t('settings.appearance.fontSizeLabel')}</div>
                    <p className="settings-row-desc">{t('settings.appearance.currentPx', { size: settings.fontSize })}</p>
                  </div>
                  <div className="settings-slider-box">
                    <input
                      aria-label={t('settings.appearance.fontSizeLabel')}
                      type="range"
                      min={12}
                      max={20}
                      value={settings.fontSize}
                      onChange={(e) => setSettings({ ...settings, fontSize: Number(e.target.value) })}
                    />
                    <div className="settings-slider-ticks">
                      <span>{t('settings.appearance.sizeSmall')}</span>
                      <span>{t('settings.appearance.sizeStandard')}</span>
                      <span>{t('settings.appearance.sizeLarge')}</span>
                    </div>
                  </div>
                </div>
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">{t('settings.appearance.terminalFontSizeLabel')}</div>
                    <p className="settings-row-desc">{t('settings.appearance.currentPx', { size: settings.terminalFontSize ?? 16 })}</p>
                  </div>
                  <div className="settings-slider-box">
                    <input
                      aria-label={t('settings.appearance.terminalFontSizeLabel')}
                      type="range"
                      min={10}
                      max={32}
                      value={settings.terminalFontSize ?? 16}
                      onChange={(e) => setSettings({ ...settings, terminalFontSize: Number(e.target.value) })}
                    />
                    <div className="settings-slider-ticks">
                      <span>10px</span>
                      <span>16px</span>
                      <span>32px</span>
                    </div>
                  </div>
                </div>
              </div>
              <div className="settings-save-row">
                <span className="settings-hint-text">{t('settings.appearance.shortcutHint')}</span>
                <button type="button" className="host-accent-btn" onClick={() => void save()}>
                  {t('settings.appearance.apply')}
                </button>
              </div>
            </div>
          )}
          {tab === 'data' && (
            <div className="settings-grouped-pane">
              <div className="settings-section-block">
                <div className="settings-group-title">{t('settings.data.storageGroup')}</div>
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">{t('settings.data.localDirLabel')}</div>
                    <p className="settings-row-path">{state.dataRoot}</p>
                  </div>
                  <button type="button" className="settings-subtle-btn" onClick={() => void act('data.open')}>
                    <FolderOpen size={15} aria-hidden="true" />
                    {t('settings.data.openDir')}
                  </button>
                </div>
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">{t('settings.data.backupLabel')}</div>
                    <p className="settings-row-desc">
                      {t('settings.data.backupDesc')}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="settings-subtle-btn"
                    onClick={async () => {
                      const path = await act('data.backup');
                      if (path) setNotice(t('settings.data.backupDone', { path }));
                    }}
                  >
                    {t('settings.data.backupButton')}
                  </button>
                </div>
              </div>
              <div className="settings-section-block">
                <div className="settings-group-title">{t('settings.data.workspaceGroup')}</div>
                <div className="settings-row settings-row-stack">
                  <div className="settings-row-top">
                    <div className="settings-row-info">
                      <div className="settings-row-label">{t('settings.data.defaultWorkspaceLabel')}</div>
                      <p className="settings-row-desc">{t('settings.data.defaultWorkspaceDesc')}</p>
                    </div>
                  </div>
                  <div className="input-action">
                    <input
                      aria-label={t('settings.data.defaultWorkspaceLabel')}
                      value={settings.workspaceRoot}
                      onChange={(e) => setSettings({ ...settings, workspaceRoot: e.target.value })}
                    />
                    <button
                      type="button"
                      className="settings-subtle-btn"
                      onClick={async () => {
                        const path = await act('directory.pick');
                        if (path) setSettings({ ...settings, workspaceRoot: path });
                      }}
                    >
                      {t('common.select')}
                    </button>
                  </div>
                </div>
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="settings-row-label">{t('settings.data.concurrencyLabel')}</div>
                    <p className="settings-row-desc">
                      {t('settings.data.concurrencyDesc')}
                    </p>
                  </div>
                  <input
                    aria-label={t('settings.data.concurrencyLabel')}
                    className="settings-compact-number"
                    type="number"
                    min={1}
                    max={8}
                    value={settings.concurrency}
                    onChange={(e) => setSettings({ ...settings, concurrency: Number(e.target.value) })}
                  />
                </div>
                <div className="settings-save-row">
                  <button type="button" className="host-accent-btn" onClick={() => void save()}>
                    {t('settings.data.saveButton')}
                  </button>
                </div>
              </div>
              <ArchivedConversations state={state} act={act} />
              <div className="settings-section-block settings-danger-block">
                <div className="settings-group-title">{t('settings.data.clearGroup')}</div>
                <p className="settings-row-desc">
                  {t('settings.data.clearDesc')}
                </p>
                <label className="check">
                  <input type="checkbox" checked={purge} onChange={(e) => setPurge(e.target.checked)} />
                  {t('settings.data.purgeCheckbox')}
                </label>
                <div className="settings-danger-action">
                  <input
                    aria-label={t('settings.data.clearConfirmAria')}
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    placeholder={t('settings.data.clearConfirmPlaceholder')}
                  />
                  <button
                    type="button"
                    className="danger"
                    disabled={confirm !== '清除 YiSpace 本地记录'}
                    onClick={async () => {
                      const result = await act('data.clear', { confirmation: confirm, purgeManagedFiles: purge });
                      if (result) setNotice(result);
                    }}
                  >
                    {t('settings.data.clearButton')}
                  </button>
                </div>
              </div>
            </div>
          )}
        {tab === 'about' && (
          <>
            <div className="about-brand update-brand">
              <div className="brand-mark">
                <img src="./icon.png" alt="YiSpace" />
              </div>
              <h2>{t('app.windowTitle')}</h2>
              <p>
                {t('settings.about.versionLine', { appVersion: state.appVersion, runtimeVersion: state.runtimeVersion })}
              </p>
            </div>
            <UpdatePanel update={state.update} currentVersion={state.appVersion} act={act} />
            <section className="about-feedback-card" aria-label={t('settings.about.feedbackTitle')}>
              <div className="contact-panel">
                <div className="about-feedback-head">
                  <div className="contact-symbol">
                    <Github size={22} />
                  </div>
                  <div>
                    <h3>{t('settings.about.feedbackTitle')}</h3>
                    <small>{t('settings.about.feedbackSub')}</small>
                  </div>
                </div>
                <p>
                  {t('settings.about.feedbackDesc')}
                </p>
                <div className="contact-flow">
                  <span>{t('settings.about.flowFeedback')}</span>
                  <span>{t('settings.about.flowReply')}</span>
                  <span>{t('settings.about.flowIterate')}</span>
                  <span>{t('settings.about.flowRelease')}</span>
                </div>
                <div className="feedback-address">
                  <button type="button" onClick={() => void act('link.open', FEEDBACK_URL)} title={FEEDBACK_URL}>
                    {FEEDBACK_URL}
                  </button>
                  <CopyButton value={FEEDBACK_URL} label={t('settings.about.copyFeedbackUrl')} />
                </div>
                <div className="row feedback-actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      const url = new URL(`${FEEDBACK_URL}/new`);
                      url.searchParams.set(
                        'body',
                        t('settings.about.issueBody', { version: state.appVersion }),
                      );
                      trackLearning('feedback_submitted', ['about_visited']);
                      void act('link.open', url.href);
                    }}
                  >
                    <MessageSquare size={16} />
                    {t('settings.about.submitFeedback')}
                    <ExternalLink size={14} />
                  </button>
                  <button type="button" onClick={() => void act('link.open', FEEDBACK_URL)}>
                    {t('settings.about.viewFeedback')}
                  </button>
                  <button type="button" onClick={() => setTab('logs')}>
                    <FolderOpen size={15} />
                    {t('settings.about.viewLogs')}
                  </button>
                </div>
                <small>
                  {t('settings.about.feedbackHint')}
                </small>
              </div>
            </section>
          </>
        )}
          {notice && (
            <p className="notice" role="status">
              {translateText(notice)}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
