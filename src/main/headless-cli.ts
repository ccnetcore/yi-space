import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { CLIENT_VERSION } from '../shared/client-identity';
import { DEFAULT_WEB_ORIGIN } from '../shared/remote-host';
import { setListenEnabled } from './headless-config';

const root = resolve(__dirname, '../..');
const config = process.env.YISPACE_CONFIG || '/etc/yispace/headless.yaml';
const socketPath = process.env.YISPACE_ADMIN_SOCKET || '/run/yispace/control.sock';
const help = `YiSpace Linux ${CLIENT_VERSION}
  yispace login [--stdin | --reuse]       配置意心 AI 聊天（隐藏输入 / 标准输入 / 复用已存密钥）
  yispace login status                    查看聊天配置状态，不显示密钥
  yispace -v | --version                   查看安装版本
  yispace start | stop | restart | status  管理 systemd 服务
  yispace enable | disable                 开关服务开机自启
  yispace status --json                    查看运行版本、WS 和 Web 状态
  yispace logs [-f]                        查看最近日志 / 跟随日志
  yispace doctor | config check            检测环境 / 校验配置文件
  yispace ws status | enable | disable     查看监听或修改 YAML（修改时重启运行中的服务）
  yispace pair [status | cancel]           生成一次性配对码 / 查看有效期 / 作废
  yispace devices [revoke <ID>]            列出已配对设备 / 撤销设备
  yispace web setup [--stdin]              配置并连接 Web（交互 / 标准输入 JSON）
  yispace web enable | disable | status    启用 / 关闭 / 查看 Web 发布状态和授权有效期
  yispace web url | password | forget      查看地址 / 重置密码 / 删除本机 Web 配置
  yispace web work enable | disable        开关 Web 工作台访问权限
  yispace update --file <包.tar.gz>         手动更新，需同目录校验文件
服务管理和私有信息请使用 sudo。配对码及新生成的密码仅在对应命令中输出。`;

function run(file: string, args: string[]) {
  const result = spawnSync(file, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  return result.status === 0;
}

async function promptSetup(kind: 'web' | 'login') {
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw new Error(`请在终端交互配置，或使用 ${kind === 'login' ? 'login' : 'web setup'} --stdin`);
  let hidden = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) process.stderr.write(chunk);
      done();
    },
  });
  const input = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const secret = async (label: string) => {
    process.stderr.write(label);
    hidden = true;
    try {
      return await input.question('');
    } finally {
      hidden = false;
      process.stderr.write('\n');
    }
  };
  try {
    if (kind === 'login') return { apiKey: await secret('意心 AI API Key: ') };
    const origin =
      (await input.question(`Web 服务根地址 [${DEFAULT_WEB_ORIGIN}]: `)).trim() || DEFAULT_WEB_ORIGIN;
    const username = await input.question('登录用户名: ');
    const invite = await secret('Web 服务授权码: ');
    const password = (await secret('登录密码（留空自动生成）: ')) || undefined;
    return { origin, username, invite, password };
  } finally {
    input.close();
  }
}

function readSetup() {
  try {
    return JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    throw new Error('标准输入应为包含 origin、username、invite 和可选 password 的 JSON 对象');
  }
}

function callHost(payload: object) {
  const body = JSON.stringify(payload);
  return new Promise<unknown>((done, reject) => {
    const client = request(
      {
        socketPath,
        method: 'POST',
        agent: false,
        headers: { 'Content-Length': Buffer.byteLength(body), 'Content-Type': 'application/json' },
      },
      (response) => {
        let content = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          content += chunk;
        });
        response.on('error', reject);
        response.on('end', () => {
          try {
            const result = JSON.parse(content);
            if (response.statusCode !== 200) reject(new Error(result.error || '管理命令失败'));
            else done(result);
          } catch {
            reject(new Error('管理服务响应无效，请检查输入大小与服务版本'));
          }
        });
      },
    );
    client.setTimeout(30000, () => client.destroy(new Error('管理请求超时')));
    client.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EACCES') reject(new Error('无权访问本机管理接口，请使用 sudo'));
      else if (['ENOENT', 'ECONNREFUSED'].includes(error.code ?? ''))
        reject(new Error('管理接口未运行，请检查 systemctl status yispace'));
      else reject(error);
    });
    client.end(body);
  });
}

