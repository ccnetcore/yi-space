import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ListChecks,
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Folder,
  FolderOpen,
  GitFork,
  History,
  Info,
  KeyRound,
  Laptop,
  Settings2,
  PanelsTopLeft,
  Pin,
  Pencil,
  Play,
  ArrowUpToLine,
  ArrowDownToLine,
  Plus,
  LoaderCircle,
  CircleCheck,
  Circle,
  CircleAlert,
  CirclePause,
  CircleStop,
  RotateCcw,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react';
import type { TerminalProcess, TerminalProject, TerminalRecord, WorkMode } from '../shared/workbench';
import { compareListOrder } from '../shared/list-order';
import { listDrag } from './list-drag';
import { IconButton, Modal, type Act } from './ui';
import { engineIds, workEngines, type WorkEngine } from '../shared/work-engines';
import { AcpTag, EngineMark } from './codex-mark';
import { sshAddress, type SshServer } from '../shared/ssh';
import { PowerShellMark, SessionMark, SshAvatarIcon, SshMark } from './ssh-ui';
import { SessionModeIllustration } from './session-mode-preview';
import { useWorktreeDelete, WorktreeTag } from './worktree-tag';
import { useT } from './i18n';
import { sessionCheckboxes } from './session-archive';

export type SessionChoice = WorkMode | 'resume' | 'remote';
type SessionGroupId = 'local' | 'remote';
type LocalLaunchMode = WorkMode | 'resume';

const sessionGroups = [
  {
    id: 'local' as const,
    title: '本地模式',
    icon: Laptop,
    engines: engineIds,
  },
  {
    id: 'remote' as const,
    title: '远程模式',
    icon: Cloud,
    engines: ['antigravity'] as const,
  },
] as const;

const localLaunchOptions = [
  {
    choice: 'acp' as const,
    label: '桌面端',
    caption: 'ACP 桌面对话',
    recommended: true,
    icon: PanelsTopLeft,
  },
  {
    choice: 'terminal' as const,
    label: '终端',
    caption: '原生命令行',
    recommended: false,
    icon: SquareTerminal,
  },
  {
    choice: 'resume' as const,
    label: '旧会话恢复',
    caption: '按会话 ID 接续',
    recommended: false,
    icon: History,
  },
] as const;

const sessionModeDetails: Record<
  SessionChoice,
  {
    title: string;
    badge: string;
    tone: 'switchable' | 'fixed' | 'neutral';
    description: string;
    facts: readonly (readonly [string, string])[];
    icon: typeof PanelsTopLeft;
  }
> = {
  acp: {
    title: '桌面端启动',
    badge: '本地运行 · 可与终端互转',
    tone: 'switchable',
    description: '使用 ACP 协议连接本地 AI 工具，提供结构化桌面对话与变更视图，支持与终端随时互转。',
    facts: [
      ['运行方式', '本地 AI 工具 + ACP 协议连接'],
      ['模式转换', '支持与终端方式随时互转'],
      ['适合场景', '优先推荐，清晰查看回复、工具调用和文件变更'],
    ],
    icon: PanelsTopLeft,
  },
  terminal: {
    title: '终端启动',
    badge: '本地运行 · 可与桌面端互转',
    tone: 'switchable',
    description: '使用本地命令行开启 AI 工具，保留原生终端操作体验与快捷键，支持与桌面端随时互转。',
    facts: [
      ['运行方式', '本机命令行进程'],
      ['模式转换', '支持与桌面端方式随时互转'],
      ['适合场景', '习惯 CLI 原生命令、快捷键与终端输出'],
    ],
    icon: SquareTerminal,
  },
  resume: {
    title: '旧会话恢复',
    badge: '本地历史 · 按会话 ID',
    tone: 'neutral',
    description: '从本地命令行历史恢复已有会话，填写会话 ID 即可接续之前的上下文继续工作。',
    facts: [
      ['运行方式', '以终端方式恢复本地已有会话'],
      ['恢复方式', '点击启动后输入对应的会话 ID'],
      ['模式转换', '恢复后支持随时切换到桌面端继续对话'],
    ],
    icon: History,
  },
  remote: {
    title: '远程模式',
    badge: '远程 API · 不支持转换',
    tone: 'fixed',
    description: '通过远程 ACP api 连接云端 AI 工具，远端推理并在本地目录执行工具，不支持切换终端。',
    facts: [
      ['运行方式', '连接远程 ACP api（需填写地址与密钥）'],
      ['模式转换', '固定桌面对话，不支持转换为终端'],
      ['适合场景', '通过远程 API 使用 Antigravity Cli，无需本机登录 CLI'],
    ],
    icon: Cloud,
  },
};

