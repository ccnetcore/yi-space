import { expect, test } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import { launchTestElectron } from './launch-electron';

test('a selected GitLab MCP survives a slow startup connection without exposing its token', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-gitlab-session-'));
  const data = join(root, 'data');
  const store = new Store(data);
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.settings.autoStartBuiltinPlugins = true;
    state.conversations.push({
      id: 'demo',
      kind: 'group',
      name: 'GitLab',
      members: [],
      leaderId: '',
      avatar: '',
      replyMode: 'mentions',
      createdAt: 1,
      updatedAt: 1,
      readSeq: 0,
    });
  });
  store.close();
  const boot = join(root, 'boot.cjs');
  writeFileSync(
    boot,
    `const {app} = require('electron'); app.setPath('userData', ${JSON.stringify(join(root, 'profile'))});
     app.setAsDefaultProtocolClient = () => false; require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const launch = () => launchTestElectron({ args: [boot], env });
  let resume!: () => void;
  const reconnect = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const token = 'fixture-gitlab-token';
  let logins = 0;
  const fixtures: Record<string, object> = {
    '/lab/api/v4/user': { id: 7 },
    '/lab/api/v4/projects/42': { id: 42, path_with_namespace: 'team/demo', default_branch: 'main' },
    '/lab/api/v4/projects/42/repository/branches/main': {
      name: 'main',
      protected: true,
      default: true,
      commit: { id: 'a'.repeat(40) },
    },
  };
  const server = createServer(async (request, response) => {
    const route = request.url ?? '';
    if (request.method !== 'GET' || request.headers['private-token'] !== token || !fixtures[route]) {
      response.writeHead(403).end();
      return;
    }
    if (route.endsWith('/user') && ++logins > 1) await reconnect;
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(fixtures[route]));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await page.getByRole('button', { name: '插件', exact: true }).click();
    await page.getByRole('button', { name: 'MCP', exact: true }).click();
    const card = page.getByRole('article', { name: 'GitLab MCP' });
    await card.getByRole('button', { name: '配置插件' }).click();
    const wizard = page.getByRole('dialog', { name: 'GitLab MCP设置' });
    await wizard.getByRole('button', { name: '下一步' }).click();
    await wizard.getByLabel(/实例根地址/).fill(`http://127.0.0.1:${address.port}/lab`);
    await wizard.getByLabel(/明文传输/).check();
    await wizard.getByLabel('项目路径或数字 ID').fill('42');
    await expect(wizard.getByLabel('授权范围')).toHaveValue('read');
    await wizard.getByLabel('GitLab Token').fill(token);
    await wizard.getByRole('button', { name: '验证并开启' }).click();
    await wizard.getByRole('button', { name: '完成' }).click();
    await page.getByRole('button', { name: '聊天', exact: true }).click();
    const openChat = () => page.locator('[data-conversation-id=demo] .conversation-open').click();
    await openChat();
    await page.getByLabel('消息输入', { exact: true }).fill('$GitLab');
    await page.getByRole('option', { name: /GitLab MCP/ }).click();
    await expect(page.locator('.cap-chips')).toContainText('GitLab MCP');
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(token);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await openChat();
    await expect(page.locator('.cap-chips')).toContainText('正在恢复');
    resume();
    await expect(page.locator('.cap-chips')).toContainText('GitLab MCP');
    await page.locator('.cap-chips button').click();
    await expect(page.locator('.cap-chips')).toHaveCount(0);
  } finally {
    resume();
    server.close();
    await app.close().catch(() => {});
  }
});
