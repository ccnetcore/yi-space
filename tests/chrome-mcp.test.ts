import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildChromeMcpArgs,
  ChromeMcp,
  parseChromeSettings,
} from '../src/main/plugins/chrome-mcp';
import {
  isPluginToolResult,
  mcpToolResult,
  toMcpContent,
} from '../src/main/plugins/plugin-tools';
import { Plugins } from '../src/main/plugins/manager';
import { QQMail } from '../src/main/plugins/qq-mail';
import { TencentDocs } from '../src/main/plugins/tencent-docs';
import { Store } from '../src/main/store';
import { chromeModeLabel, defaultChromeSettings, isBuiltinMcp } from '../src/shared/plugins';

function writeFakeChromeMcpPackage(root: string) {
  const pkgDir = join(root, 'plugins', 'chrome-mcp', 'cli', 'node_modules', 'chrome-devtools-mcp');
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(
    join(pkgDir, 'package.json'),
    JSON.stringify({
      name: 'chrome-devtools-mcp',
      version: '1.99.0-test',
      type: 'module',
      bin: { 'chrome-devtools-mcp': './server.mjs' },
    }),
  );
  writeFileSync(
    join(pkgDir, 'server.mjs'),
    `
import { createInterface } from 'node:readline';
if (process.argv.includes('--version')) {
  process.stdout.write('1.99.0-test\\n');
  process.exit(0);
}
const rl = createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  if (req.method === 'initialize') {
    return send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: req.params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'chrome-devtools-mcp-fixture', version: '1.99.0-test' },
      },
    });
  }
  if (req.method === 'tools/list') {
    return send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          {
            name: 'take_snapshot',
            description: 'Return accessibility snapshot and server pid',
            inputSchema: { type: 'object', properties: {} },
          },
          {
            name: 'take_screenshot',
            description: 'Return a jpeg screenshot',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
    });
  }
  if (req.method === 'tools/call') {
    if (req.params?.name === 'take_snapshot') {
      return send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, argv: process.argv.slice(2) }) }],
        },
      });
    }
    if (req.params?.name === 'take_screenshot') {
      return send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [
            { type: 'text', text: 'Screenshot captured' },
            { type: 'image', mimeType: 'image/jpeg', data: 'AQIDBA==' },
          ],
        },
      });
    }
  }
  send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'Method not found' } });
});
`,
  );
}

