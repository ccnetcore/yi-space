import { useEffect, useState } from 'react';
import { Eye, EyeOff, FileCode2, KeyRound, LoaderCircle, SlidersHorizontal } from 'lucide-react';
import { savedCustomModelIds, type ModelOption } from '../shared/model-catalog';
import { BUILTIN_PROVIDER_BASE } from '../shared/provider';
import type { Provider } from '../shared/types';
import { workEngines } from '../shared/work-engines';
import type {
  AcpOption,
  TerminalConfigDocument,
  TerminalConfigFile,
  TerminalConfigName,
  TerminalQuickConfig,
  TerminalRecord,
} from '../shared/workbench';
import { ModelInput } from './model-input';
import { IconButton, Modal, type Act } from './ui';
import './terminal-config.css';

const descriptions: Record<TerminalConfigName, string> = {
  'config.toml': '模型与运行配置',
  'auth.json': '登录与认证配置',
  'settings.json': '模型与运行配置',
  '.claude.json': '首次启动与用户设置',
  '.env': '接口地址、密钥与模型',
};

type QuickData = { config: TerminalQuickConfig; models: AcpOption['choices'] };

export function TerminalConfigPanel({
  terminal,
  provider,
  revision,
  act,
  saved,
}: {
  terminal: TerminalRecord;
  provider: Provider;
  revision: number;
  act: Act;
  saved: () => void;
}) {
  const [files, setFiles] = useState<TerminalConfigFile[]>();
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(false);
  const [document, setDocument] = useState<TerminalConfigDocument>();
  const [quick, setQuick] = useState<QuickData>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    void window.yispace
      .call<TerminalConfigFile[]>('terminal.config.list', terminal.id)
      .then((value) => {
        if (active) setFiles(value);
      })
      .catch((error) => {
        if (active) setError(error.message);
      });
    return () => {
      active = false;
    };
  }, [terminal.id, revision, refresh]);
  const open = async (name?: TerminalConfigName) => {
    setOpening(true);
    try {
      if (name) setDocument(await act('terminal.config.read', { id: terminal.id, name }));
      else {
        void window.yispace.call('provider.models', { baseUrl: BUILTIN_PROVIDER_BASE }).catch(() => {});
        setQuick(await act('terminal.config.quick', terminal.id));
      }
    } finally {
      setOpening(false);
    }
  };
  function afterSave() {
    setDocument(undefined);
    setQuick(undefined);
    setRefresh((value) => value + 1);
    saved();
  }
  const directory = files?.[0]?.path.replace(/[\\/][^\\/]+$/, '');
  return (
    <>
      <p className="terminal-config-location" title={directory}>
        {directory || workEngines[terminal.engine].name + ' 配置目录'}
      </p>
      <small>本机配置，同一工具的会话共用</small>
      <button className="terminal-quick-action" disabled={opening} onClick={() => void open()}>
        <SlidersHorizontal size={15} /> 快捷配置
      </button>
      {error && (
        <p className="workbench-error" role="alert">
          {error}
        </p>
      )}
      <div className="terminal-config-list">
        {files?.map(({ name, path, exists, size }) => (
          <button key={name} onClick={() => void open(name)} disabled={opening} title={path}>
            {name === 'auth.json' || name === '.env' ? <KeyRound size={17} /> : <FileCode2 size={17} />}
            <span>
              <strong>{name}</strong>
              <small>{descriptions[name]}</small>
            </span>
            <small>{!exists ? '未创建' : !size ? '空文件' : '编辑'}</small>
          </button>
        ))}
      </div>
      {quick && (
        <QuickConfig
          terminal={terminal}
          provider={provider}
          initial={quick}
          onClose={() => setQuick(undefined)}
          saved={afterSave}
        />
      )}
      {document && (
        <ConfigEditor
          key={document.path}
          terminalId={terminal.id}
          document={document}
          onClose={() => setDocument(undefined)}
          saved={afterSave}
        />
      )}
    </>
  );
}

