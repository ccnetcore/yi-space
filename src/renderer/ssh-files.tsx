import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  ArrowUp,
  ArrowRight,
  Archive,
  ArchiveRestore,
  Check,
  ChevronRight,
  Copy,
  Download,
  FilePenLine,
  Files,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  FolderUp,
  Info,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { SshEntry, SshFileRequest, SshFileResult, SshFileStat, SshListing, SshText } from '../shared/ssh-files';
import { fileSize } from './file-card';
import { SshFileProperties } from './ssh-file-properties';
import { SshMonitor } from './ssh-monitor';
import { IconButton, Modal } from './ui';
import { WorkspaceFileIcon } from './workspace-file-icon';
import './ssh-files.css';

const labels = {
  create: '新建文件',
  mkdir: '新建文件夹',
  rename: '重命名或移动',
  copy: '复制到',
  compress: '压缩',
  extract: '解压到',
  delete: '删除',
  write: '编辑文件',
};
type Edit = { action: keyof typeof labels; path: string; value: string; revision?: string };
type Operation = Omit<SshFileRequest, 'id'>;
type SshPanelTab = 'files' | 'monitor';
const archive = /\.(zip|tar\.gz|tgz|tar)$/i;
const joinPath = (base: string, name: string) => (base === '/' ? '' : base) + '/' + name;
const parent = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';

