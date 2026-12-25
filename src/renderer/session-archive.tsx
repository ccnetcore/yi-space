import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Folder, Trash2 } from 'lucide-react';
import type { Conversation, Snapshot } from '../shared/types';
import type { TerminalRecord } from '../shared/workbench';
import { workEngines } from '../shared/work-engines';
import { ConversationAvatar } from './conversation-avatar';
import { Modal, type Act } from './ui';

type Session = Conversation | TerminalRecord;

export function sessionCheckboxes(selected: string[], setSelected: (ids: string[]) => void, busy: boolean) {
  const chosen = new Set(selected);
  return (rows: Session[], label: string) => {
    const count = rows.filter((row) => chosen.has(row.id)).length;
    return (
      <input
        type="checkbox"
        aria-label={label}
        disabled={busy || !rows.length}
        ref={(input) => {
          if (input) input.indeterminate = count > 0 && count < rows.length;
        }}
        checked={!!rows.length && count === rows.length}
        onChange={(event) => {
          const next = new Set(chosen);
          for (const row of rows) {
            if (event.target.checked) next.add(row.id);
            else next.delete(row.id);
          }
          setSelected([...next]);
        }}
      />
    );
  };
}

function SessionList({
  state,
  items,
  archived,
  selected,
  setSelected,
  busy,
}: {
  state: Snapshot;
  items: Session[];
  archived: boolean;
  selected: string[];
  setSelected: (ids: string[]) => void;
  busy: boolean;
}) {
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const projects = new Map(state.terminalProjects.map((project) => [project.id, project.name]));
  const messageCounts = new Map<string, number>();
  if (archived && items.length && 'members' in items[0]) {
    for (const { conversationId } of state.messages) {
      messageCounts.set(conversationId, (messageCounts.get(conversationId) ?? 0) + 1);
    }
  }
  const groups = new Map<string, { name: string; rows: Session[] }>();
  const visible: Session[] = [];
  for (const item of items) {
    const key = 'engine' in item ? (item.projectId ?? 'unassigned') : '';
    const name = key ? (projects.get(key) ?? '未分组项目') : '';
    if (search && ![name, item.name].some((value) => value.toLowerCase().includes(search))) continue;
    const group = groups.get(key) ?? { name, rows: [] };
    group.rows.push(item);
    groups.set(key, group);
    visible.push(item);
  }
  const checkbox = sessionCheckboxes(selected, setSelected, busy);
  const placeholder = archived ? '搜索归档会话' : '搜索会话';
  return (
    <>
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        disabled={busy}
      />
      <label className="archive-select-all">
        {checkbox(visible, '全选当前列表')}
        {search ? '全选搜索结果' : '全选'}
        <small>已选择 {selected.length} 个</small>
      </label>
      <div className="archive-list">
        {[...groups].map(([key, group]) => (
          <div key={key} className={key ? 'archive-project-group' : undefined}>
            {key && (
              <label className="archive-group-head">
                {checkbox(group.rows, '全选项目 ' + group.name)}
                <Folder size={15} />
                <strong>{group.name}</strong>
                <small>{group.rows.length}</small>
              </label>
            )}
            {group.rows.map((item) => (
              <label className="archive-row" key={item.id}>
                {checkbox([item], (archived ? '选择归档会话 ' : '选择会话 ') + item.name)}
                {'members' in item && (
                  <ConversationAvatar
                    conversation={item}
                    agents={state.agents}
                    userAvatar={state.settings.userProfile?.avatar}
                    size={32}
                  />
                )}
                <span>
                  <strong title={item.name}>{item.name}</strong>
                  <small>
                    {archived && 'members' in item && (messageCounts.get(item.id) ?? 0) + ' 条消息 · '}
                    {'engine' in item &&
                      (item.mode === 'acp' ? '桌面端' : '终端') +
                        ' · ' +
                        workEngines[item.engine].name +
                        ' · '}
                    {archived
                      ? new Date(item.archivedAt!).toLocaleString() + ' 归档'
                      : new Date(item.updatedAt).toLocaleString()}
                  </small>
                </span>
              </label>
            ))}
          </div>
        ))}
        {!visible.length && (
          <p className="muted">{search ? '没有匹配的会话' : archived ? '暂无归档会话' : '暂无可归档会话'}</p>
        )}
      </div>
    </>
  );
}

