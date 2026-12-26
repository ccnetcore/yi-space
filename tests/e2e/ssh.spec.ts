import { expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestElectron } from './launch-electron';
import { createProject } from './terminal-project-helpers';
import type { Snapshot } from '../../src/shared/types';

test('SSH management, session targets and standalone PowerShell', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace-ssh-'));
  const folder = join(root, '.ssh');
  mkdirSync(folder);
  writeFileSync(join(folder, 'id_ed25519'), 'fixture-only');
  writeFileSync(
    join(folder, 'known_hosts'),
    '[192.0.2.10]:2200 ssh-ed25519 AAAA\n[stage.example.org]:2222 ssh-rsa BBBB\n',
  );
  writeFileSync(
    join(folder, 'config'),
    'Host stage\n  HostName stage.example.org\n  User deploy\n  Port 2222\n',
  );
  const boot = join(root, 'boot.cjs');
  writeFileSync(
    boot,
    [
      "require('node:os').homedir = () => __dirname;",
      "require('electron').app.setAsDefaultProtocolClient = () => false;",
      "const {ipcMain} = require('electron');",
      'const handle = ipcMain.handle.bind(ipcMain);',
      'ipcMain.handle = (channel, fn) => handle(channel, (event, method, ...args) => {',
      "  if (channel === 'yispace:call' && method === 'clipboard.write') { global.copied = args[0]; return {ok:true, value:true}; }",
      "  if (channel === 'yispace:call' && method === 'ssh.test') return args[0].username === 'deploy' ? {ok:true,value:true} : {ok:false,error:'公钥认证失败'};",
      "  if (channel === 'yispace:call' && method === 'ssh.files') {",
      '    const {action, path} = args[0];',
      "    const names = path === '/' ? ['tmp'] : ['notes.txt', 'sample.zip'];",
      "    if (action === 'list') return {ok:true,value:{path, entries:names.map(name=>({name,directory:name==='tmp',size:5,modified:0,link:false}))}};",
      "    if (action === 'read') return {ok:true,value:{text:'hello',revision:'a'.repeat(64)}};",
      "    if (action === 'upload') return {ok:true,value:{notice:JSON.stringify([path,...args[0].paths])}};",
      "    if (action === 'drag') return {ok:true,value:{notice:'拖出 '+path}};",
      "    if (action === 'compress' && args[0].destination === '/tmp/notes.txt.zip') return {ok:true,value:{notice:'服务器缺少 zip',install:'apt install zip'}};",
      "    if (action === 'extract') return {ok:true,value:{notice:'服务器缺少 unzip',install:'apt install unzip'}};",
      "    return {ok:false,error:'不应执行其他文件操作'};",
      '  }',
      "  if (channel === 'yispace:call' && (method === 'terminal.acp.open' || method === 'terminal.acp.state'))",
      '    return {ok:true, value:{connected:true, working:false, entries:[], queued:[], approvals:[]}};',
      '  return fn(event, method, ...args);',
      '});',
      'require(' + JSON.stringify(resolve('dist/main/index.js')) + ');',
    ].join('\n'),
  );
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [boot], env });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await button('使用 API Key 登录').click();
    await button('跳过登录，直接进入').click();
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '后续我再研究看看' }).click();
    await button('终端与桌面端').click();
    await createProject(page, '测试', root);
    await button('在测试中新增').click();
    const picker = page.getByRole('dialog', { name: '新增会话 · 测试' });
    await button('SSH 服务器').click();
    await expect(button('启动')).toBeDisabled();
    await button('前往 SSH 管理').click();
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(settings.getByText(/Clash/)).toBeVisible();
    await expect(settings.locator('.ssh-history .ssh-row')).toHaveCount(1);
    await page.getByLabel('搜索 SSH 服务器').fill('192.0.2.10');
    await expect(button('一键添加')).toHaveCount(0);
    await button('添加历史主机 192.0.2.10:2200').click();
    const history = page.getByRole('dialog', { name: '添加 SSH 服务器' });
    await expect(history.getByLabel('主机地址')).toHaveValue('192.0.2.10');
    await expect(history.getByLabel('端口')).toHaveValue('2200');
    await expect(history.getByLabel('用户名')).toHaveValue('');
    const copy = history.getByRole('button', { name: /复制.*配对脚本/ });
    await expect(copy).toBeDisabled();
    await history.getByLabel('用户名').fill('test');
    await button('测试并保存').click();
    await expect(history.getByRole('alert')).toHaveText('公钥认证失败');
    expect((await snapshot()).settings.sshServers ?? []).toHaveLength(0);
    await history.getByLabel('用户名').fill('deploy');
    await copy.click();
    const script = await app.evaluate(() => (globalThis as typeof globalThis & { copied: string }).copied);
    expect(script).toContain('192.0.2.10');
    expect(script).toContain('2200');
    expect(script).toContain("'deploy'");
    expect(script).toContain('id_yispace_ed25519');
    await expect(button('测试并保存')).toBeDisabled();
    writeFileSync(join(folder, 'id_yispace_ed25519'), 'fixture-only');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(history.getByLabel('本机私钥')).toHaveValue('id_yispace_ed25519');
    await button('测试并保存').click();
    await expect(button('编辑 192.0.2.10:2200')).toBeVisible();
    await expect(button('添加历史主机 192.0.2.10:2200')).toHaveCount(0);
    await button('删除 192.0.2.10:2200').click();
    await button('确认删除').click();
    await button('一键添加').click();
    await button('编辑 stage').click();
    const editor = page.getByRole('dialog', { name: '编辑 SSH 服务器' });
    await expect(editor.locator('input[type=password]')).toHaveCount(0);
    await expect(editor.getByLabel('端口')).toHaveValue('2222');
    await editor.getByLabel('名称', { exact: true }).fill('开发机');
    await button('头像 cloud').click();
    await editor.locator('summary').click();
    await expect(editor.getByText(/ssh-keygen/)).toBeVisible();
    await button('保存').click();
    await expect(button('编辑 开发机')).toBeVisible();
    await button('添加服务器').click();
    const add = page.getByRole('dialog', { name: '添加 SSH 服务器' });
    await add.getByLabel('主机地址').fill('other.example.org');
    await add.getByLabel('用户名').fill('dev');
    await button('保存').click();
    await page.getByLabel('搜索 SSH 服务器').fill('other');
    await expect(button('编辑 开发机')).toHaveCount(0);
    await button('删除 other.example.org').click();
    await button('确认删除').click();
    await expect
      .poll(async () => (await snapshot()).settings.sshServers)
      .toEqual([
        expect.objectContaining({
          name: '开发机',
          avatar: 'cloud',
          host: 'stage.example.org',
          username: 'deploy',
        }),
      ]);
    await settings.getByRole('button', { name: '关闭面板' }).click();
    await button('在测试中新增').click();
    await button('SSH 服务器').click();
    await expect(picker.getByRole('button', { name: /开发机/ })).toBeVisible();
    await picker.getByRole('button', { name: '桌面端', exact: true }).click();
    await picker.getByRole('group', { name: '远程 AI 工具' }).getByRole('button', { name: 'Claude Code' }).click();
    await expect(picker.getByText(/claude-agent-acp/)).toBeVisible();
    await button('PowerShell').click();
    await expect(picker.getByRole('button', { name: 'PowerShell' }).locator('svg').first()).toBeVisible();
    if (process.platform === 'win32') {
      await button('启动').click();
      await expect.poll(async () => (await snapshot()).terminalProcesses[0]?.command).toBe('PowerShell');
      const record = (await snapshot()).terminals[0];
      expect(record.target).toEqual({ kind: 'powershell' });
      await page.evaluate(
        (id) => window.yispace.call('terminal.write', { id, data: 'Write-Output (21 * 2)\r' }),
        record.id,
      );
      await expect
        .poll(() =>
          page.evaluate(
            async (id) => (await window.yispace.call<{ data: string }>('terminal.buffer', id)).data,
            record.id,
          ),
        )
        .toContain('42');
    } else await button('取消').click();
    const chooseServer = async (label: string) => {
      const input = page.getByLabel(label, { exact: true });
      await input.fill('$');
      const menu = page.locator('.cap-picker:visible');
      const tabButtons = menu.locator('.cap-tabs button');
      await expect(tabButtons.locator('svg')).toHaveCount(await tabButtons.count());
      const sshTab = tabButtons.last();
      await expect(sshTab).toHaveText('SSH');
      await expect(sshTab.locator('svg')).toHaveAttribute('stroke', 'currentColor');
      await sshTab.click();
      await menu.getByRole('option', { name: /开发机/ }).click();
      await expect(input).toHaveValue('');
      await expect(page.locator('.cap-chips:visible')).toContainText('开发机');
    };
    await button('在测试中新增').click();
    await button('启动').click();
    await chooseServer('ACP 编程指令');
    await button('在测试中新增').click();
    await button('SSH 服务器').click();
    await picker.getByRole('button', { name: '桌面端', exact: true }).click();
    await picker.getByRole('button', { name: /开发机/ }).click();
    await button('启动').click();
    const files = page.getByLabel('SSH 文件管理');
    const address = files.getByLabel('远程目录');
    await expect(address).toHaveValue('/');
    const uploadFolder = join(root, '上传目录');
    const uploadFile = join(root, '上传文件.txt');
    mkdirSync(uploadFolder);
    writeFileSync(uploadFile, 'test');
    const bounds = (await files.getByText('tmp', { exact: true }).boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await cdp.send('Input.dispatchDragEvent', {
        type, x: bounds.x + 3, y: bounds.y + 3,
        data: { items: [], files: [uploadFile, uploadFolder], dragOperationsMask: 1 },
      });
    }
    await cdp.detach();
    await expect(files.getByRole('status')).toHaveText(JSON.stringify(['/tmp', uploadFile, uploadFolder]));
    await files.getByText('tmp', { exact: true }).click();
    await expect(address).toHaveValue('/tmp');
    await files.getByText('notes.txt').dispatchEvent('dragstart');
    await expect(files.getByRole('status')).toHaveText('拖出 /tmp/notes.txt');
    await files.getByText('notes.txt', { exact: true }).click();
    await expect(page.getByLabel('文件内容')).toHaveValue('hello');
    await page.getByRole('dialog', { name: '编辑文件' }).getByText('取消').click();
    await files.getByText('notes.txt').click({ button: 'right' });
    await page.getByRole('menu', { name: 'SSH 文件操作' }).getByText('压缩…').click();
    const compress = page.getByRole('dialog', { name: '压缩', exact: true });
    await compress.getByText('.zip', { exact: true }).click();
    await expect(compress.getByLabel('压缩包名')).toHaveValue('notes.txt.zip');
    await compress.getByText('确定').click();
    const install = page.getByRole('dialog', { name: '需要安装服务器命令' });
    await expect(install.locator('code')).toHaveText('apt install zip');
    await install.getByText('关闭', { exact: true }).click();
    await files.getByText('sample.zip').click({ button: 'right' });
    await page.getByRole('menu', { name: 'SSH 文件操作' }).getByText('解压到…').click();
    await page.getByRole('dialog', { name: '解压到' }).getByText('确定').click();
    await expect(install.locator('code')).toHaveText('apt install unzip');
    await install.getByText('复制安装命令').click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as typeof globalThis & { copied: string }).copied))
      .toBe('apt install unzip');
    await address.fill('/var/../');
    await address.press('Enter');
    await expect(address).toHaveValue('/');
    await button('隐藏 SSH 文件').click();
    await expect(files).not.toBeVisible();
    const chatId = await page.evaluate(async () => {
      const agent = await window.yispace.call<{ id: string }>('agent.save', { name: '测试伙伴' });
      return (await window.yispace.call<{ id: string }>('conversation.direct', agent.id)).id;
    });
    await button('聊天').click();
    await page.locator('[data-conversation-id="' + chatId + '"] .conversation-open').click();
    await chooseServer('消息输入');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
