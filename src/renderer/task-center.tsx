import { CalendarClock, CheckCheck, ListTodo, TerminalSquare, Trash2 } from 'lucide-react';
import type { TaskCenterItem, TaskNotifications, TaskSource } from '../shared/task-center';
import { canDeleteTask, desktopTaskDeletionBlock } from '../shared/task-state';
import type { AppState } from '../shared/types';
import { Badge, Empty, IconButton, TaskResultBadge } from './ui';

export type TaskType = 'independent' | 'scheduled';

export function taskDeletionInfo(state: AppState, source: TaskCenterItem['source'], id: string) {
  const desktop = state.acpTasks.find(task => source === 'desktop' ? task.id === id : task.chat?.taskId === id);
  if (desktop) {
    return {
      id: desktop.id,
      method: 'task.deleteDesktop',
      title: desktop.title,
      blocked: desktopTaskDeletionBlock(state, desktop),
      description: (desktop.chat ? '将删除这项委派及关联的聊天任务和子任务。' : '将删除这项委派。') +
        (desktop.delivery?.error ? '未送达的回报将无法重投。' : '') + '会话、执行记录和文件会保留。',
    };
  }
  const task = source === 'chat' && state.tasks.find(item => item.id === id);
  if (!task) return;
  return {
    id: task.id,
    method: 'task.delete',
    title: task.goal,
    blocked: canDeleteTask(state, task) ? undefined : '这项任务还有成员正在执行或排队，请先在任务详情中停止任务。',
    description: '将删除任务及其子任务，并丢弃关联的待投递消息。聊天记录、执行记录和文件会保留。',
  };
}

export function TaskTypeSwitch({ value, onChange, notifications }: {
  value: TaskType;
  onChange: (type: TaskType) => void;
  notifications: TaskNotifications;
}) {
  return (
    <div className="task-type-switch" role="group" aria-label="任务类型">
      <button aria-label="独立任务" aria-pressed={value === 'independent'} onClick={() => onChange('independent')}>
        <ListTodo size={16} /> 独立任务
        <TaskResultBadge count={notifications.independent} />
      </button>
      <button aria-label="定时任务" aria-pressed={value === 'scheduled'} onClick={() => onChange('scheduled')}>
        <CalendarClock size={16} /> 定时任务
        <TaskResultBadge count={notifications.entries.size} />
      </button>
    </div>
  );
}

interface TaskListProps {
  items: TaskCenterItem[];
  open: (item: TaskCenterItem) => void;
  remove: (item: TaskCenterItem) => void;
  notifications: TaskNotifications;
}

export function TaskSidebar({
  groups,
  open,
  remove,
  source,
  select,
  hasDesktop,
  notifications,
  markRead,
}: Omit<TaskListProps, 'items'> & {
  groups: Record<TaskSource, TaskCenterItem[]>;
  source: TaskSource;
  select: (source: TaskSource) => void;
  hasDesktop: boolean;
  markRead: (keys: string[]) => void;
}) {
  const items = groups[source];
  const unread = items.flatMap(item => notifications[item.source].get(item.task.id) ?? []);
  return (
    <>
      <div className="section-label task-list-summary">
        任务列表 · {items.length}
        <TaskResultBadge count={unread.length} />
        {!!unread.length && (
          <IconButton title="将当前列表标为已读" onClick={() => markRead(unread)}><CheckCheck size={16} /></IconButton>
        )}
      </div>
      {hasDesktop && (
        <div className="task-sources" role="group" aria-label="任务来源">
          {(
            [
              ['all', '全部'],
              ['chat', '聊天'],
              ['desktop', '桌面端'],
            ] as const
          ).map(([key, label]) => (
            <button key={key} aria-pressed={key === source} onClick={() => select(key)}>
              {label} <small>{groups[key].length}</small>
              {key !== 'all' && <TaskResultBadge count={groups[key].filter(item => notifications[key].has(item.task.id)).length} />}
            </button>
          ))}
        </div>
      )}
      <div className="sidebar-list">
        {items.map((item) => (
          <div className="task-list-row" key={item.task.id}>
            <button className="list-item task-list-item" onClick={() => open(item)}>
              {item.source === 'desktop' ? <TerminalSquare size={22} /> : <ListTodo size={22} />}
              <span className="list-text">
                <strong>{item.title}</strong>
                <small title={item.subtitle}>{item.subtitle}</small>
                <Badge status={item.task.status} />
              </span>
              <TaskResultBadge count={Number(notifications[item.source].has(item.task.id))} />
            </button>
            <IconButton title={`删除任务「${item.title}」`} onClick={() => remove(item)}>
              <Trash2 size={15} />
            </IconButton>
          </div>
        ))}
        {!items.length && <p className="sidebar-hint">暂无任务</p>}
      </div>
    </>
  );
}

export function TaskOverview({
  items,
  open,
  remove,
  filtered,
  notifications,
}: TaskListProps & {
  filtered: boolean;
}) {
  return (
    <div className="task-overview">
      <header className="content-header">
        <h2>独立任务</h2>
        <span className="muted">查看聊天任务和桌面端委派的进度与结果</span>
      </header>
      <div className="task-stats">
        {[
          [
            '待处理',
            [
              'pending',
              'queued',
              'interrupted',
              'blocked',
              'waiting_user',
              'awaiting_confirmation',
              'waiting',
              'needs_review',
            ],
          ],
          ['执行中', ['running', 'planning', 'waiting_children']],
          ['已完成', ['completed', 'review']],
          ['失败或取消', ['failed', 'cancelled']],
        ].map(([label, statuses]) => (
          <div key={String(label)}>
            <strong>{items.filter((item) => statuses.includes(item.task.status)).length}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>
      {items.length ? (
        <div className="task-grid">
          {items.map((item) => (
            <div className="task-card-wrap" key={item.task.id}>
              <button className="task-card" onClick={() => open(item)}>
                <Badge status={item.task.status} />
                <span className="task-source">{item.source === 'chat' ? '聊天' : '桌面端'}</span>
                <TaskResultBadge count={Number(notifications[item.source].has(item.task.id))} />
                <h3>{item.title}</h3>
                <p>{item.subtitle}</p>
                {item.detail && <small>{item.detail}</small>}
              </button>
              <IconButton title="删除任务" onClick={() => remove(item)}>
                <Trash2 size={16} />
              </IconButton>
            </div>
          ))}
        </div>
      ) : filtered ? (
        <Empty title="没有匹配的任务" detail="试试其他关键词或任务来源。" />
      ) : (
        <Empty title="把想法变成可追踪的任务" detail="在聊天中勾选“发布任务”，或在桌面端输入 @ 委派任务。" />
      )}
    </div>
  );
}