describe('chrome-mcp plugin', () => {
  it('validates Chrome settings and builds mode-specific CLI arguments', () => {
    expect(isBuiltinMcp('chrome-mcp')).toBe(true);
    expect(chromeModeLabel(defaultChromeSettings)).toBe('独立浏览器');
    expect(chromeModeLabel({ ...defaultChromeSettings, headless: true })).toBe('独立无头浏览器');
    expect(chromeModeLabel({ ...defaultChromeSettings, mode: 'autoConnect' })).toBe('接管本机 Chrome');
    expect(chromeModeLabel({ ...defaultChromeSettings, mode: 'browserUrl' })).toBe('自定义 CDP 地址');

    const managed = parseChromeSettings({ mode: 'managed', headless: true });
    expect(managed).toEqual({ ...defaultChromeSettings, mode: 'managed', headless: true });
    const managedArgs = buildChromeMcpArgs(managed, '/tmp/profile');
    expect(managedArgs).toContain('--userDataDir');
    expect(managedArgs).toContain('/tmp/profile');
    expect(managedArgs).toContain('--headless');
    expect(managedArgs).toContain('--no-usage-statistics');
    expect(managedArgs).toContain('--screenshotFormat');
    expect(managedArgs).toContain('jpeg');

    const autoConnect = parseChromeSettings({ mode: 'autoConnect', headless: true });
    expect(autoConnect.headless).toBe(false);
    expect(buildChromeMcpArgs(autoConnect, '/tmp/profile')).toContain('--autoConnect');

    const cdp = parseChromeSettings({ mode: 'browserUrl', browserUrl: 'http://127.0.0.1:9222/' });
    expect(cdp.browserUrl).toBe('http://127.0.0.1:9222');
    expect(buildChromeMcpArgs(cdp, '/tmp/profile')).toContain('--browserUrl');

    expect(() =>
      parseChromeSettings({ mode: 'browserUrl', browserUrl: 'http://user:pass@127.0.0.1:9222' }),
    ).toThrow(/凭据/);
    expect(() =>
      parseChromeSettings({ mode: 'browserUrl', browserUrl: 'ftp://127.0.0.1:9222' }),
    ).toThrow(/http/);
    expect(() =>
      parseChromeSettings({ mode: 'managed', executablePath: '/definitely/missing/chrome' }),
    ).toThrow(/不存在/);
  });

  it('preserves MCP image blocks across PluginToolResult and MCP content conversion', () => {
    const converted = mcpToolResult([
      { type: 'text', text: 'ok' },
      { type: 'image', mimeType: 'image/jpeg', data: 'AQIDBA==' },
    ]);
    expect(isPluginToolResult(converted)).toBe(true);
    expect(converted.contentItems).toEqual([
      { type: 'inputText', text: 'ok' },
      { type: 'inputImage', imageUrl: 'data:image/jpeg;base64,AQIDBA==' },
    ]);
    expect(converted.contentItems.map(toMcpContent)).toEqual([
      { type: 'text', text: 'ok' },
      { type: 'image', mimeType: 'image/jpeg', data: 'AQIDBA==' },
    ]);
  });

  it('reuses a persistent stdio MCP session across turns and releases it on toggle-off', async () => {
    const root = mkdtempSync(join(tmpdir(), 'yi-chrome-mcp-'));
    writeFakeChromeMcpPackage(root);
    const store = new Store(root);
    const mail = new QQMail(() => '', () => {});
    const docs = new TencentDocs(() => '', () => {});
    const chrome = new ChromeMcp(
      root,
      () => store.state.plugins.find((p) => p.id === 'chrome-mcp')?.chromeSettings,
    );
    const plugins = new Plugins(store, mail, docs, undefined, undefined, undefined, chrome);
    try {
      await plugins.call('plugin.check', { id: 'chrome-mcp' });
      const checked = store.state.plugins.find((p) => p.id === 'chrome-mcp')!;
      expect(checked.installed).toBe(true);
      expect(checked.detail).toContain('1.99.0-test');

      await plugins.call('plugin.configure', {
        id: 'chrome-mcp',
        settings: { ...defaultChromeSettings, mode: 'managed' },
      });
      const configured = store.state.plugins.find((p) => p.id === 'chrome-mcp')!;
      expect(configured.enabled).toBe(true);
      expect(configured.connected).toBe(true);

      const turn1 = plugins.runtime('chat-1', 'agent', 'model', ['chrome-mcp']);
      expect(turn1.instructions).toContain('chrome_mcp_take_snapshot');
      expect(turn1.pluginTools).toHaveLength(1);
      const specs1 = await turn1.pluginTools[0].open();
      expect(specs1.map((s) => s.name)).toEqual(['chrome_mcp_take_snapshot', 'chrome_mcp_take_screenshot']);

      const snap1 = await turn1.pluginTools[0].call('chrome_mcp_take_snapshot', {});
      const firstItem = snap1.contentItems[0];
      expect(firstItem.type).toBe('inputText');
      const pid1 = JSON.parse(firstItem.type === 'inputText' ? firstItem.text : '{}').pid as number;

      const shot = await turn1.pluginTools[0].call('chrome_mcp_take_screenshot', {});
      expect(shot.success).toBe(true);
      expect(shot.contentItems).toEqual([
        { type: 'inputText', text: 'Screenshot captured' },
        { type: 'inputImage', imageUrl: 'data:image/jpeg;base64,AQIDBA==' },
      ]);

      // Closing turn 1 must keep the browser MCP process alive for turn 2.
      await turn1.pluginTools[0].close();

      const turn2 = plugins.runtime('chat-1', 'agent', 'model', ['chrome-mcp']);
      await turn2.pluginTools[0].open();
      const snap2 = await turn2.pluginTools[0].call('chrome_mcp_take_snapshot', {});
      const secondItem = snap2.contentItems[0];
      const pid2 = JSON.parse(secondItem.type === 'inputText' ? secondItem.text : '{}').pid as number;
      expect(pid2).toBe(pid1);

      const detail = (await plugins.call('plugin.detail', { id: 'chrome-mcp' })) as {
        builtin: boolean;
        endpoint: string;
      };
      expect(detail.builtin).toBe(true);
      expect(detail.endpoint).toBe(chrome.profileDir);

      // Toggling off disconnects the persistent session and invalidates old turn tools.
      await plugins.call('plugin.toggle', { id: 'chrome-mcp', enabled: false });
      await expect(turn2.pluginTools[0].call('chrome_mcp_take_snapshot', {})).rejects.toThrow(/已更改|已关闭/);
    } finally {
      await plugins.dispose();
      store.close();
    }
  });

  it('probes CDP /json/version in browserUrl mode before connecting', async () => {
    const root = mkdtempSync(join(tmpdir(), 'yi-chrome-cdp-'));
    writeFakeChromeMcpPackage(root);
    const server = createServer((req, res) => {
      if (req.url === '/json/version') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ Browser: 'Chrome/144' }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const chrome = new ChromeMcp(root, () => defaultChromeSettings);
    try {
      const configured = await chrome.configure(
        { settings: { mode: 'browserUrl', browserUrl: `http://127.0.0.1:${port}` } },
        AbortSignal.timeout(15000),
      );
      expect(configured.browserUrl).toBe(`http://127.0.0.1:${port}`);
    } finally {
      await chrome.disconnect();
      server.close();
    }
  });
});