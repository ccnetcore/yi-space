import { useState, type FormEvent, type ReactNode } from 'react';
import { CalendarClock, CheckCheck, FolderOpen, List, Pencil, Plus } from 'lucide-react';
import type { Agent, Snapshot } from '../shared/types';
import type { ScheduledJob } from '../shared/schedules';
import type { TaskNotifications } from '../shared/task-center';
import { Badge, Empty, IconButton, Modal, TaskResultBadge, type Act } from './ui';
import './schedules.css';

function defaultStart() {
  const date = new Date(Date.now() + 60_000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function localDateTime(value: number) {
  const date = new Date(value - new Date(value).getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
}

function CreateSchedule({
  web,
  agents,
  act,
  close,
  created,
  initial,
}: {
  web?: boolean;
  agents: Agent[];
  act: Act;
  close: () => void;
  created: (id: string) => void;
  initial?: ScheduledJob;
}) {
  const [repeatMode, setRepeatMode] = useState<'once' | 'interval' | 'daily'>(
    initial?.repeatMode ?? (initial?.intervalMinutes ? 'interval' : 'once'),
  );
  const [unlimited, setUnlimited] = useState(initial?.maxRuns === null);
  const [workspace, setWorkspace] = useState(initial?.workspace ?? '');
  const [start] = useState(() => localDateTime(initial?.nextAt ?? Date.now() + 60_000));
  const [saving, setSaving] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving) return;
    const data = new FormData(e.currentTarget);
    setSaving(true);
    try {
      const input = {
        name: data.get('name'),
        prompt: data.get('prompt'),
        agentId: data.get('agent'),
        workspace,
        nextAt: new Date(String(data.get('start'))).getTime(),
        mode: data.get('mode'),
        repeatMode,
        maxRuns: repeatMode === 'once' ? 1 : unlimited ? null : Number(data.get('max')),
        intervalMinutes: repeatMode === 'interval' ? Number(data.get('interval')) : 0,
      };
      const job = await act(initial ? 'schedule.update' : 'schedule.create', initial
        ? { id: initial.id, ...input }
        : input);
      if (job) created(job.id);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal title={initial ? '编辑定时任务' : '创建定时任务'} onClose={close}>
      <form className="schedule-form" onSubmit={submit}>
        <label>
          任务名称
          <input name="name" maxLength={100} required autoFocus defaultValue={initial?.name} />
        </label>
        <label>
          执行联系人
          <select name="agent" required defaultValue={initial?.agentId ?? agents[0]?.id}>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          任务内容
          <textarea name="prompt" rows={4} maxLength={32000} required defaultValue={initial?.prompt} />
        </label>
        <div className="schedule-fields">
          <label>
            首次执行时间
            <input type="datetime-local" name="start" defaultValue={start} required />
          </label>
          <label>
            执行频率
            <select value={repeatMode} onChange={(e) => setRepeatMode(e.target.value as typeof repeatMode)}>
              <option value="once">仅一次</option>
              <option value="interval">按间隔重复</option>
              <option value="daily">每天定点</option>
            </select>
          </label>
        </div>
        {repeatMode === 'interval' && (
          <div className="schedule-fields">
            <label>
              间隔（分钟）
              <input
                name="interval"
                type="number"
                min={1}
                max={525600}
                required
                defaultValue={initial?.intervalMinutes || 60}
              />
            </label>
            <small className="schedule-unlimited">
              <label>
                <input type="checkbox" checked={unlimited} onChange={(e) => setUnlimited(e.target.checked)} />
                不限执行次数
              </label>
            </small>
            {!unlimited && <label>
              最大执行次数
              <input name="max" type="number" min={1} max={10000} required defaultValue={initial?.maxRuns ?? 10} />
            </label>}
          </div>
        )}
        {repeatMode === 'daily' && (
          <div className="schedule-fields">
            <small>每天按本机时区的同一时刻执行</small>
            <label>
              <input type="checkbox" checked={unlimited} onChange={(e) => setUnlimited(e.target.checked)} />
              不限执行次数
            </label>
            {!unlimited && (
              <label>
                最大执行次数
                <input name="max" type="number" min={1} max={10000} required defaultValue={initial?.maxRuns ?? 10} />
              </label>
            )}
          </div>
        )}
        {!web && <label>
          项目工作目录
          <span className="schedule-directory">
            <input value={workspace} readOnly placeholder="默认使用联系人的工作目录" />
            <button
              type="button"
              onClick={async () => {
                const path = await act('directory.pick');
                if (path) setWorkspace(path);
              }}
            >
              <FolderOpen size={15} />选择文件夹
            </button>
            {workspace && <button type="button" onClick={() => setWorkspace('')}>清除</button>}
          </span>
        </label>}
        <label>
          执行会话
          <select name="mode" defaultValue={initial?.mode ?? 'separate'}>
            <option value="separate">每次新建独立会话</option>
            <option value="shared">本任务共用一个会话</option>
          </select>
        </label>
        <small className="muted">YiSpace 运行时自动执行，恢复运行后只补最近一次。</small>
        <footer>
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary" disabled={saving || !agents.length}>
            {initial ? '保存修改' : '创建任务'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

function nextRun(job: ScheduledJob) {
  if (job.maxRuns != null && job.history.length >= job.maxRuns) return '已达执行上限';
  if (job.paused) return '已暂停';
  return '下次 ' + new Date(job.nextAt).toLocaleString();
}

export function SchedulesPage({
  web,
  webTools,
  state,
  act,
  open,
  initialSelected,
  sidebarHeader,
  sidebarWidth,
  notifications,
}: {
  web?: boolean;
  webTools?: ReactNode;
  state: Snapshot;
  act: Act;
  open: (scheduleId: string, name: string, chatId?: string, messageId?: string) => void;
  initialSelected?: string;
  sidebarHeader?: ReactNode;
  sidebarWidth?: number;
  notifications?: TaskNotifications;
}) {
  const [selected, setSelected] = useState(initialSelected ?? '');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const job = state.schedules.find((item) => item.id === selected);
  const jobAgent = job && state.agents.find(a => a.id === job.agentId);
  const retained = new Map<string, string>();
  const liveIds = new Set(state.schedules.map(item => item.id));
  for (const chat of state.conversations) {
    if (chat.scheduleId && !liveIds.has(chat.scheduleId) && !chat.archivedAt && !retained.has(chat.scheduleId))
      retained.set(chat.scheduleId, chat.name.replace(/ · 第 \d+ 次$/, ''));
  }
  return (
    <section className="workbench" data-selected={!!job} aria-label="定时任务工作台">
      <aside className="workbench-list" style={{ width: sidebarWidth }}>
        {sidebarHeader}
        <header>
          {sidebarHeader ? (
            <span className="muted task-list-summary">
              任务列表 · {state.schedules.length}
              <TaskResultBadge count={notifications?.entries.size ?? 0} />
              {notifications && notifications.entries.size > 0 && (
                <IconButton title="将当前列表标为已读" onClick={() =>
                  void act('task.readResults', Array.from(notifications.entries, id => `scheduled:${id}`))}>
                  <CheckCheck size={16} />
                </IconButton>
              )}
            </span>
          ) : <h2>定时任务</h2>}
          {webTools}
          <IconButton title="创建定时任务" onClick={() => setCreating(true)}>
            <Plus size={18} />
          </IconButton>
        </header>
        <div className="workbench-items">
          {web && !state.schedules.length && !retained.size && (
            <div className="web-list-empty">
              <p>还没有定时任务</p>
              <button className="primary" onClick={() => setCreating(true)}>新建定时任务</button>
            </div>
          )}
          {state.schedules.map((item) => (
            <div className="schedule-list-row" key={item.id}>
            <button
              className={'workbench-item' + (item.id === selected ? ' selected' : '')}
              onClick={() => {
                if (web) return setSelected(item.id);
                const latest = item.history.findLast(entry => notifications?.entries.has(entry.id));
                open(item.id, item.name, latest?.conversationId ?? item.sharedConversationId);
              }}
            >
              <CalendarClock size={18} />
              <span>
                <strong>{item.name}</strong>
                <small>{nextRun(item)}</small>
              </span>
              <TaskResultBadge count={notifications?.schedules.get(item.id) ?? 0} />
            </button>
            {!web && <IconButton title={`查看「${item.name}」任务详情`} active={item.id === selected} onClick={() => setSelected(item.id)}><List size={16}/></IconButton>}
            </div>
          ))}
          {retained.size > 0 && <div className="section-label">已删除任务的会话</div>}
          {[...retained].map(([id, name]) => <button key={id} className="workbench-item" onClick={() => open(id, name)}>
            <CalendarClock size={18}/><span><strong>{name}</strong></span>
          </button>)}
        </div>
      </aside>
      <section className="workbench-main">
        {job ? (
          <>
            <header className="workbench-header">
              <div>
                <strong>{job.name}</strong>
                <small>{nextRun(job)}</small>
              </div>
              {web && <button className="web-back" onClick={() => setSelected('')}>返回列表</button>}
              {web && job.history.length > 0 && <button onClick={() => open(job.id, job.name, job.sharedConversationId)}>查看会话</button>}
              <button onClick={() => setEditing(true)}><Pencil size={14}/>编辑任务</button>
              {job.maxRuns == null || job.history.length < job.maxRuns ? (
                <button onClick={() => void act('schedule.pause', { id: job.id, paused: !job.paused })}>
                  {job.paused ? '恢复定时任务' : '暂停定时任务'}
                </button>
              ) : null}
              <button onClick={() => setDeleting(true)}>删除</button>
            </header>
            <div className="schedule-detail">
              <dl>
                <dt>执行联系人</dt>
                <dd>{state.agents.find((a) => a.id === job.agentId)?.name ?? '已删除'}</dd>
                <dt>执行频率</dt>
                <dd>{(job.repeatMode ?? (job.intervalMinutes ? 'interval' : 'once')) === 'daily'
                  ? '每天定点'
                  : job.intervalMinutes ? `每 ${job.intervalMinutes} 分钟` : '仅一次'}</dd>
                <dt>执行次数</dt>
                <dd>
                  {job.history.length} / {job.maxRuns ?? '不限'}
                </dd>
                <dt>执行会话</dt>
                <dd>{job.mode === 'separate' ? '每次新建独立会话' : '本任务共用一个会话'}</dd>
                <dt>项目目录</dt>
                <dd>{web ? '沿用桌面端配置' : job.workspace ?? jobAgent?.workspace ?? '联系人工作目录'}</dd>
                <dt>任务内容</dt>
                <dd>{job.prompt}</dd>
              </dl>
              <h3>历史执行记录</h3>
              {!job.history.length && <p className="muted">暂无执行记录</p>}
              {job.history
                .slice()
                .reverse()
                .map((entry, i) => {
                  const chat = state.conversations.find((c) => c.id === entry.conversationId);
                  return (
                    <div className="schedule-history" key={entry.id}>
                      <div>
                        <strong>第 {job.history.length - i} 次</strong>
                        <small>{new Date(entry.at).toLocaleString()}</small>
                        {entry.error && <small>{entry.error}</small>}
                      </div>
                      <Badge status={entry.status} />
                      {notifications?.entries.has(entry.id) && <TaskResultBadge count={1} />}
                      {chat ? (
                        <button
                          onClick={async () => {
                            if (chat.archivedAt && !(await act('conversation.restore', chat.id))) return;
                            open(job.id, job.name, chat.id, entry.messageId);
                          }}
                        >
                          {chat.archivedAt ? '恢复并查看会话' : '查看会话'}
                        </button>
                      ) : (
                        entry.conversationId && <small>会话已删除</small>
                      )}
                    </div>
                  );
                })}
            </div>
          </>
        ) : (
          <Empty title={state.schedules.length ? '选择任务查看详情' : '暂无定时任务'}>
            <button className="primary" onClick={() => setCreating(true)}>
              创建任务
            </button>
          </Empty>
        )}
      </section>
      {creating && (
        <CreateSchedule
          web={web}
          agents={state.agents.filter((a) => !a.deleted)}
          act={act}
          close={() => setCreating(false)}
          created={(id) => {
            setSelected(id);
            setCreating(false);
          }}
        />
      )}
      {editing && job && <CreateSchedule
        web={web}
        initial={job}
        agents={state.agents.filter((a) => !a.deleted)}
        act={act}
        close={() => setEditing(false)}
        created={(id) => { setSelected(id); setEditing(false); }}
      />}
      {deleting && job && (
        <Modal title="删除定时任务" onClose={() => setDeleting(false)}>
          <div className="schedule-form">
            <p>删除「{job.name}」及其执行记录？已创建的会话会保留。</p>
            <footer>
              <button onClick={() => setDeleting(false)}>取消</button>
              <button
                onClick={async () => {
                  if (await act('schedule.delete', job.id)) setDeleting(false);
                }}
              >
                确认删除
              </button>
            </footer>
          </div>
        </Modal>
      )}
    </section>
  );
}