export function SshFiles({
  id,
  width,
  visible = true,
  offline = false,
}: {
  id: string;
  width: number;
  visible?: boolean;
  offline?: boolean;
}) {
  const [tab, setTab] = useState<SshPanelTab>('files');
  const [monitorRefresh, setMonitorRefresh] = useState(0);
  const [listing, setListing] = useState<SshListing>({ path: '/', entries: [] });
  const [address, setAddress] = useState('/');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [drop, setDrop] = useState('');
  const [menu, setMenu] = useState<{ entry: SshEntry; left: number; top: number }>();
  const [edit, setEdit] = useState<Edit>();
  const [properties, setProperties] = useState<SshFileStat>();
  const [install, setInstall] = useState<SshFileResult>();
  const menuRef = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const listingId = useRef('');
  const { path, entries } = listing;
  const shown = query
    ? entries.filter((item) => item.name.toLowerCase().includes(query.toLowerCase()))
    : entries;
  const call = <T,>(op: Operation) => window.yispace.call<T>('ssh.files', { id, ...op });

  async function load(next: string) {
    if (!next.startsWith('/')) throw new Error('请输入以 / 开头的服务器绝对路径');
    const parts: string[] = [];
    for (const part of next.split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    const result = await call<SshListing>({ action: 'list', path: '/' + parts.join('/') });
    result.entries.sort(
      (first, second) =>
        Number(second.directory) - Number(first.directory) ||
        first.name.localeCompare(second.name, undefined, { numeric: true }),
    );
    if (result.path !== path) {
      setQuery('');
      scroll.current?.scrollTo(0, 0);
    }
    listingId.current = crypto.randomUUID();
    setListing(result);
    setAddress(result.path);
  }
  async function run(label: string, task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setMenu(undefined);
    setError('');
    setNotice('');
    setBusy(label);
    try {
      await task();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      lock.current = false;
      setBusy('');
    }
  }
  const go = (next: string) => void run('读取目录…', () => load(next));
  useEffect(() => {
    go('/');
  }, [id]);
  useLayoutEffect(() => {
    const popover = menuRef.current;
    if (!menu || !popover) return;
    popover.showPopover();
    popover.style.top = Math.max(6, Math.min(menu.top, innerHeight - popover.offsetHeight - 8)) + 'px';
    popover.querySelector('button')?.focus();
  }, [menu]);
  function open(entry: SshEntry) {
    const target = joinPath(path, entry.name);
    if (entry.directory) return go(target);
    void run('读取文件…', async () => {
      const result = await call<SshText>({ action: 'read', path: target });
      setEdit({ action: 'write', path: target, value: result.text, revision: result.revision });
    });
  }
  function openProperties(target: string) {
    void run('读取属性…', async () => {
      const stat = await call<SshFileStat>({ action: 'stat', path: target });
      setProperties(stat);
    });
  }
  function prompt(action: Edit['action'], entry?: SshEntry) {
    const name = entry?.name ?? '';
    let initial =
      action === 'compress'
        ? name + '.tar.gz'
        : action === 'extract'
          ? name.replace(archive, '')
          : action === 'copy'
            ? name + '.copy'
            : name;
    if (action === 'extract' && entries.some((item) => item.name === initial)) initial += '-解压';
    setError('');
    setMenu(undefined);
    setEdit({ action, path: entry ? joinPath(path, name) : path, value: initial });
  }
  async function apply(op: Operation, label: string) {
    await run(label, async () => {
      const result = await call<SshFileResult>(op);
      setEdit(undefined);
      if (result.install !== undefined) {
        setInstall(result);
        return;
      }
      if (result.notice) setNotice(result.notice);
      if (!['drag', 'download'].includes(op.action)) await load(path);
    });
  }
  function submit(change: Edit) {
    const { action, path: source, value, revision } = change;
    if (action === 'write') return apply({ action, path: source, revision, text: value }, '保存中…');
    if (action === 'delete') return apply({ action, path: source }, '删除中…');
    if (
      !value.trim() ||
      value.split('/').some((part) => part === '..' || part === '.') ||
      /[\r\n\0]/.test(value)
    ) {
      setError('请输入有效名称或绝对路径');
      return;
    }
    const destination = value.startsWith('/') ? value : joinPath(path, value);
    return apply(
      action === 'create' || action === 'mkdir'
        ? { action, path: destination }
        : { action, path: source, destination },
      labels[action] + '中…',
    );
  }
  function showMenu(event: React.MouseEvent, entry: SshEntry) {
    event.preventDefault();
    if (!busy) setMenu({ entry, left: Math.min(event.clientX, innerWidth - 196), top: event.clientY });
  }
  function upload(directory: boolean) {
    void apply({ action: 'upload', path, directory }, '检查并上传…');
  }
  const menuPath = menu ? joinPath(path, menu.entry.name) : '';
  const closeEdit = () => {
    if (!busy) {
      setEdit(undefined);
      setError('');
    }
  };
  const dropTarget = (event: React.DragEvent) =>
    (event.target as HTMLElement).closest<HTMLElement>('[data-ssh-folder]')?.dataset.sshFolder || path;
  return (
    <aside
      className={'terminal-tree ssh-files' + (tab === 'files' && drop ? ' is-dropping' : '')}
      style={{ width }}
      aria-label="SSH 文件管理"
      onDragOver={(event) => {
        if (tab !== 'files' || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
        if (!busy) setDrop(dropTarget(event));
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
          setDrop('');
      }}
      onDrop={(event) => {
        if (tab !== 'files') return;
        event.preventDefault();
        event.stopPropagation();
        setDrop('');
        const paths = Array.from(event.dataTransfer.files, (file) => window.yispace.filePath(file));
        if (!paths.length || paths.some((item) => !item)) {
          setError('请从本机文件管理器拖入文件或文件夹');
          return;
        }
        void apply({ action: 'upload', path: dropTarget(event), paths }, '检查并上传…');
      }}
    >
      <header>
        <div className="terminal-file-tabs" role="tablist" aria-label="SSH 面板">
          {(
            [
              ['files', '文件', Files],
              ['monitor', '监控', Activity],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              role="tab"
              title={label}
              aria-label={label}
              aria-selected={tab === key}
              onClick={() => {
                setMenu(undefined);
                setDrop('');
                setTab(key);
              }}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          ))}
        </div>
        {tab === 'files' ? (
          <div className="ssh-tools">
            <IconButton title="新建文件" disabled={!!busy} onClick={() => prompt('create')}>
              <FilePlus2 size={15} />
            </IconButton>
            <IconButton title="新建文件夹" disabled={!!busy} onClick={() => prompt('mkdir')}>
              <FolderPlus size={15} />
            </IconButton>
            <IconButton title="上传文件" disabled={!!busy} onClick={() => upload(false)}>
              <Upload size={15} />
            </IconButton>
            <IconButton title="上传文件夹" disabled={!!busy} onClick={() => upload(true)}>
              <FolderUp size={15} />
            </IconButton>
            <IconButton title="刷新目录" disabled={!!busy} onClick={() => go(path)}>
              <RefreshCw size={14} />
            </IconButton>
          </div>
        ) : (
          <div className="ssh-tools">
            <IconButton
              title="刷新监控"
              disabled={offline}
              onClick={() => setMonitorRefresh((value) => value + 1)}
            >
              <RefreshCw size={14} />
            </IconButton>
          </div>
        )}
      </header>
      {tab === 'monitor' ? (
        visible ? (
          <SshMonitor id={id} offline={offline} refreshToken={monitorRefresh} />
        ) : null
      ) : (
        <>
          <form
            className="ssh-address"
            onSubmit={(event) => {
              event.preventDefault();
              go(address);
            }}
          >
            <IconButton title="上级目录" disabled={!!busy || path === '/'} onClick={() => go(parent(path))}>
              <ArrowUp size={14} />
            </IconButton>
            <label className="workspace-search">
              <input
                aria-label="远程目录"
                value={address}
                onFocus={(event) => event.target.select()}
                onChange={(event) => setAddress(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setAddress(path);
                }}
              />
              <button type="submit" disabled={!!busy} title="前往目录" aria-label="前往目录">
                <ArrowRight size={14} />
              </button>
            </label>
          </form>
          <label className="workspace-search">
            <Search />
            <input
              type="search"
              aria-label="筛选当前目录"
              placeholder="筛选当前目录"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {error && !edit && (
            <div className="ssh-file-error" role="alert">
              {error}
              <IconButton title="关闭提示" onClick={() => setError('')}>
                <X size={13} />
              </IconButton>
            </div>
          )}
          <div className="tree-scroll" ref={scroll} aria-busy={!!busy}>
            {shown.map((entry) => {
              const full = joinPath(path, entry.name);
              return (
                <div
                  key={full}
                  className={'ssh-file-row' + (drop === full ? ' drop-target' : '')}
                  data-ssh-folder={entry.directory ? full : undefined}
                  onContextMenu={(event) => showMenu(event, entry)}
                >
                  <button
                    className="tree-entry"
                    disabled={!!busy}
                    title={`${full}\n${entry.directory ? '文件夹' : fileSize(entry.size)} · ${new Date(entry.modified).toLocaleString()}`}
                    draggable={!entry.link && !busy}
                    onDragStart={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      void apply(
                        { action: 'drag', path: full, directory: entry.directory, listingId: listingId.current },
                        '准备拖出，请按住鼠标…',
                      );
                    }}
                    onClick={() => open(entry)}
                  >
                    {entry.directory ? <ChevronRight size={12} /> : <span className="tree-spacer" />}
                    <WorkspaceFileIcon entry={entry} />
                    <span>
                      {entry.name}
                      {entry.link ? ' ↗' : ''}
                    </span>
                  </button>
                  {!entry.directory && <small>{fileSize(entry.size)}</small>}
                  <button
                    className="ssh-more"
                    title="更多操作"
                    aria-label={entry.name + ' 更多操作'}
                    onClick={(event) => showMenu(event, entry)}
                  >
                    <MoreHorizontal size={15} />
                  </button>
                </div>
              );
            })}
            {!busy && !shown.length && !error && (
              <small className="muted">{query ? '未找到匹配项' : '空文件夹'}</small>
            )}
          </div>
          <div className="ssh-file-status" role="status" title={drop || notice || busy || path}>
            {busy ? (
              <LoaderCircle className="spin" size={13} />
            ) : drop ? (
              <Upload size={13} />
            ) : notice ? (
              <Check size={13} />
            ) : null}
            <span>{busy || (drop ? '上传到 ' + drop : notice) || `${shown.length} 项 · 拖入上传，拖出下载`}</span>
          </div>
        </>
      )}
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            popover="auto"
            role="menu"
            aria-label="SSH 文件操作"
            className="terminal-context-menu tree-context-menu"
            style={{ left: menu.left, top: menu.top }}
            onToggle={(event) => {
              if (event.newState === 'closed') setMenu(undefined);
            }}
          >
            <button onClick={() => open(menu.entry)}>
              {menu.entry.directory ? <FolderOpen size={15} /> : <FilePenLine size={15} />}
              {menu.entry.directory ? '打开文件夹' : '查看 / 编辑'}
            </button>
            <button
              onClick={() =>
                void apply({ action: 'download', path: menuPath, directory: menu.entry.directory }, '下载中…')
              }
            >
              <Download size={15} />
              下载到本机
            </button>
            <button onClick={() => prompt('rename', menu.entry)}>
              <Pencil size={15} />
              重命名或移动
            </button>
            <button onClick={() => prompt('copy', menu.entry)}>
              <Copy size={15} />
              复制到…
            </button>
            <button
              onClick={() => {
                void run('复制中…', async () => {
                  await window.yispace.call('clipboard.write', menuPath);
                  setNotice('已复制路径');
                });
              }}
            >
              <Copy size={15} />
              复制路径
            </button>
            <button onClick={() => prompt('compress', menu.entry)}>
              <Archive size={15} />
              压缩…
            </button>
            {!menu.entry.directory && archive.test(menu.entry.name) && (
              <button onClick={() => prompt('extract', menu.entry)}>
                <ArchiveRestore size={15} />
                解压到…
              </button>
            )}
            <button onClick={() => openProperties(menuPath)}>
              <Info size={15} />
              属性
            </button>
            <button className="danger" onClick={() => prompt('delete', menu.entry)}>
              <Trash2 size={15} />
              删除
            </button>
          </div>,
          document.body,
        )}
      {properties && (
        <SshFileProperties
          stat={properties}
          call={call}
          onClose={() => setProperties(undefined)}
          onUpdated={(next) => {
            setProperties(next);
            setNotice(`已更新权限为 ${next.octal}`);
            void load(path).catch(() => {});
          }}
        />
      )}
      {edit &&
        createPortal(
          <Modal title={labels[edit.action]} wide={edit.action === 'write'} onClose={closeEdit}>
            <form
              className="workbench-form ssh-file-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submit(edit);
              }}
            >
              <small>{edit.path}</small>
              {edit.action === 'delete' ? (
                <p>将永久删除此项目及其全部内容，无法撤销。</p>
              ) : edit.action === 'write' ? (
                <textarea
                  autoFocus
                  spellCheck={false}
                  aria-label="文件内容"
                  value={edit.value}
                  onChange={(event) => setEdit({ ...edit, value: event.target.value })}
                />
              ) : (
                <label>
                  {edit.action === 'compress' ? '压缩包名' : '名称或绝对路径'}
                  <input
                    autoFocus
                    required
                    onFocus={(event) => event.target.select()}
                    value={edit.value}
                    onChange={(event) => setEdit({ ...edit, value: event.target.value })}
                  />
                </label>
              )}
              {edit.action === 'compress' && (
                <div className="ssh-archive-formats" role="group" aria-label="压缩格式">
                  {['.tar.gz', '.zip', '.tar'].map((suffix) => (
                    <button
                      type="button"
                      key={suffix}
                      aria-pressed={edit.value.toLowerCase().endsWith(suffix)}
                      onClick={() => setEdit({ ...edit, value: edit.value.replace(archive, '') + suffix })}
                    >
                      {suffix}
                    </button>
                  ))}
                </div>
              )}
              {error && <p role="alert">{error}</p>}
              <div className="button-row">
                <button type="button" disabled={!!busy} onClick={closeEdit}>
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!!busy}
                  className={edit.action === 'delete' ? 'danger' : 'primary'}
                >
                  {busy ||
                    (edit.action === 'delete' ? '确认删除' : edit.action === 'write' ? '保存' : '确定')}
                </button>
              </div>
            </form>
          </Modal>,
          document.body,
        )}
      {install &&
        createPortal(
          <Modal title="需要安装服务器命令" onClose={() => setInstall(undefined)}>
            <div className="workbench-form">
              <p>{install.notice}</p>
              {install.install && <code className="ssh-install-command">{install.install}</code>}
              <div className="button-row">
                <button onClick={() => setInstall(undefined)}>关闭</button>
                {install.install && (
                  <button
                    className="primary"
                    onClick={() => {
                      void run('复制中…', async () => {
                        await window.yispace.call('clipboard.write', install.install);
                        setNotice('已复制，请在服务器终端执行安装命令');
                      });
                      setInstall(undefined);
                    }}
                  >
                    复制安装命令
                  </button>
                )}
              </div>
            </div>
          </Modal>,
          document.body,
        )}
    </aside>
  );
}