import { useState } from 'react';
import type { GitRepository } from '../shared/workbench';
import { Modal, type Act } from './ui';

export function groupRepositories(repositories: GitRepository[], names: string[] = []) {
  const groups = new Map<string, GitRepository[]>(names.map((name) => [name, []]));
  for (const repo of repositories) {
    const name = repo.project || '';
    const members = groups.get(name);
    if (members) members.push(repo);
    else groups.set(name, [repo]);
  }
  return groups;
}

export type ProjectAction =
  | { kind: 'create' }
  | { kind: 'rename' | 'delete'; project: string }
  | { kind: 'set'; repo: GitRepository };

const titles = { create: '新建分组', rename: '重命名分组', delete: '删除分组', set: '仓库别名与分组' };

export function GitProjectDialog({
  action,
  groups,
  act,
  close,
  saved,
}: {
  action: ProjectAction;
  groups: string[];
  act: Act;
  close: () => void;
  saved: (name: string) => void;
}) {
  const repo = action.kind === 'set' ? action.repo : undefined;
  const [name, setName] = useState(action.kind === 'rename' ? action.project : '');
  const [project, setProject] = useState(repo?.project || '');
  const [creating, setCreating] = useState(false);
  const [alias, setAlias] = useState(repo?.alias || '');
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const naming = creating || action.kind === 'create' || action.kind === 'rename';
  let error = '';
  if (naming && trimmed === '未分组') error = '未分组是系统保留名称';
  else if (naming && groups.includes(trimmed) && (action.kind !== 'rename' || action.project !== trimmed))
    error = '分组名称已存在';
  const disabled = busy || !!error || (naming && !trimmed);

  function payload() {
    switch (action.kind) {
      case 'set':
        return { id: action.repo.id, project: creating ? trimmed : project, alias };
      case 'create':
        return { name: trimmed };
      case 'rename':
        return { project: action.project, name: trimmed };
      case 'delete':
        return { project: action.project };
    }
  }

  const nameField = (
    <label>
      分组名称
      <input
        autoFocus
        required
        maxLength={80}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
    </label>
  );
  return (
    <Modal
      title={titles[action.kind]}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="workbench-form git-project-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (disabled) return;
          setBusy(true);
          const ok = await act(`git.project.${action.kind}`, payload());
          setBusy(false);
          if (ok) saved(trimmed);
        }}
      >
        {repo ? (
          <>
            <label>
              仓库别名
              <input
                autoFocus
                maxLength={80}
                value={alias}
                placeholder={repo.name}
                onChange={(event) => setAlias(event.target.value)}
              />
            </label>
            <small>
              留空恢复原名「{repo.name}」。别名不会修改仓库路径。
              <br />
              {repo.path}
            </small>
            <div className="git-project-choice">
              {creating ? (
                nameField
              ) : (
                <label>
                  项目分组
                  <select value={project} onChange={(event) => setProject(event.target.value)}>
                    <option value="">未分组</option>
                    {groups.map((group) => (
                      <option key={group} value={group}>
                        {group}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button type="button" onClick={() => setCreating(!creating)}>
                {creating ? '选择已有分组' : '新建分组'}
              </button>
            </div>
          </>
        ) : action.kind === 'delete' ? (
          <p>删除分组「{action.project}」？组内仓库将移至「未分组」，仓库文件、别名和会话都会保留。</p>
        ) : (
          nameField
        )}
        {error && <p role="alert">{error}</p>}
        <button className={action.kind === 'delete' ? 'danger' : 'primary'} disabled={disabled}>
          {action.kind === 'delete' ? '确认删除分组' : '保存'}
        </button>
      </form>
    </Modal>
  );
}