async function main(args: string[]) {
  const command = args.join(' ');
  if (['-v', '--version', 'version'].includes(command)) return console.log(CLIENT_VERSION);
  if (!args.length || ['-h', '--help', 'help'].includes(command)) return console.log(help);
  if (['start', 'stop', 'restart', 'enable', 'disable'].includes(command))
    return run('systemctl', [command, 'yispace.service']);
  if (command === 'ws enable' || command === 'ws disable') {
    const enabled = command === 'ws enable';
    if (setListenEnabled(config, enabled)) {
      console.log(`已保存 listen.enabled: ${enabled}，正在重启运行中的服务`);
      return run('systemctl', ['try-restart', 'yispace.service']);
    }
    return console.log(`配置已为 listen.enabled: ${enabled}，未重启服务`);
  }
  if (command === 'logs' || command === 'logs -f')
    return run('journalctl', ['-u', 'yispace.service', '-n', '100', '--no-pager', ...args.slice(1)]);
  if (command === 'status' && !run('systemctl', ['--no-pager', 'status', 'yispace.service'])) return;
  if (command === 'config check' || command === 'doctor') {
    if (command === 'doctor') {
      console.log(
        `YiSpace ${CLIENT_VERSION} · ${process.platform}/${process.arch} · Node.js ${process.version}`,
      );
      if (process.platform !== 'linux' || process.arch !== 'x64' || !process.versions.node.startsWith('24.'))
        throw new Error('需要 Linux x64 和 Node.js 24');
      execFileSync(
        process.execPath,
        [
          '-e',
          "require('node:sqlite'); require('node-pty').spawn('/bin/true', []).onExit(({exitCode}) => process.exit(exitCode))",
        ],
        { cwd: root, timeout: 5000 },
      );
      if (!run('systemctl', ['is-active', 'yispace.service'])) return;
    }
    return run(process.execPath, [join(__dirname, 'headless.js'), '--config', config, '--check-config']);
  }
  if (args[0] === 'update') {
    if (args.length !== 3 || args[1] !== '--file' || !args[2])
      throw new Error('用法：yispace update --file <包.tar.gz>');
    return run('/bin/bash', [join(root, 'install.sh'), '--update', '--file', resolve(args[2])]);
  }
  let payload: object;
  if (command === 'login' || command === 'login --stdin') {
    const apiKey = (command === 'login' ? (await promptSetup('login')).apiKey : readFileSync(0, 'utf8'))?.trim();
    if (!apiKey || /\s/.test(apiKey) || apiKey.length > 2000) throw new Error('请提供单个有效的 API Key');
    payload = { command: 'login', apiKey };
  } else if (command === 'web setup' || command === 'web setup --stdin') {
    const setup = command.endsWith('--stdin') ? readSetup() : await promptSetup('web');
    payload = { command: 'web setup', setup };
  } else if (args.length === 3 && args[0] === 'devices' && args[1] === 'revoke') {
    payload = { command: 'devices revoke', deviceId: args[2] };
  } else if (
    [
      'status',
      'status --json',
      'login status',
      'login --reuse',
      'ws status',
      'devices',
      'pair',
      'pair status',
      'pair cancel',
      'web status',
      'web url',
      'web password',
      'web enable',
      'web disable',
      'web forget',
      'web work enable',
      'web work disable',
    ].includes(command)
  ) {
    payload = { command: command === 'status --json' ? 'status' : command };
  } else throw new Error('未知命令或参数，请运行 yispace --help');
  const result = await callHost(payload);
  console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : '命令执行失败');
  process.exitCode = 1;
});
