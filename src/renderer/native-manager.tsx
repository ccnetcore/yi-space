import { useEffect, useState, type ReactNode } from 'react';
import {
  Cable,
  ChevronRight,
  FileText,
  FolderOpen,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import type { Capability } from '../shared/capabilities';
import { engineIds, workEngines, type WorkEngine } from '../shared/work-engines';
import type { TerminalProject } from '../shared/workbench';
import { EngineMark } from './codex-mark';
import { Modal } from './ui';
import { PluginSwitch } from './plugin-switch';
import './capabilities.css';

interface DetailState {
  item: Capability;
  text: string;
  draft: string;
  editing: boolean;
  loading: boolean;
  testTools?: string[];
}

function shortPath(path?: string) {
  if (!path) return '';
  const parts = path.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return path;
  return '…/' + parts.slice(-2).join('/');
}

export function NativeManager({
  kind,
  projects,
  leadingItems,
}: {
  kind: 'skill' | 'mcp';
  projects: TerminalProject[];
  leadingItems?: ReactNode;
}) {
  const [engine, setEngine] = useState<WorkEngine>('codex');
  const [projectId, setProject] = useState('');
  const [query, setQuery] = useState('');
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ items: Capability[]; path: string }>();
  const [addEditor, setAddEditor] = useState<{ json: string }>();
  const [detail, setDetail] = useState<DetailState>();
  const scope = { kind, engine, projectId: projectId || undefined };
  const skill = kind === 'skill';

  useEffect(() => {
    setDetail(undefined);
    setAddEditor(undefined);
  }, [kind, engine, projectId]);

  useEffect(() => {
    let live = true;
    setError('');
    setResult(undefined);
    void window.yispace
      .call<{
        items: Capability[];
        path: string;
      }>('capability.manage', { kind, engine, projectId: projectId || undefined })
      .then(
        (data) => {
          if (live) setResult(data);
        },
        (reason) => {
          if (live) setError(String(reason));
        },
      );
    return () => {
      live = false;
    };
  }, [kind, engine, projectId, revision]);

  // Keep detail item metadata synced after refreshes (e.g. toggling enable/disable or saving).
  const activeItem =
    detail &&
    (result?.items.find((entry) => entry.id === detail.item.id) ??
      result?.items.find((entry) => entry.name === detail.item.name) ??
      detail.item);

  async function openDetail(item: Capability) {
    setError('');
    setDetail({ item, text: '', draft: '', editing: false, loading: true });
    try {
      const data = await window.yispace.call<string>('capability.read', { ...scope, id: item.id });
      const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
      setDetail((current) =>
        current && current.item.id === item.id ? { ...current, text, draft: text, loading: false } : current,
      );
    } catch (reason) {
      setError(String(reason));
      setDetail((current) => (current && current.item.id === item.id ? { ...current, loading: false } : current));
    }
  }

  async function run(
    action: string,
    item?: Capability,
    options?: { target?: WorkEngine; json?: string; content?: string },
  ) {
    setBusy(true);
    setError('');
    try {
      const data = await window.yispace.call('capability.' + action, {
        ...scope,
        id: item?.id,
        target: options?.target,
        json: options?.json,
        content: options?.content,
        enabled: action === 'toggle' ? !item?.enabled : undefined,
      });
      if (action === 'test' && Array.isArray(data)) {
        setDetail((current) => (current ? { ...current, testTools: data.map(String) } : current));
      } else if (action === 'remove') {
        setDetail(undefined);
        refresh((value) => value + 1);
      } else if (action === 'save' && !item) {
        setAddEditor(undefined);
        refresh((value) => value + 1);
      } else if (action === 'save' && item) {
        const nextText = skill ? (options?.content ?? '') : (options?.json ?? '');
        setDetail((current) =>
          current ? { ...current, text: nextText, draft: nextText, editing: false, testTools: undefined } : current,
        );
        refresh((value) => value + 1);
      } else if (action !== 'open') {
        refresh((value) => value + 1);
      }
      return data;
    } catch (reason) {
      setError(String(reason));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  const visible = result?.items.filter((item) =>
    `${item.name} ${item.description}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const scopeLabel = projectId
    ? `项目 · ${projects.find((p) => p.id === projectId)?.name ?? ''}`
    : '全局';

  return (
    <div className="native-manager">
      <div className="native-toolbar">
        <div className="native-toolbar-top">
          <div className="cap-tabs">
            {engineIds.map((key) => (
              <button disabled={busy} key={key} aria-pressed={key === engine} onClick={() => setEngine(key)}>
                <EngineMark engine={key} size={16} />
                {workEngines[key].name}
              </button>
            ))}
          </div>
          <select
            aria-label="安装范围"
            value={projectId}
            onChange={(event) => setProject(event.target.value)}
            disabled={busy}
          >
            <option value="">全局</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                项目 · {project.name}
              </option>
            ))}
          </select>
        </div>
        <div className="native-toolbar-actions">
          <label className="native-search">
            <Search size={15} />
            <input
              placeholder={skill ? '搜索技能名称或描述' : '搜索 MCP 服务'}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button type="button" title="刷新" disabled={busy} onClick={() => refresh((value) => value + 1)}>
            <RefreshCw size={15} />
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || !result}
            onClick={() => (skill ? void run('import') : setAddEditor({ json: '' }))}
          >
            <Plus size={15} />
            {skill ? '导入技能' : '添加 MCP'}
          </button>
        </div>
        {result?.path && <small className="native-path">{result.path}</small>}
      </div>

      {error && !addEditor && !detail && <p role="alert">{error}</p>}

      {visible?.length === 0 && (
        <p className="native-empty">
          {query
            ? '没有匹配项'
            : skill
              ? '此范围内没有技能。导入包含 SKILL.md 的文件夹即可安装。'
              : '此范围内没有 MCP 服务。添加配置后请重新加载原生会话。'}
        </p>
      )}

      {!!visible?.length && (
        <div className="native-grid">
          {leadingItems}
          {visible.map((item) => {
            const disabled = item.enabled === false;
            const statusText = disabled
              ? '已关闭'
              : (item.unavailable ?? (skill ? '已安装' : '已配置'));
            const statusTone =
              item.unavailable && !disabled ? 'warn' : disabled ? 'muted' : 'ok';
            return (
              <article
                key={item.id}
                aria-label={item.name}
                className={`native-entry${disabled ? ' is-disabled' : ''}`}
                onClick={() => void openDetail(item)}
              >
                <div className="native-card-head">
                  <span className="native-card-icon" aria-hidden="true">
                    {skill ? <FileText size={17} /> : <Cable size={17} />}
                  </span>
                  <div className="native-card-title">
                    <strong>{item.name}</strong>
                    <span className={`native-badge ${statusTone}`}>{statusText}</span>
                  </div>
                  <div className="native-card-switch" onClick={(event) => event.stopPropagation()}>
                    <PluginSwitch
                      label={'启用' + item.name}
                      checked={!disabled}
                      disabled={busy}
                      onChange={() => void run('toggle', item)}
                    >
                      {disabled ? '关' : '开'}
                    </PluginSwitch>
                  </div>
                </div>
                <p className="native-card-desc">
                  {item.description || (skill ? '点击查看或编辑 SKILL.md 说明' : '点击查看或编辑 MCP 配置')}
                </p>
                <div className="native-card-footer">
                  <small title={item.path}>{shortPath(item.path) || scopeLabel}</small>
                  <button
                    type="button"
                    className="native-detail-cue"
                    onClick={(event) => {
                      event.stopPropagation();
                      void openDetail(item);
                    }}
                  >
                    详情
                    <ChevronRight size={13} aria-hidden="true" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {!visible?.length && leadingItems && <div className="native-grid">{leadingItems}</div>}

      {detail && activeItem && (
        <Modal
          wide
          title={`${activeItem.name} · ${skill ? 'Skill 详情' : 'MCP 详情'}`}
          onClose={() => {
            setDetail(undefined);
            setError('');
          }}
        >
          <div className="form-content native-detail">
            <div className="native-detail-meta">
              <div className="native-detail-badges">
                <span className="native-meta-chip">
                  <EngineMark engine={engine} size={14} />
                  {workEngines[engine].name}
                </span>
                <span className="native-meta-chip">{scopeLabel}</span>
                {activeItem.unavailable && activeItem.enabled !== false && (
                  <span className="native-badge warn">{activeItem.unavailable}</span>
                )}
              </div>
              <PluginSwitch
                label={'启用' + activeItem.name}
                checked={activeItem.enabled !== false}
                disabled={busy}
                onChange={() => void run('toggle', activeItem)}
              >
                {activeItem.enabled === false ? '已关闭' : '已开启'}
              </PluginSwitch>
            </div>

            {activeItem.path && (
              <div className="native-detail-path">
                <small title={activeItem.path}>{activeItem.path}</small>
                <button type="button" disabled={busy} onClick={() => void run('open', activeItem)}>
                  <FolderOpen size={14} />
                  打开目录
                </button>
              </div>
            )}

            <div className="native-detail-actions">
              {!detail.editing && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy || detail.loading || activeItem.enabled === false}
                  onClick={() => {
                    setError('');
                    setDetail((current) => (current ? { ...current, editing: true, draft: current.text } : current));
                  }}
                >
                  <Pencil size={14} />
                  {skill ? '编辑技能' : '编辑配置'}
                </button>
              )}
              {!skill && (
                <button
                  type="button"
                disabled={busy || !!activeItem.unavailable || activeItem.enabled === false}
                  onClick={() => void run('test', activeItem)}
                >
                  <PlugZap size={14} />
                  测试连接
                </button>
              )}
              <select
                aria-label={'复制 ' + activeItem.name + ' 到'}
                value=""
                  disabled={busy || !!activeItem.unavailable || activeItem.enabled === false}
                onChange={(event) => void run('copy', activeItem, { target: event.target.value as WorkEngine })}
              >
                <option value="" disabled>
                  复制到…
                </option>
                {engineIds
                  .filter((key) => key !== engine)
                  .map((key) => (
                    <option key={key} value={key}>
                      {workEngines[key].name}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                className="danger native-detail-remove"
                disabled={busy}
                onClick={() => void run('remove', activeItem)}
              >
                <Trash2 size={14} />
                {skill ? '卸载' : '移除'}
              </button>
            </div>

            {detail.testTools && (
              <div className="native-test-result" role="status">
                <strong>连接成功 · 可用工具 ({detail.testTools.length})</strong>
                {detail.testTools.length > 0 && <pre>{detail.testTools.join('\n')}</pre>}
              </div>
            )}

            {error && <p role="alert">{error}</p>}

            <div className="native-detail-body">
              <div className="native-detail-section-head">
                <span>{skill ? 'SKILL.md 说明' : 'MCP 配置（JSON）'}</span>
                {detail.editing && (
                  <small>
                    {skill
                      ? '可直接编辑 SKILL.md 内容并保存'
                      : '支持 stdio（command、args、env）或 HTTP（url、headers），编辑时请保持原服务名'}
                  </small>
                )}
              </div>
              {detail.loading ? (
                <p className="native-detail-loading">正在读取详情…</p>
              ) : detail.editing ? (
                <div className="native-editor">
                  <textarea
                    aria-label={skill ? '技能说明（SKILL.md）' : 'MCP JSON'}
                    spellCheck={false}
                    value={detail.draft}
                    onChange={(event) =>
                      setDetail((current) => (current ? { ...current, draft: event.target.value } : current))
                    }
                  />
                  <div className="native-editor-footer">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setError('');
                        setDetail((current) =>
                          current ? { ...current, editing: false, draft: current.text } : current,
                        );
                      }}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !detail.draft.trim()}
                      onClick={() =>
                        void run(
                          'save',
                          activeItem,
                          skill ? { content: detail.draft } : { json: detail.draft },
                        )
                      }
                    >
                      {skill ? '保存修改' : '保存配置'}
                    </button>
                  </div>
                </div>
              ) : (
                <pre className="native-preview">{detail.text || '（内容为空）'}</pre>
              )}
            </div>
          </div>
        </Modal>
      )}

      {addEditor && (
        <Modal
          title="添加 MCP"
          onClose={() => {
            setAddEditor(undefined);
            setError('');
          }}
        >
          <div className="form-content native-editor">
            <small>
              {workEngines[engine].name} · {result?.path}
            </small>
            <p>粘贴 MCP JSON，支持 stdio（command、args、env）或 HTTP（url、headers）。</p>
            <textarea
              aria-label="MCP JSON"
              spellCheck={false}
              placeholder={'{ "mcpServers": { "demo": { "url": "https://example.com/mcp" } } }'}
              value={addEditor.json}
              onChange={(event) => setAddEditor({ json: event.target.value })}
            />
            {error && <p role="alert">{error}</p>}
            <div className="native-editor-footer">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setAddEditor(undefined);
                  setError('');
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy || !addEditor.json.trim()}
                onClick={() => void run('save', undefined, { json: addEditor.json })}
              >
                保存配置
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