function QuickConfig({
  terminal,
  provider,
  initial,
  onClose,
  saved,
}: {
  terminal: TerminalRecord;
  provider: Provider;
  initial: QuickData;
  onClose: () => void;
  saved: () => void;
}) {
  const [baseUrl, setBaseUrl] = useState(initial.config.baseUrl);
  const [apiKey, setApiKey] = useState(initial.config.apiKey);
  const [modelId, setModelId] = useState(initial.config.modelId);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { engine } = terminal;
  const catalog = provider.yxCatalog;
  const official =
    engine === 'codex'
      ? catalog?.models
      : engine === 'claudeCode'
        ? catalog?.messagesModels
        : catalog?.generateContentModels;
  const models = new Map<string, ModelOption>(official?.map((model) => [model.id, model]));
  const custom = engine === 'codex' ? provider.models : savedCustomModelIds(provider);
  for (const id of [...custom, ...(provider.customModels ?? []), initial.config.modelId]) {
    if (id && !models.has(id)) models.set(id, { id, name: id });
  }
  for (const { value, name } of initial.models) {
    if (value !== 'default' && !models.has(value)) models.set(value, { id: value, name });
  }
  const close = () => {
    if (!busy) onClose();
  };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await window.yispace.call('terminal.config.quick.save', {
        id: terminal.id,
        baseUrl,
        apiKey,
        modelId,
        revision: initial.config.revision,
      });
      saved();
    } catch (error) {
      setError(error instanceof Error ? error.message : '保存失败，请重试');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={workEngines[engine].name + ' · 快捷配置'} onClose={close}>
      <form
        className="workbench-form terminal-quick-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label>
          Base URL
          <input
            type="url"
            required
            autoFocus
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </label>
        <label>
          API Key
          <div className="input-action">
            <input
              aria-label="API Key"
              type={visible ? 'text' : 'password'}
              required
              value={apiKey}
              placeholder="填写 API Key"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => setApiKey(event.target.value)}
            />
            <IconButton title={visible ? '隐藏密钥' : '显示密钥'} onClick={() => setVisible(!visible)}>
              {visible ? <EyeOff size={16} /> : <Eye size={16} />}
            </IconButton>
          </div>
        </label>
        <label>
          模型 ID
          <ModelInput
            label="模型 ID"
            models={[...models.values()]}
            value={modelId}
            onChange={setModelId}
            placeholder="搜索或选择模型"
          />
        </label>
        <small>
          {engine === 'claudeCode'
            ? '统一设置全部模型，思考等级设为 high，并跳过首次引导。'
            : engine === 'antigravity'
              ? '使用 Gemini 提供商，YiSpace 启动本地 AGY 时从 .env 加载这三个值。'
              : '使用 Responses 接口，写入 config.toml 和 auth.json。'}
          API Key 将保存在本机配置文件中。
        </small>
        {error && (
          <p className="workbench-error" role="alert">
            {error}
          </p>
        )}
        <div className="terminal-config-actions">
          <span>保存后重启当前会话生效</span>
          <button type="button" onClick={close} disabled={busy}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={busy || !baseUrl.trim() || !apiKey.trim() || !modelId.trim()}
          >
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ConfigEditor({
  terminalId,
  document,
  onClose,
  saved,
}: {
  terminalId: string;
  document: TerminalConfigDocument;
  onClose: () => void;
  saved: () => void;
}) {
  const [content, setContent] = useState(document.content);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmCreate, setConfirmCreate] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dirty = content !== document.content;
  const close = () => {
    if (busy) return;
    if (dirty) setConfirmDiscard(true);
    else onClose();
  };
  const save = async () => {
    if (busy) return;
    if (!document.exists && !confirmCreate) {
      setConfirmCreate(true);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await window.yispace.call('terminal.config.save', {
        id: terminalId,
        name: document.name,
        content,
        revision: document.revision,
        create: confirmCreate,
      });
      saved();
    } catch (error) {
      setError(error instanceof Error ? error.message : '保存失败，请重试');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`编辑 ${document.name}`} onClose={close} wide>
      <div className="terminal-config-editor">
        <div className="terminal-config-editor-info">
          <code title={document.path}>{document.path}</code>
          <span>{dirty ? '未保存' : document.exists ? '已加载' : '未创建'}</span>
        </div>
        <textarea
          aria-label={`${document.name} 内容`}
          value={content}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          wrap="off"
          disabled={busy}
          onChange={(event) => {
            setContent(event.target.value);
            setError('');
          }}
          placeholder={
            document.name.endsWith('.json')
              ? '{\n  \n}'
              : document.name === '.env'
                ? 'GOOGLE_GEMINI_BASE_URL=\nGEMINI_API_KEY=\nGEMINI_MODEL='
                : '# 在这里填写 Codex 配置'
          }
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === 's') {
              event.preventDefault();
              void save();
            }
          }}
        />
        {error && (
          <p className="workbench-error" role="alert">
            {error}
          </p>
        )}
        {confirmDiscard ? (
          <div className="terminal-config-actions">
            <span>有未保存的修改，是否放弃？</span>
            <button onClick={() => setConfirmDiscard(false)}>继续编辑</button>
            <button className="danger" onClick={onClose}>
              放弃修改
            </button>
          </div>
        ) : (
          <div className="terminal-config-actions">
            <span role="status">
              {confirmCreate ? `文件不存在，保存时将自动创建 ${document.name}。` : '保存后重启终端生效'}
            </span>
            <button onClick={close} disabled={busy}>
              取消
            </button>
            <button
              className="primary"
              onClick={() => void save()}
              disabled={busy || (document.exists && !dirty)}
            >
              {busy && <LoaderCircle size={14} className="spin" />}
              {busy ? '保存中…' : confirmCreate ? '创建并保存' : '保存'}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