function engineChoiceLabel(engine: WorkEngine) {
  if (engine === 'codex') return 'Codex Cli';
  if (engine === 'antigravity') return 'Antigravity Cli';
  return workEngines[engine].name;
}

export type SessionMenuTarget = { record: TerminalRecord; x: number; y: number };
export type ShowSessionMenu = (event: React.MouseEvent, record: TerminalRecord) => void;

function ProjectPath({ path }: { path: string }) {
  const middle = Math.ceil(path.length / 2);
  return (
    <div className="project-path" title={path} aria-label={path}>
      <span>{path.slice(0, middle)}</span>
      <span>{path.slice(middle)}</span>
    </div>
  );
}

export function SessionMenu({
  target,
  dismiss,
  select,
}: {
  target: SessionMenuTarget;
  dismiss: () => void;
  select: (action: string) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const requestDeletion = useWorktreeDelete(target.record);
  const t = useT();
  useLayoutEffect(() => {
    const element = menu.current!;
    element.showPopover();
    const rect = element.getBoundingClientRect();
    element.style.top = Math.max(4, Math.min(target.y, innerHeight - rect.height - 4)) + 'px';
    element.style.left = Math.max(4, Math.min(target.x, innerWidth - rect.width - 4)) + 'px';
    element.querySelector('button')?.focus();
  }, [target, !!requestDeletion]);
  const items = [
    ['rename', target.record.remoteEndpoint ? '编辑' : '重命名', Pencil],
    ['restart', '重新启动', RotateCcw],
    ['pin', target.record.pinned ? '取消置顶' : '置顶', Pin],
    ['first', '移动至最上', ArrowUpToLine],
    ['last', '移动至最下', ArrowDownToLine],
    ['close', '关闭', X],
    ['archive', '归档', Archive],
    ['batchArchive', '批量归档', ListChecks],
    ['delete', '删除', Trash2],
  ] as const;
  return createPortal(
    <div
      ref={menu}
      popover="auto"
      role="menu"
      aria-label="会话操作"
      className="project-menu session-menu"
      style={{ left: target.x, top: target.y }}
      onToggle={(e) => {
        if (e.newState === 'closed') dismiss();
      }}
    >
      {items.map(([action, label, Icon]) => (
        <button key={action} role="menuitem" className={action === 'delete' ? 'danger' : undefined} onClick={() => select(action)}>
          <Icon size={15} />
          {label}
        </button>
      ))}
      {requestDeletion && <button role="menuitem" className="danger" onClick={() => {
        dismiss();
        requestDeletion();
      }}><Trash2 size={15} />{t('app.worktree.delete')}</button>}
    </div>,
    document.body,
  );
}

const sessionProgress = {
  starting: [LoaderCircle, '启动中'],
  working: [LoaderCircle, '进行中'],
  blocked: [LoaderCircle, '等待确认'],
  waiting: [CirclePause, '等待委派回报'],
  completed: [CircleCheck, '已完成'],
  failed: [CircleAlert, '意外终止'],
  cancelled: [CirclePause, '已取消'],
  idle: [Circle, '等待输入'],
  stopped: [CircleStop, '未运行'],
} as const;

function SessionProgress({ process }: { process?: TerminalProcess }) {
  let state: keyof typeof sessionProgress = 'stopped';
  if (process?.status === 'running') state = process.turnStatus;
  else if (process?.status === 'starting') state = 'starting';
  else if (process?.error || process?.exitCode) state = 'failed';
  const [Icon, label] = sessionProgress[state];
  return (
    <span className={'session-progress ' + state} role="img" aria-label={label} title={label}>
      <Icon size={14} aria-hidden="true" />
    </span>
  );
}

export function ProjectList({
  projects,
  terminals,
  selected,
  busy,
  addProject,
  editProject,
  deleteProject,
  addSession,
  open,
  act,
  processes,
  showMenu,
  revealCount,
  archive,
  startArchive,
}: {
  projects: TerminalProject[];
  terminals: TerminalRecord[];
  selected?: TerminalRecord;
  busy: boolean;
  addProject: () => void;
  editProject: (project: TerminalProject) => void;
  deleteProject: (project: TerminalProject) => void;
  addSession: (project: TerminalProject) => void;
  open: (record: TerminalRecord) => void;
  act: Act;
  processes: Map<string, TerminalProcess>;
  showMenu: ShowSessionMenu;
  revealCount: number;
  archive?: { initial?: string; ids: string[]; setIds: (ids: string[]) => void; busy: boolean };
  startArchive: () => void;
}) {
  const [expandedIds, setExpandedIds] = useState<string[]>([]);
  const [archiveQuery, setArchiveQuery] = useState('');
  const [archiveCollapsed, setArchiveCollapsed] = useState<string[]>([]);
  const archiveRow = useRef<HTMLLabelElement>(null);
  const selecting = !!archive;
  useLayoutEffect(() => {
    if (selecting) archiveRow.current?.scrollIntoView({ block: 'nearest' });
    else {
      setArchiveQuery('');
      setArchiveCollapsed([]);
    }
  }, [selecting, archive?.initial]);
  const checkbox = archive && sessionCheckboxes(archive.ids, archive.setIds, archive.busy);
  const search = archive ? archiveQuery.trim().toLowerCase() : '';
  const matchedProjects = search && new Set(
    projects.filter(project => project.name.toLowerCase().includes(search)).map(project => project.id),
  );
  const visible = matchedProjects ? terminals.filter(item =>
    item.name.toLowerCase().includes(search) || (item.projectId && matchedProjects.has(item.projectId))) : terminals;
  const [drag, setDrag] = useState<{ group: string; id: string; height: number; target?: string }>();
  function reorderRows(rows: { id: string; name: string; pinned?: boolean }[], projectId?: string) {
    const kind = projectId ? 'session' : 'project';
    const groupAt = (index: number) => projectId
      ? 'sessions-' + projectId + (rows[index].pinned ? '-pinned' : '-regular')
      : 'projects';
    const from = drag ? rows.findIndex(row => row.id === drag.id) : -1;
    const to = drag?.target ? rows.findIndex(row => row.id === drag.target) : -1;
    const preview = drag && from >= 0 && to >= 0 && from !== to && groupAt(from) === drag.group && groupAt(to) === drag.group;
    return (index: number) => {
      const { id } = rows[index];
      const group = groupAt(index);
      const binding = listDrag(group, id, (id, targetId) =>
        void act(projectId ? 'terminal.reorder' : 'terminal.project.reorder', { id, targetId }),
      );
      const shift =
        preview && index > from && index <= to ? -drag.height :
        preview && index >= to && index < from ? drag.height : 0;
      return {
        handle: {
          draggable: !archive,
          onDragStart(event: React.DragEvent<HTMLElement>) {
            if (archive) return;
            binding.onDragStart(event);
            const slot = event.currentTarget.closest(`.${kind}-drag-slot`)!;
            setDrag({ group, id, height: slot.getBoundingClientRect().height });
          },
          onDragEnd: () => setDrag(undefined),
        },
        slot: {
          className: `${kind}-drag-slot`,
          onDragOver(event: React.DragEvent<HTMLDivElement>) {
            if (drag?.group !== group) return;
            binding.onDragOver(event);
            if (event.defaultPrevented && drag.target !== id) setDrag({ ...drag, target: id });
          },
          onDragLeave(event: React.DragEvent<HTMLDivElement>) {
            if (drag?.group === group && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setDrag(current => current?.target === id ? { ...current, target: undefined } : current);
            }
          },
          onDrop(event: React.DragEvent<HTMLDivElement>) {
            if (drag?.group !== group) return;
            binding.onDrop(event);
            setDrag(undefined);
          },
        },
        preview: preview && index === to && (
          <div className={`${kind}-drop-preview`} aria-hidden="true"
            style={{ height: drag.height, ...(to > from ? { bottom: 0 } : { top: 0 }) }}>
            <span>{rows[from].name}</span>
          </div>
        ),
        style: preview ? { transform: `translateY(${shift}px)`, opacity: index === from ? 0 : undefined } : undefined,
      };
    };
  }
  const projectRow = reorderRows(projects);
  const [menu, setMenu] = useState<{ project: TerminalProject; x: number; y: number }>();
  const menuRef = useRef<HTMLDivElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    if (!el) return;
    el.showPopover();
    el.style.left = Math.max(4, Math.min(menu.x, innerWidth - el.offsetWidth - 4)) + 'px';
    el.style.top = Math.max(4, Math.min(menu.y, innerHeight - el.offsetHeight - 4)) + 'px';
    el.querySelector('button')?.focus();
    const close = () => setMenu(undefined);
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [menu]);
  const lastSelection = useRef({ id: selected?.id, revealCount });
  useEffect(() => {
    const previous = lastSelection.current;
    lastSelection.current = { id: selected?.id, revealCount };
    if (previous.id === selected?.id && previous.revealCount === revealCount) return;
    const id = selected?.projectId;
    if (!id) return;
    setExpandedIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
    const frame = requestAnimationFrame(() => selectedRow.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [selected?.id, selected?.projectId, revealCount]);
  return (
    <>
      <header>
        <h2>{archive ? '批量归档' : '终端与桌面端'}</h2>
        {archive ? (
          <small className="muted" aria-live="polite">已选 {archive.ids.length} 个</small>
        ) : <div className="work-new-actions">
          <IconButton title="批量归档" disabled={!terminals.length} onClick={() => startArchive()}>
            <ListChecks size={17} />
          </IconButton>
          <IconButton title="新增项目" onClick={addProject}>
            <Plus size={18} />
          </IconButton>
        </div>}
      </header>
      {archive && checkbox && (
        <div className="project-archive-tools">
          <input type="search" autoFocus aria-label="搜索会话" placeholder="搜索项目或会话"
            value={archiveQuery} disabled={archive.busy}
            onChange={event => { setArchiveQuery(event.target.value); setArchiveCollapsed([]); }} />
          <label>
            {checkbox(visible, '全选当前列表')}
            {search ? '全选搜索结果' : '全选'}
          </label>
        </div>
      )}
      <div className="workbench-items project-list" data-reordering={drag && (drag.group === 'projects' ? 'projects' : 'sessions')}>
        {search && !visible.length && <p className="sidebar-hint">没有匹配的会话</p>}
        {projects.map((project, index) => {
          const entries = visible
            .filter((t) => t.projectId === project.id)
            .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || compareListOrder(a, b));
          if (archive && !entries.length) return null;
          const expanded = archive ? !archiveCollapsed.includes(project.id) : expandedIds.includes(project.id);
          const row = projectRow(index);
          const sessionRow = reorderRows(entries, project.id);
          return (
            <div key={project.id} {...row.slot}>
              {row.preview}
              <section className="work-folder" style={row.style}>
                <div
                  className="project-heading"
                  onContextMenu={e => {
                    e.preventDefault();
                    if (archive) return;
                    setMenu({ project, x: e.clientX, y: e.clientY });
                  }}
                  {...row.handle}
                >
                  {checkbox?.(entries, '全选项目 ' + project.name)}
                  <button
                    className="project-toggle"
                    title={project.workspace}
                    aria-haspopup={archive ? undefined : 'menu'}
                    aria-expanded={expanded}
                    onClick={() => {
                      const toggle = archive ? setArchiveCollapsed : setExpandedIds;
                      toggle(items => items.includes(project.id)
                        ? items.filter(id => id !== project.id) : [...items, project.id]);
                    }}
                  >
                    {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    {expanded ? (
                      <FolderOpen className="project-glyph" size={16} />
                    ) : (
                      <Folder className="project-glyph" size={16} />
                    )}
                    <strong>{project.name}</strong>
                    <small>{entries.length}</small>
                  </button>
                  {!archive && <button
                    className="project-add"
                    aria-label={'在' + project.name + '中新增'}
                    title="新增或恢复会话"
                    disabled={busy}
                    onClick={() => addSession(project)}
                  >
                    <Plus size={15} />
                  </button>}
                </div>
                {expanded && <ProjectPath path={project.workspace} />}
                {expanded &&
                  entries.map((session, sessionIndex) => {
                    const content = <>
                      <SessionMark record={session} size={18} />
                      <strong>{session.name}</strong>
                      {session.pinned && <Pin size={11} aria-label="已置顶" />}
                      <WorktreeTag workspace={session.workspace} />
                      {session.mode === 'acp' && <AcpTag remote={!!session.remoteEndpoint} />}
                      <SessionProgress process={processes.get(session.id)} />
                    </>;
                    if (checkbox) return (
                      <label key={session.id} className="workbench-item project-session" title={session.name}
                        ref={archive?.initial === session.id ? archiveRow : undefined}>
                        {checkbox([session], '选择会话 ' + session.name)}
                        {content}
                      </label>
                    );
                    const item = sessionRow(sessionIndex);
                    return (
                      <div key={session.id} {...item.slot}>
                        {item.preview}
                        <button
                          {...item.handle}
                          ref={selected?.id === session.id ? selectedRow : undefined}
                          className={'workbench-item project-session ' + (selected?.id === session.id ? 'selected' : '')}
                          style={item.style}
                          title={session.name}
                          onContextMenu={event => showMenu(event, session)}
                          onClick={() => open(session)}
                        >
                          {content}
                        </button>
                      </div>
                    );
                  })}
              </section>
            </div>
          );
        })}
      </div>
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            popover="auto"
            role="menu"
            aria-label="项目操作"
            className="project-menu"
            style={{ left: menu.x, top: menu.y }}
            onToggle={(e) => {
              if (e.newState === 'closed') setMenu(undefined);
            }}
          >
            <button role="menuitem" onClick={() => { setMenu(undefined); editProject(menu.project); }}>
              <Pencil size={15} />编辑项目
            </button>
            <button role="menuitem" className="danger" onClick={() => { setMenu(undefined); deleteProject(menu.project); }}>
              <Trash2 size={15} />删除项目
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}

export function ProjectForm({
  project,
  defaultWorkspace,
  act,
  close,
  saved,
}: {
  project?: TerminalProject;
  defaultWorkspace?: string;
  act: Act;
  close: () => void;
  saved: (p: TerminalProject) => void;
}) {
  const [name, setName] = useState(project?.name ?? '');
  const [workspace, setWorkspace] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal
      title={project ? '编辑项目' : '新增项目'}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="workbench-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError('');
          try {
            saved(project
              ? await window.yispace.call<TerminalProject>('terminal.project.rename', { id: project.id, name })
              : await window.yispace.call<TerminalProject>('terminal.project.create', {
                  name,
                  workspace: workspace.trim() || undefined,
                }));
          } catch (e) {
            setError(String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          项目名称
          <input autoFocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!project && <label>
          工作目录（可选）
          <div className="path-picker">
            <input
              aria-label="工作目录"
              placeholder={defaultWorkspace || '默认使用用户目录（~）'}
              value={workspace}
              onChange={(e) => setWorkspace(e.target.value)}
            />
            <button
              type="button"
              onClick={async () => {
                const path = await act('directory.pick');
                if (path) setWorkspace(path);
              }}
            >
              <FolderOpen size={16} />
              选择文件夹
            </button>
          </div>
          <small>
            {defaultWorkspace
              ? `不选择路径时将默认使用用户目录：${defaultWorkspace}`
              : '不选择路径时将默认使用当前用户目录（~）'}
          </small>
        </label>}
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy || !name.trim()}>
          {project ? '保存' : '创建项目'}
        </button>
      </form>
    </Modal>
  );
}

export function ModePicker({
  servers,
  manageSsh,
  error,
  launchTarget,
  project,
  choose,
  close,
  workspace,
  busy,
  canCreate,
  worktreeActive,
  worktreeName,
}: {
  servers: SshServer[];
  manageSsh: () => void;
  error: string;
  launchTarget: (target: NonNullable<TerminalRecord['target']>, mode: WorkMode, engine: WorkEngine) => void;
  project: TerminalProject;
  choose: (choice: SessionChoice, engine: WorkEngine) => void;
  close: () => void;
  workspace: ReactNode;
  busy: boolean;
  canCreate: boolean;
  worktreeActive?: boolean;
  worktreeName?: string;
}) {
  const launchLabelId = useId();
  const [selected, setSelected] = useState<{
    group: SessionGroupId;
    engine: WorkEngine;
    shell?: 'ssh' | 'powershell';
  }>({
    group: 'local',
    engine: 'codex',
  });
  const [localLaunch, setLocalLaunch] = useState<LocalLaunchMode>('acp');
  const [serverId, setServerId] = useState(servers.length === 1 ? servers[0].id : '');
  const [sshMode, setSshMode] = useState<WorkMode>('terminal');
  const [sshEngine, setSshEngine] = useState<WorkEngine>('codex');
  const server = servers.find((item) => item.id === serverId);
  const ssh = selected.shell === 'ssh';
  const powershell = selected.shell === 'powershell';
  const activeChoice: SessionChoice = selected.group === 'remote' ? 'remote' : localLaunch;
  const activeDetail = sessionModeDetails[activeChoice];
  const ActiveIcon = activeDetail.icon;
  const activeLaunchOption =
    localLaunchOptions.find((option) => option.choice === localLaunch) ?? localLaunchOptions[0];
  const canLaunch = !busy && (ssh ? !!server : canCreate || (!powershell && activeChoice === 'resume'));
  function launch() {
    if (!canLaunch) return;
    if (powershell) return launchTarget({ kind: 'powershell' }, 'terminal', 'codex');
    if (ssh) return launchTarget({ kind: 'ssh', serverId }, sshMode, sshEngine);
    choose(activeChoice, selected.engine);
  }

  return (
    <Modal title={'新增会话 · ' + project.name} className="session-picker-modal" onClose={close}>
      <div className="session-picker-layout">
        <div className="session-picker-sidebar">
          {sessionGroups.map((group) => {
            const Icon = group.icon;
            const active = group.id === selected.group;
            return (
              <section
                key={group.id}
                className={'session-picker-nav-group' + (active ? ' active' : '')}
                role="group"
                aria-label={group.title}
              >
                <div className="session-picker-nav-title">
                  <Icon size={13} aria-hidden="true" />
                  <span>{group.title}</span>
                </div>
                <div className="session-picker-nav-items">
                  {group.engines.map((engine) => {
                    const isSelected = active && !selected.shell && selected.engine === engine;
                    return (
                      <button
                        key={engine}
                        type="button"
                        disabled={busy}
                        aria-pressed={isSelected}
                        className={'session-picker-nav-item' + (isSelected ? ' active' : '')}
                        onClick={() => setSelected({ group: group.id, engine })}
                        onDoubleClick={() => {
                          const targetChoice: SessionChoice = group.id === 'remote' ? 'remote' : localLaunch;
                          if (!busy && (targetChoice === 'resume' || canCreate)) choose(targetChoice, engine);
                        }}
                      >
                        <EngineMark engine={engine} size={16} />
                        <span className="session-picker-engine-name">{engineChoiceLabel(engine)}</span>
                        {group.id === 'remote' && <AcpTag remote />}
                        <Check className="session-picker-nav-check" size={13} aria-hidden="true" />
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    disabled={busy}
                    aria-pressed={active && !!selected.shell}
                    className={'session-picker-nav-item' + (active && selected.shell ? ' active' : '')}
                    onClick={() =>
                      setSelected({
                        group: group.id,
                        engine: 'codex',
                        shell: group.id === 'local' ? 'powershell' : 'ssh',
                      })
                    }
                    onDoubleClick={() => {
                      if (group.id === 'local' && canCreate && !busy)
                        launchTarget({ kind: 'powershell' }, 'terminal', 'codex');
                    }}
                  >
                    {group.id === 'local' ? <PowerShellMark size={16} /> : <SshMark size={16} />}
                    <span className="session-picker-engine-name">
                      {group.id === 'local' ? 'PowerShell' : 'SSH 服务器'}
                    </span>
                    <Check className="session-picker-nav-check" size={13} aria-hidden="true" />
                  </button>
                </div>
              </section>
            );
          })}
          <div className="session-picker-sidebar-note">
            <ArrowLeftRight size={12} aria-hidden="true" />
            <span>本地 AI 工具可在桌面端与终端间互转。PowerShell 和远程会话使用固定模式。</span>
          </div>
        </div>
        <aside className="session-picker-preview" aria-live="polite">
          <div className="session-picker-preview-content">
            {ssh ? (
              <>
                <div className="ssh-picker-head">
                  <div className="ssh-picker-head-left">
                    <span className="session-picker-icon" aria-hidden="true">
                      <SshMark size={16} />
                    </span>
                    <div className="session-picker-title-row">
                      <h3>SSH 服务器</h3>
                      <span className="session-picker-badge neutral">私钥直连 · 远程执行</span>
                    </div>
                  </div>
                  {servers.length > 0 && (
                    <button
                      type="button"
                      className="settings-subtle-btn ssh-picker-manage-btn"
                      disabled={busy}
                      onClick={manageSsh}
                    >
                      <Settings2 size={13} aria-hidden="true" />
                      管理主机
                    </button>
                  )}
                </div>
                {servers.length ? (
                  <>
                    <div className="ssh-picker-block">
                      <div className="session-launch-head">
                        <span className="session-launch-label">启动方式</span>
                        <small className="session-launch-hint">仅使用本机私钥，不会同步本地项目文件</small>
                      </div>
                      <div className="ssh-mode-grid" role="group" aria-label="SSH 启动方式">
                        <button
                          type="button"
                          className="ssh-mode-card"
                          aria-label="终端"
                          disabled={busy}
                          aria-pressed={sshMode === 'terminal'}
                          onClick={() => setSshMode('terminal')}
                        >
                          <span className="ssh-mode-card-top">
                            <span className="ssh-mode-card-icon" aria-hidden="true">
                              <SquareTerminal size={14} />
                            </span>
                            <strong>终端</strong>
                            <Check size={14} className="ssh-mode-card-check" aria-hidden="true" />
                          </span>
                          <span className="ssh-mode-card-caption">直连远程交互式 Shell 命令行</span>
                        </button>
                        <button
                          type="button"
                          className="ssh-mode-card"
                          aria-label="桌面端"
                          disabled={busy}
                          aria-pressed={sshMode === 'acp'}
                          onClick={() => setSshMode('acp')}
                        >
                          <span className="ssh-mode-card-top">
                            <span className="ssh-mode-card-icon" aria-hidden="true">
                              <PanelsTopLeft size={14} />
                            </span>
                            <strong>桌面端</strong>
                            <AcpTag />
                            <Check size={14} className="ssh-mode-card-check" aria-hidden="true" />
                          </span>
                          <span className="ssh-mode-card-caption">通过远程 AI 工具进行结构化对话</span>
                        </button>
                      </div>
                    </div>

                    {sshMode === 'acp' && (
                      <div className="ssh-engine-box">
                        <div className="session-launch-head">
                          <span className="session-launch-label">远程 AI 工具</span>
                          <small className="session-launch-hint">在目标服务器上运行</small>
                        </div>
                        <div className="ssh-engine-grid" role="group" aria-label="远程 AI 工具">
                          {engineIds.map((engine) => (
                            <button
                              key={engine}
                              type="button"
                              className="ssh-engine-chip"
                              disabled={busy}
                              aria-pressed={sshEngine === engine}
                              onClick={() => setSshEngine(engine)}
                            >
                              <EngineMark engine={engine} size={15} />
                              <span>{engineChoiceLabel(engine)}</span>
                            </button>
                          ))}
                        </div>
                        <p className="ssh-engine-note">
                          <Info size={13} aria-hidden="true" />
                          <span>
                            请确保远程主机已安装并登录 {workEngines[sshEngine].name}，且可执行{' '}
                            <code>{workEngines[sshEngine].adapter}</code>。不挂载本地工具。
                          </span>
                        </p>
                      </div>
                    )}

                    <div className="ssh-picker-block">
                      <div className="session-launch-head">
                        <span className="session-launch-label">选择目标主机</span>
                        <small className="session-launch-hint">{servers.length} 台可用 · 双击直接启动</small>
                      </div>
                      <div className="ssh-hosts" role="group" aria-label="选择 SSH 主机">
                        {servers.map((item) => {
                          const isSelected = serverId === item.id;
                          return (
                            <button
                              type="button"
                              className="ssh-host-card"
                              key={item.id}
                              disabled={busy}
                              aria-pressed={isSelected}
                              onClick={() => setServerId(item.id)}
                              onDoubleClick={() => {
                                if (!busy) launchTarget({ kind: 'ssh', serverId: item.id }, sshMode, sshEngine);
                              }}
                            >
                              <SshAvatarIcon avatar={item.avatar} size={34} />
                              <span className="ssh-info">
                                <strong>{item.name}</strong>
                                <span className="ssh-meta-line">
                                  <span className="ssh-addr-mono">{sshAddress(item)}</span>
                                  <span className="ssh-meta-chip">
                                    <KeyRound size={10} aria-hidden="true" />
                                    {item.identity}
                                  </span>
                                </span>
                              </span>
                              <span className="ssh-host-check" aria-hidden="true">
                                <Check size={12} />
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="ssh-empty">
                    <div className="ssh-empty-icon">
                      <SshMark size={28} />
                    </div>
                    <strong>尚未配置 SSH 服务器</strong>
                    <p className="session-picker-desc">请先前往「设置 → SSH 管理」添加主机。</p>
                    <button type="button" className="settings-subtle-btn" onClick={manageSsh}>
                      前往 SSH 管理
                    </button>
                  </div>
                )}
              </>
            ) : powershell ? (
              <>
                <div className="session-picker-stage">
                  <PowerShellMark size={84} />
                </div>
                <div className="session-picker-preview-head">
                  <h3>PowerShell</h3>
                  <span className="session-picker-badge neutral">本地终端</span>
                </div>
                <p className="session-picker-desc">
                  在所选工作目录打开交互式 PowerShell，无需安装 AI 工具。非 Windows 主机需要安装 pwsh。
                </p>
              </>
            ) : (
              <>
                {selected.group === 'local' && (
                  <div className="session-launch-picker">
                    <div className="session-launch-head">
                      <span id={launchLabelId} className="session-launch-label">
                        启动方式
                      </span>
                      <small className="session-launch-hint">优先推荐桌面端，可随时与终端互转</small>
                    </div>
                    <div className="session-launch-options" role="group" aria-labelledby={launchLabelId}>
                      {localLaunchOptions.map((option) => {
                        const OptionIcon = option.icon;
                        const isSelected = localLaunch === option.choice;
                        return (
                          <button
                            key={option.choice}
                            type="button"
                            disabled={busy}
                            aria-pressed={isSelected}
                            className={
                              'session-launch-card' +
                              (isSelected ? ' active' : '') +
                              (option.recommended ? ' is-recommended' : '')
                            }
                            onClick={() => setLocalLaunch(option.choice)}
                            onDoubleClick={() => {
                              if (!busy && (option.choice === 'resume' || canCreate))
                                choose(option.choice, selected.engine);
                            }}
                          >
                            <span className="session-launch-card-top">
                              <OptionIcon size={14} aria-hidden="true" />
                              <strong>{option.label}</strong>
                              {option.recommended && <span className="session-launch-recommend">推荐</span>}
                            </span>
                            <span className="session-launch-card-caption">{option.caption}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="session-picker-stage">
                  <SessionModeIllustration choice={activeChoice} engine={selected.engine} />
                </div>
                <div className="session-picker-preview-head">
                  <span className="session-picker-icon" aria-hidden="true">
                    <ActiveIcon size={16} />
                  </span>
                  <div className="session-picker-title-row">
                    <h3>{activeDetail.title}</h3>
                    {activeChoice === 'remote' && <AcpTag remote />}
                    <span className={'session-picker-badge ' + activeDetail.tone}>
                      {activeDetail.tone === 'switchable' && <ArrowLeftRight size={11} aria-hidden="true" />}
                      {activeDetail.badge}
                    </span>
                  </div>
                </div>
                <p className="session-picker-desc">{activeDetail.description}</p>
                <dl className="session-picker-facts">
                  {activeDetail.facts.map(([label, value]) => (
                    <div key={label} className="session-picker-fact">
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </div>
          <div className="session-picker-footer">
            {ssh ? (
              <div className="ssh-directory">
                {server && (
                  <div className="ssh-directory-row">
                    <Folder size={13} aria-hidden="true" />
                    <span>远程目录</span>
                    <code title={server.directory || '~'}>{server.directory || '用户主目录 (~)'}</code>
                  </div>
                )}
                {error && (
                  <p className="ssh-error" role="alert">
                    {error}
                  </p>
                )}
              </div>
            ) : !powershell && activeChoice === 'resume' ? (
              <div className="session-directory is-resume">
                <div className="session-directory-head">
                  <div className="session-directory-title">
                    <span className="session-directory-label">工作目录</span>
                    <small className="session-directory-hint">旧会话恢复固定使用同项目目录</small>
                  </div>
                  <span className="directory-mode-static">
                    <Folder size={12} aria-hidden="true" />
                    同项目
                  </span>
                </div>
                <div className="session-directory-path" title={project.workspace}>
                  <Folder size={13} aria-hidden="true" />
                  <span>{project.workspace}</span>
                </div>
              </div>
            ) : (
              workspace
            )}
            <div className="session-picker-action-bar">
              <div className="session-picker-selection">
                {ssh ? (
                  <SshMark size={15} />
                ) : powershell ? (
                  <PowerShellMark size={15} />
                ) : (
                  <EngineMark engine={selected.engine} size={15} />
                )}
                <span className="session-picker-selection-text">
                  {ssh
                    ? 'SSH · ' +
                      (server?.name ?? '请选择主机') +
                      ' · ' +
                      (sshMode === 'acp' ? engineChoiceLabel(sshEngine) : '终端')
                    : powershell
                      ? 'PowerShell'
                      : selected.group === 'remote'
                        ? '远程模式 · ' + engineChoiceLabel(selected.engine)
                        : engineChoiceLabel(selected.engine) + ' · ' + activeLaunchOption.label}
                </span>
                {((!selected.shell && (activeChoice === 'acp' || activeChoice === 'remote')) ||
                  (ssh && sshMode === 'acp')) && (
                  <AcpTag remote={!selected.shell && activeChoice === 'remote'} />
                )}
                {worktreeActive && !ssh && (powershell || activeChoice !== 'resume') && (
                  <span className="session-picker-wt-chip" title={worktreeName}>
                    <GitFork size={11} aria-hidden="true" />
                    <span>Worktree{worktreeName ? ' · ' + worktreeName : ''}</span>
                  </span>
                )}
              </div>
              <div className="session-picker-buttons">
                <button type="button" disabled={busy} onClick={close}>
                  取消
                </button>
                <button type="button" className="primary" disabled={!canLaunch} onClick={launch}>
                  <Play size={13} aria-hidden="true" />
                  {busy ? '启动中…' : '启动'}
                </button>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </Modal>
  );
}
