import { useEffect, useId, useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import type { Snapshot } from '../shared/types';
import type { SshServer } from '../shared/ssh';
import { DEFAULT_REMOTE_ACP_ENDPOINT, DEFAULT_REMOTE_ACP_MODEL, type WorkEngine } from '../shared/work-engines';
import type { TerminalProject, TerminalRecord, WorkMode } from '../shared/workbench';
import { usesYxCatalog } from '../shared/model-catalog';
import { WorktreeDirectory, useWorktreePlan } from './worktree-directory';
import { ModePicker, type SessionChoice } from './terminal-projects';
import { IconButton, Modal } from './ui';
import { markWorktreePrepared, trackLearning } from './learning-tracker';

export interface SessionOptions {
  target?: TerminalRecord['target'];
  sessionId?: string;
  workspace?: string;
  remote?: { endpoint: string; apiKey?: string; useYiKey: boolean; modelId: string };
}

export function SessionCreator({ project, provider, servers, manageSsh, create, resume, close }: {
  servers: SshServer[];
  manageSsh: () => void;
  project: TerminalProject;
  provider: Snapshot['provider'];
  create: (mode: WorkMode, engine: WorkEngine, options: SessionOptions) => Promise<void>;
  resume: (engine: WorkEngine) => void;
  close: () => void;
}) {
  const [worktree, setWorktree] = useState(false);
  const [name, setName] = useState<string>();
  const [prepared, setPrepared] = useState('');
  const [remote, setRemote] = useState(false);
  const [phase, setPhase] = useState<'worktree' | 'session'>();
  const [error, setError] = useState('');
  const { plan, candidate, refresh } = useWorktreePlan(project.workspace, name, prepared);
  const ready = !worktree || !!prepared || (!!candidate && !candidate.error);
  const busy = !!phase;
  const dismiss = () => { if (!busy) close(); };
  async function start(mode: WorkMode, engine: WorkEngine, options: SessionOptions = {}) {
    const ssh = options.target?.kind === 'ssh';
    if ((!ssh && !ready) || busy) return;
    setError('');
    let workspace = ssh ? '' : prepared;
    try {
      if (!ssh && worktree && !workspace && candidate) {
        setPhase('worktree');
        workspace = await window.yispace.call<string>('git.worktree.create', { path: project.workspace, name: candidate.name });
        markWorktreePrepared(workspace);
        trackLearning('git_installed');
        setPrepared(workspace);
      }
      setPhase('session');
      await create(mode, engine, { ...options, workspace: workspace || undefined });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (!ssh && worktree && !workspace && candidate) {
        setName(candidate.name);
        refresh();
      }
    } finally {
      setPhase(undefined);
    }
  }
  function choose(choice: SessionChoice, engine: WorkEngine) {
    if (choice === 'resume') return resume(engine);
    if (choice === 'remote') { setError(''); setRemote(true); return; }
    void start(choice, engine);
  }
  const directoryPicker = (
    <WorktreeDirectory workspace={project.workspace} worktree={worktree} name={name} plan={plan} candidate={candidate}
      prepared={prepared} busy={busy} error={error}
      onMode={value => { setWorktree(value); setError(''); }} onName={value => { setName(value); setError(''); }}>
      {worktree && phase && <div className="worktree-progress" role="status" aria-live="polite">
        <span>{phase === 'worktree' ? '1/2 · 正在创建 Worktree…' : '2/2 · Worktree 已就绪，正在打开会话…'}</span>
        <progress aria-label="创建进度" />
      </div>}
    </WorktreeDirectory>
  );
  if (remote) return (
    <Modal title="连接 ACP api" onClose={dismiss}>
      <form className="workbench-form" onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        void start('acp', 'antigravity', { remote: {
          endpoint: String(data.get('endpoint') ?? DEFAULT_REMOTE_ACP_ENDPOINT).trim(),
          apiKey: String(data.get('apiKey') ?? '').trim() || undefined, useYiKey: data.has('useYiKey'),
          modelId: String(data.get('modelId') ?? DEFAULT_REMOTE_ACP_MODEL).trim(),
        } });
      }}>
        <RemoteConnectionCredentials provider={provider} saving={busy} />
        <RemoteConnectionField name="modelId" initialValue={DEFAULT_REMOTE_ACP_MODEL} saving={busy} />
        {directoryPicker}
        <button className="primary" disabled={busy || !ready}>{busy ? (phase === 'worktree' ? '正在创建…' : '正在连接…') : '连接并打开'}</button>
      </form>
    </Modal>
  );
  return <ModePicker project={project} choose={choose} close={dismiss} workspace={directoryPicker}
    servers={servers} manageSsh={manageSsh} error={error}
    launchTarget={(target, mode, engine) => void start(mode, engine, { target })}
    busy={busy} canCreate={ready} worktreeActive={worktree} worktreeName={worktree ? (candidate?.name || name || '') : undefined} />;
}

