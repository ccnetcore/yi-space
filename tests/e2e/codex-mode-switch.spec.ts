import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../../src/main/store';
import { LocalTools } from '../../src/main/local-tools';
import type { Snapshot } from '../../src/shared/types';
import type { TerminalRecord } from '../../src/shared/workbench';
import { codexSessionFixture } from '../fixtures/codex-session';
import { launchTestElectron } from './launch-electron';

test('real Codex switches modes with native storage while a legacy private index has an active backfill', async () => {
  test.setTimeout(120000);
  const detected = await new LocalTools().inspect();
  test.skip(!detected.codex || !detected.adapter, 'Requires the installed Codex CLI and codex-acp');
  const fixture = await codexSessionFixture(1);
  let app: Awaited<ReturnType<typeof launchTestElectron>> | undefined;
  try {
    const data = join(fixture.root, 'data');
    const privateState = join(data, 'terminal-state', 'switch');
    mkdirSync(privateState, { recursive: true });
    const stateName = readdirSync(fixture.home).find((name) => /^state_\d+\.sqlite$/.test(name))!;
    const privateDb = join(privateState, stateName);
    const source = new DatabaseSync(join(fixture.home, stateName), { readOnly: true });
    try {
      source.prepare('VACUUM INTO ?').run(privateDb);
    } finally {
      source.close();
    }
    const stale = new DatabaseSync(privateDb);
    stale
      .prepare("UPDATE backfill_state SET status = 'running', updated_at = ?")
      .run(Math.floor(Date.now() / 1000));
    stale.close();
    writeFileSync(
      join(fixture.home, 'config.toml'),
      [
        'model = "fixture"',
        'model_provider = "yibot"',
        'check_for_update_on_startup = false',
        '[model_providers.yibot]',
        'name = "LOCAL FIXTURE"',
        `base_url = ${JSON.stringify(fixture.baseUrl)}`,
        'wire_api = "responses"',
        'requires_openai_auth = false',
        'supports_websockets = false',
        `[projects.${JSON.stringify(fixture.workspace)}]`,
        'trust_level = "trusted"',
      ].join('\n'),
    );
    const store = new Store(data);
    store.mutate((state) => {
      state.settings.onboarded = true;
      state.terminalProjects.push({ id: 'project', name: '切换测试', workspace: fixture.workspace });
      state.terminals.push({
        id: 'switch',
        name: 'Codex 1',
        engine: 'codex',
        projectId: 'project',
        mode: 'terminal',
        workspace: fixture.workspace,
        sessionId: fixture.legacy.id,
        createdAt: 1,
        updatedAt: 1,
      });
      state.settings.terminalTabs = { ids: ['switch'], selected: 'switch' };
    });
    store.close();
    const env = { ...process.env, CODEX_HOME: fixture.home, YISPACE_DATA_DIR: data } as Record<
      string,
      string
    >;
    for (const key of [
      'ELECTRON_RUN_AS_NODE',
      'CODEX_SQLITE_HOME',
      'CODEX_CONFIG',
      'OPENAI_API_KEY',
      'CODEX_API_KEY',
    ])
      delete env[key];
    app = await launchTestElectron({ args: [resolve('.')], env });
    const page = await app.firstWindow();
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    const buffer = () =>
      page.evaluate(() => window.yispace.call<{ data: string }>('terminal.buffer', 'switch'));
    const requests = fixture.requests.length;
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await expect.poll(async () => (await buffer()).data, { timeout: 30000 }).toContain('LEGACY-123');
    await page.getByRole('button', { name: '切换到桌面端' }).click();
    await expect
      .poll(
        async () => (await snapshot()).terminalProcesses.find((item) => item.id === 'switch')?.acpConnected,
        { timeout: 30000 },
      )
      .toBe(true);
    await expect(page.locator('.acp-user')).toContainText('LEGACY-123');
    expect((await snapshot()).terminals[0]).toMatchObject({ mode: 'acp', sessionId: fixture.legacy.id });
    await page.getByRole('button', { name: '切换到终端' }).click();
    await expect(page.locator('.xterm')).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => (await buffer()).data, { timeout: 30000 }).toContain('LEGACY-123');
    expect((await snapshot()).terminals[0]).toMatchObject({ mode: 'terminal', sessionId: fixture.legacy.id });
    expect(fixture.requests).toHaveLength(requests);
    const unchanged = new DatabaseSync(privateDb, { readOnly: true });
    try {
      expect(unchanged.prepare('SELECT status FROM backfill_state').get()?.status).toBe('running');
    } finally {
      unchanged.close();
    }
    await page.evaluate(() => window.yispace.call('terminal.delete', 'switch'));
    expect(existsSync(fixture.legacy.path)).toBe(true);
    expect(existsSync(join(fixture.home, stateName))).toBe(true);
    const empty = await page.evaluate(() =>
      window.yispace.call<TerminalRecord>('terminal.session.create', {
        projectId: 'project',
        engine: 'codex',
        mode: 'terminal',
      }),
    );
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              (id) => window.yispace.call<{ data: string }>('terminal.buffer', id),
              empty.id,
            )
          ).data,
        { timeout: 30000 },
      )
      .toContain('fixture');
    expect((await snapshot()).terminals[0].sessionId).toBeUndefined();
    await page.getByRole('button', { name: '切换到桌面端' }).click();
    await expect
      .poll(
        async () => (await snapshot()).terminalProcesses.find((item) => item.id === empty.id)?.acpConnected,
        { timeout: 30000 },
      )
      .toBe(true);
    expect((await snapshot()).terminals[0]).toMatchObject({ id: empty.id, mode: 'acp' });
    expect((await snapshot()).terminals[0].sessionId).toBeUndefined();
    expect(fixture.requests).toHaveLength(requests);
  } finally {
    await app?.close();
    await fixture.close();
  }
});
