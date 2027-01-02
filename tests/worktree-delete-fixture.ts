import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export function worktreeFixture() {
  const temp = realpathSync(tmpdir());
  const root = mkdtempSync(join(temp, 'YiSpace-delete-'));
  const main = join(root, '主项目');
  const path = join(root, '项目 [审阅]');
  const data = join(root, 'data');
  const branch = 'review/本地';
  mkdirSync(main);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=test',
        '-c',
        'user.email=test@example.invalid',
        ...args,
      ],
      {
        cwd,
        env: { ...env, GIT_CONFIG_GLOBAL: join(root, 'isolated-config'), GIT_CONFIG_NOSYSTEM: '1' },
        windowsHide: true,
        encoding: 'utf8',
      },
    ).trimEnd();
  git(main, 'init', '-q', '-b', 'main');
  writeFileSync(join(main, 'source.txt'), 'base');
  writeFileSync(join(main, '.gitignore'), 'ignored/\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'base');
  git(main, 'worktree', 'add', '-q', '-b', branch, '--', path);
  const branches = () => git(main, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split(/\r?\n/);
  const dispose = () => {
    if (
      realpathSync(root) !== root ||
      dirname(root) !== temp ||
      !basename(root).startsWith('YiSpace-delete-')
    )
      throw new Error('Unexpected fixture path');
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };
  return { root, main, path, data, branch, git, branches, dispose };
}