export function RemoteConnectionField({ name, initialValue, saving, onChange }: {
  name: 'endpoint' | 'modelId'; initialValue: string; saving: boolean; onChange?: (value: string) => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const label = name === 'endpoint' ? '完整请求路径' : '默认模型 ID';
  useEffect(() => { if (editing) input.current?.focus(); }, [editing]);
  return <div className="remote-connection-field">
    <label htmlFor={id}>{label}</label>
    <div className="path-picker">
      <input id={id} ref={input} name={name} required type={name === 'endpoint' ? 'url' : 'text'}
        spellCheck={false} maxLength={name === 'endpoint' ? 4000 : 1024} defaultValue={initialValue} disabled={!editing || saving}
        onChange={e => onChange?.(e.target.value)} />
      <IconButton title={'编辑' + label} disabled={editing || saving} onClick={() => setEditing(true)}><Pencil size={15} /></IconButton>
    </div>
  </div>;
}

export function RemoteConnectionCredentials({ record, provider, saving }: {
  record?: TerminalRecord; provider: Snapshot['provider']; saving: boolean;
}) {
  const initialEndpoint = record?.remoteEndpoint ?? DEFAULT_REMOTE_ACP_ENDPOINT;
  const [endpoint, setEndpoint] = useState(initialEndpoint);
  const [useYiKey, setUseYiKey] = useState(!!record?.remoteUseYiKey);
  const keyInput = useId();
  const official = usesYxCatalog(endpoint);
  const available = usesYxCatalog(provider.baseUrl) && provider.hasKey;
  const hint = !official ? '自定义服务器请手动填写 API Key'
    : !available ? '当前没有已配置的意心 Ai 密钥' : '使用当前登录的意心 Ai 密钥';
  return <>
    <RemoteConnectionField name="endpoint" initialValue={initialEndpoint} saving={saving} onChange={value => {
      setEndpoint(value);
      if (!usesYxCatalog(value)) setUseYiKey(false);
    }} />
    <div className="remote-connection-field">
      <label htmlFor={keyInput}>API Key</label>
      <div className="path-picker">
        {useYiKey ? <>
          <input id={keyInput} readOnly value="" placeholder="已选择当前意心 Ai 密钥" />
          <input type="hidden" name="useYiKey" value="true" />
        </> : <input id={keyInput} name="apiKey" type="password" maxLength={4000} autoComplete="new-password"
          autoFocus={!record} required={!record || record.remoteUseYiKey} disabled={saving}
          placeholder={record && !record.remoteUseYiKey ? '留空保留当前密钥' : '输入 API Key'} />}
        <button type="button" aria-pressed={useYiKey} disabled={saving || (!useYiKey && (!available || !official))}
          title={useYiKey ? '切换为手动填写 API Key' : hint} onClick={() => setUseYiKey(!useYiKey)}>
          {useYiKey ? '手动填写' : '使用意心 Ai 密钥'}
        </button>
      </div>
    </div>
  </>;
}