export function BatchArchive({
  state,
  items,
  initial,
  onClose,
  onArchive,
  warning,
}: {
  state: Snapshot;
  items: Session[];
  initial: string;
  onClose: () => void;
  onArchive: (ids: string[]) => Promise<unknown>;
  warning: (ids: string[]) => ReactNode;
}) {
  const [selected, setSelected] = useState([initial]);
  const [busy, setBusy] = useState(false);
  const active = new Set(items.map((item) => item.id));
  const ids = selected.filter((id) => active.has(id));
  return createPortal(
    <Modal
      title="批量归档"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="archive-picker">
        <SessionList
          state={state}
          items={items.slice().sort((left, right) => right.updatedAt - left.updatedAt)}
          archived={false}
          selected={ids}
          setSelected={setSelected}
          busy={busy}
        />
        {warning(ids)}
        <small>归档后可在设置 → 数据管理 → 归档数据中恢复。</small>
        {ids.length > 500 && <p>一次最多归档 500 个会话</p>}
        <div className="archive-actions">
          <button disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            className="primary"
            disabled={busy || !ids.length || ids.length > 500}
            onClick={async () => {
              setBusy(true);
              try {
                if (await onArchive(ids)) onClose();
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? '归档中…' : '归档所选会话'}
          </button>
        </div>
      </div>
    </Modal>,
    document.body,
  );
}

export function ArchivedConversations({ state, act }: { state: Snapshot; act: Act }) {
  const [terminal, setTerminal] = useState(false);
  const chats = state.conversations.filter((item) => item.archivedAt);
  const terminals = state.terminals.filter((item) => item.archivedAt);
  return (
    <details className="archive-data">
      <summary>
        归档数据 <span>{chats.length + terminals.length} 个会话</span>
      </summary>
      <div className="archive-types" role="group" aria-label="归档类型">
        <button aria-pressed={!terminal} onClick={() => setTerminal(false)}>
          聊天 <small>{chats.length}</small>
        </button>
        <button aria-pressed={terminal} onClick={() => setTerminal(true)}>
          终端与桌面端 <small>{terminals.length}</small>
        </button>
      </div>
      <ArchiveManager
        key={String(terminal)}
        terminal={terminal}
        state={state}
        act={act}
        items={(terminal ? terminals : chats).sort(
          (left, right) => right.archivedAt! - left.archivedAt! || right.updatedAt - left.updatedAt,
        )}
      />
    </details>
  );
}

function ArchiveManager({
  state,
  act,
  items,
  terminal,
}: {
  state: Snapshot;
  act: Act;
  items: Session[];
  terminal: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<Session[]>();
  const [notice, setNotice] = useState('');
  const chosen = new Set(selected);
  const selection = items.filter((item) => chosen.has(item.id));
  const ids = selection.map((item) => item.id);
  const disabled = busy || !ids.length || ids.length > 500;
  async function submit(remove: boolean) {
    setBusy(true);
    setNotice('');
    try {
      const targets = remove ? deleting!.map((item) => item.id) : ids;
      const result = remove
        ? await act(terminal ? 'terminal.deleteArchived' : 'conversation.deleteArchived', targets)
        : terminal
          ? await act('terminal.restore', { ids: targets, open: false })
          : await act('conversation.restoreBatch', targets);
      if (result) {
        setSelected([]);
        setDeleting(undefined);
        setNotice('已' + (remove ? '删除' : '恢复') + ' ' + targets.length + ' 个归档会话');
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p className="muted">
        {terminal
          ? '恢复后会话回到原项目，不会自动启动。'
          : '恢复后会话重新显示在聊天列表。归档期间正在执行的任务会继续运行。'}
      </p>
      <SessionList
        state={state}
        items={items}
        archived
        selected={ids}
        setSelected={setSelected}
        busy={busy}
      />
      {ids.length > 500 && <p>一次最多处理 500 个会话</p>}
      <div className="archive-actions">
        <button className="primary" disabled={disabled} onClick={() => void submit(false)}>
          恢复所选会话
        </button>
        <button className="danger" disabled={disabled} onClick={() => setDeleting(selection)}>
          <Trash2 size={15} />
          删除所选会话
        </button>
      </div>
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {deleting && (
        <Modal
          title="删除归档会话？"
          onClose={() => {
            if (!busy) setDeleting(undefined);
          }}
          className="archive-delete-modal"
        >
          <div className="archive-delete-content">
            <p>
              将永久删除这 {deleting.length} 个会话的
              {terminal ? '本地记录、会话历史和保存的凭据' : '消息、任务、执行记录和会话记忆'}
              ，无法在应用中恢复。
            </p>
            <ul>
              {deleting.map((item) => (
                <li key={item.id}>{item.name}</li>
              ))}
            </ul>
            <small>
              {terminal
                ? '工作目录中的文件和工具原生历史会保留。'
                : '附件副本、工作区文件和 Codex 历史文件保留。有任务正在执行时，请先停止任务。'}
            </small>
            <div className="archive-delete-actions">
              <button disabled={busy} onClick={() => setDeleting(undefined)}>
                取消
              </button>
              <button className="danger" disabled={busy} onClick={() => void submit(true)}>
                {busy ? '正在删除…' : '确认删除'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
