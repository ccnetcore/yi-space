import { test, expect } from '@playwright/test';
import { buildSync } from 'esbuild';

test.use({ channel: process.platform === 'win32' ? 'msedge' : undefined });

test('push waits for the selected repository and ignores a previous push finishing late', async ({
  page,
}) => {
  const requests: string[] = [];
  const actions: unknown[] = [];
  let releaseStatus: () => void;
  let releasePush: () => void;
  const slowStatus = new Promise<void>((resolve) => (releaseStatus = resolve));
  const slowPush = new Promise<void>((resolve) => (releasePush = resolve));
  await page.route('**/*', (route) => route.abort());
  await page.exposeFunction('callGit', async (method: string, value: string | { id: string }) => {
    if (method === 'tools.inspect') return { git: 'git' };
    if (method === 'git.status' && typeof value === 'string') {
      requests.push(value);
      if (value === 'B') await slowStatus;
      return {
        branch: `main-${value}`,
        user: {},
        files: [],
        commits: [],
        branches: [],
        stashes: [],
        remotes: [{ name: `release-${value}`, url: 'local' }],
      };
    }
    if (method === 'git.action' && typeof value === 'object') {
      actions.push(value);
      if (value.id === 'B') await slowPush;
      return 'done';
    }
    throw new Error(method);
  });
  const fixture = buildSync({
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: `
        import { createRoot } from 'react-dom/client';
        import { GitPage } from './src/renderer/git-page';
        const root = createRoot(document.body.appendChild(document.createElement('div')));
        const repositories = ['A', 'B'].map(id => ({ id, name: id, path: '/fixture/' + id }));
        window.yispace = { call: window.callGit };
        window.selectRepo = id => root.render(<GitPage active state={{ settings: {}, repositories }}
          act={() => {}} target={{ id }} workspaceFiles={{ current: null }} />);
        window.selectRepo('A');`,
    },
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    bundle: true,
    write: false,
  });
  await page.addScriptTag({ content: fixture.outputFiles[0].text });
  const push = page.getByRole('button', { name: '推送', exact: true });
  const remote = page.getByLabel('远程名称');
  const confirm = page.getByRole('button', { name: '确认' });
  await push.click();
  await expect(remote).toHaveValue('release-A');
  await page.evaluate("window.selectRepo('B')");
  await expect.poll(() => requests.at(-1)).toBe('B');
  await expect(remote).toHaveCount(0);
  await expect(push).toBeDisabled();
  releaseStatus!();
  await push.click();
  await expect(remote).toHaveValue('release-B');
  await confirm.click();
  await expect.poll(() => actions).toEqual([{ id: 'B', action: 'push', remote: 'release-B' }]);
  await page.evaluate("window.selectRepo('A')");
  await expect(page.locator('.git-current-branch')).toHaveText('main-A');
  const beforeCompletion = requests.length;
  releasePush!();
  await push.click();
  await expect(remote).toHaveValue('release-A');
  expect(requests.slice(beforeCompletion)).not.toContain('B');
  await confirm.click();
  await expect.poll(() => actions.at(1)).toEqual({ id: 'A', action: 'push', remote: 'release-A' });
});
