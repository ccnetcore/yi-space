import { launchTestElectron } from './launch-electron';
import { test, expect, type Locator } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';

async function expectSwitchTrack(control: Locator, checked: boolean) {
  const track = control.locator('.plugin-switch-track');
  expect(await track.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight])).toEqual([32, 18]);
  await expect.poll(() => track.evaluate((el) => {
    const knob = getComputedStyle(el, '::after');
    return knob.transform === 'none' ? 0 : new DOMMatrix(knob.transform).m41;
  })).toBeCloseTo(checked ? 14 : 0, 1);
  expect(await track.evaluate((el) => {
    const root = document.documentElement;
    const previous = root.dataset.theme;
    try {
      return ['light', 'dark'].every((theme) => {
        root.dataset.theme = theme;
        return getComputedStyle(el).backgroundColor !== getComputedStyle(el, '::after').backgroundColor;
      });
    } finally {
      root.dataset.theme = previous;
    }
  })).toBe(true);
}

test('manages native skills and MCP only in the chosen project and engine',async()=>{
  const root=mkdtempSync(join(tmpdir(),'yi-native-manager-'));
  const workspace=join(root,'workspace');
  const source=join(root,'demo-skill');
  mkdirSync(workspace);mkdirSync(source);
  writeFileSync(join(source,'SKILL.md'),'---\nname: demo-skill\n---\ndemo');
  const store=new Store(root);
  store.mutate(state=>{
    state.settings.onboarded=true;state.settings.learning={accepted:true};
    state.terminalProjects.push({id:'demo',name:'Demo',workspace});
  });
  store.close();
  const env={...process.env,YISPACE_DATA_DIR:root} as Record<string,string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app=await launchTestElectron({args:[resolve('.')],env});
  try{
    await app.evaluate(({dialog},folder)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});
      dialog.showMessageBox=async()=>({response:1,checkboxChecked:false});
    },source);
    const page=await app.firstWindow();
    await page.getByRole('button',{name:'插件',exact:true}).click();
    await page.getByRole('button',{name:'Skills',exact:true}).click();
    await page.getByLabel('安装范围').selectOption('demo');
    await page.getByRole('button',{name:'导入技能',exact:true}).click();
    await expect(page.locator('.native-entry strong')).toHaveText('demo-skill');
    await page.locator('.native-entry').first().click();
    const skillDetail = page.getByRole('dialog', { name: /demo-skill/ });
    await expect(skillDetail).toContainText('demo');
    await skillDetail.getByRole('button', { name: '编辑技能' }).click();
    await skillDetail.getByLabel('技能说明（SKILL.md）').fill('---\nname: demo-skill\n---\nedited-demo');
    await skillDetail.getByRole('button', { name: '保存修改' }).click();
    await expect.poll(()=>readFileSync(join(workspace,'.agents/skills/demo-skill/SKILL.md'),'utf8')).toContain('edited-demo');
    await skillDetail.getByLabel('复制 demo-skill 到').selectOption('claudeCode');
    await expect.poll(()=>readFileSync(join(workspace,'.claude/skills/demo-skill/SKILL.md'),'utf8')).toContain('edited-demo');
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'MCP',exact:true}).click();
    await expect(page.getByLabel('安装范围')).toHaveValue('demo');
    await page.getByRole('article', { name: 'GitHub MCP' }).click();
    const ghDetail = page.getByRole('dialog', { name: /GitHub MCP/ });
    await expect(ghDetail).toContainText('内置只读');
    await expect(ghDetail.getByRole('button', { name: /编辑/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'添加 MCP'}).click();
    await page.getByLabel('MCP JSON').fill(JSON.stringify({mcpServers:{fixture:{command:'fixture-command'}}}));
    await page.getByRole('button',{name:'保存配置'}).click();
    await expect(page.locator('.native-entry strong')).toHaveText('fixture');
    await page.locator('.native-entry').first().click();
    const mcpDetail = page.getByRole('dialog', { name: /fixture/ });
    await expect(mcpDetail).toContainText('fixture-command');
    await mcpDetail.getByRole('button', { name: '编辑配置' }).click();
    await mcpDetail.getByLabel('MCP JSON').fill(JSON.stringify({mcpServers:{fixture:{command:'fixture-updated'}}}));
    await mcpDetail.getByRole('button', { name: '保存配置' }).click();
    await expect.poll(()=>readFileSync(join(workspace,'.codex/config.toml'),'utf8')).toContain('fixture-updated');
    await mcpDetail.getByRole('button',{name:'移除'}).click();
    await expect(page.locator('.native-empty')).toBeVisible();
    expect(readFileSync(join(workspace,'.codex/config.toml'),'utf8')).not.toContain('fixture');
  }finally{await app.close();}
});

test('hides legacy custom skills, aligns search inputs and keeps dollar selections scoped to the current chat', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-plugins-ui-')),
    home = join(root, 'home'),
    source = join(root, 'imported');
  mkdirSync(home);
  mkdirSync(source);
  writeFileSync(join(source, 'SKILL.md'), '---\nname: 导入的技能\ndescription: 测试技能说明\n---\n测试');
  const store = new Store(root);
  store.mutate((s) => {
    s.settings.onboarded = true;
    s.settings.learning = { accepted: true };
    for (const id of ['one', 'two'])
      s.conversations.push({
        id,
        name: id,
        kind: 'group',
        replyMode: 'mentions',
        avatar: '',
        members: [],
        leaderId: '',
        readSeq: 0,
        createdAt: 1,
        updatedAt: 1,
      });
  });
  store.close();
  const env = {
    ...process.env,
    YISPACE_DATA_DIR: root,
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: join(home, '.codex'),
  } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    const setProvider = (apiKey: string) => page.evaluate((key) => window.yispace.call('provider.save', {
      name: 'test', baseUrl: 'http://127.0.0.1:12345/v1', apiKey: key, models: ['test'], defaultModel: 'test',
    }), apiKey);
    const nav = page.getByRole('button', { name: '插件', exact: true });
    await nav.click();
    await setProvider('fixture-first');
    await expect(page.getByText('YiSpace 官方内置插件')).toHaveCount(3);
    expect(
      await page
        .locator('.plugin-title img')
        .evaluateAll((items) => items.every((img) => (img as HTMLImageElement).naturalWidth > 0)),
    ).toBe(true);
    await expect(page.getByRole('switch', { name: '开启QQ 邮箱' })).not.toBeChecked();
    await expectSwitchTrack(page.getByRole('switch', { name: '开启QQ 邮箱' }), false);
    await expect(page.getByRole('checkbox', { name: /启动 YiSpace/ })).not.toBeChecked();

    const checkSearchAligned = async () => {
      const diff = await page.locator('.native-search').evaluate((el) => {
        const icon = el.querySelector('svg')!.getBoundingClientRect();
        const input = el.querySelector('input')!.getBoundingClientRect();
        const inputMarginTop = parseFloat(getComputedStyle(el.querySelector('input')!).marginTop);
        return {
          centerDelta: Math.abs(icon.y + icon.height / 2 - (input.y + input.height / 2)),
          inputMarginTop,
        };
      });
      expect(diff.inputMarginTop).toBe(0);
      expect(diff.centerDelta).toBeLessThanOrEqual(1.5);
    };

    await page.getByRole('button', { name: 'Skills', exact: true }).click();
    await expect(page.locator('.legacy-skills')).toHaveCount(0);
    await expect(page.getByText('旧版自定义技能')).toHaveCount(0);
    await checkSearchAligned();

    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, source);
    await page.getByRole('button', { name: '导入技能', exact: true }).click();
    await expect(page.getByRole('article', { name: '导入的技能' })).toBeVisible();

    const pluginTabs = page.locator('.plugins-page > header .cap-tabs button');
    await expect(pluginTabs.locator('svg')).toHaveCount(3);
    await page.getByRole('button', { name: 'MCP', exact: true }).click();
    await checkSearchAligned();

    const chat = async (id: string) => {
      await page.getByRole('button', { name: '聊天', exact: true }).click();
      await page.locator('[data-conversation-id="' + id + '"] .conversation-open').click();
    };
    await chat('one');
    await expect(page.getByRole('button', { name: '会话插件', exact: true })).toHaveCount(0);
    const controls = page.locator('.composer-tools .row > .icon-button');
    expect(await controls.evaluateAll(buttons => buttons.slice(0, 3).map(button => button.getAttribute('aria-label'))))
      .toEqual(['添加图片或文件', '@成员', '选择会话插件']);
    const icons = await controls.evaluateAll(buttons => buttons.slice(0, 3).map(button => {
      const rect = button.querySelector('svg')!.getBoundingClientRect();
      return [rect.width, rect.height, rect.y + rect.height / 2];
    }));
    expect(icons[2]).toEqual(icons[0]);
    expect(icons[2]).toEqual(icons[1]);
    await page.getByRole('button', { name: '选择会话插件' }).click();
    await page.locator('.cap-picker').getByRole('button', { name: '扩展' }).click();
    const logos = page.locator('.cap-picker img.plugin-logo');
    await expect(logos).toHaveCount(3);
    expect(await logos.evaluateAll(images => images.every(image => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
    await page.keyboard.press('Escape');
    const input = page.getByLabel('消息输入', { exact: true });
    await input.click();
    await page.keyboard.type('$');
    await expect(page.locator('.cap-picker')).toBeVisible();
    await input.press('Escape');
    await expect(page.locator('.cap-picker')).toHaveCount(0);
    await page.keyboard.type('abc');
    await expect(page.locator('.cap-picker')).toHaveCount(0);
    await input.fill('1');
    await input.press('End');
    await page.keyboard.type('$');
    await expect(page.locator('.cap-picker')).toBeVisible();
    await input.fill('$导入的技能');
    await expect(page.getByRole('option', { name: /导入的技能/ })).toBeVisible();
    await input.press('Enter');
    await expect(page.locator('.cap-chips')).toContainText('导入的技能');
    await expect(input).toHaveValue('$导入的技能 ');
    await expect(page.locator('.chat-mention-backdrop mark.is-capability')).toHaveText('$导入的技能');
    const send = async (text: string) => {
      await input.fill(text);
      await input.press('Enter');
      await expect(input).toHaveValue('');
      return page.evaluate(async (text) => {
        const state = await window.yispace.call<Snapshot>('snapshot');
        return state.messages.find((message) => message.text === text)?.capabilityNames;
      }, text);
    };
    expect(await send('第一轮')).toEqual(['导入的技能']);
    await expect(page.locator('.cap-chips')).toContainText('导入的技能');
    expect(await send('第二轮')).toEqual(['导入的技能']);
    await chat('two');
    await expect(page.locator('.cap-chips')).toHaveCount(0);
    await chat('one');
    await expect(page.locator('.cap-chips')).toContainText('导入的技能');
    await page.reload();
    await chat('one');
    await expect(page.locator('.cap-chips')).toContainText('导入的技能');
    await page.locator('.cap-chips button').click();
    await page.reload();
    await chat('one');
    await expect(page.locator('.cap-chips')).toHaveCount(0);
    expect(await send('手动移除后')).toBeUndefined();
    await input.fill('$导入的技能');
    await page.getByRole('option', { name: /导入的技能/ }).click();
    await expect(page.locator('.cap-chips')).toContainText('导入的技能');
    await setProvider('fixture-second');
    await input.fill('');
    await expect(page.locator('.cap-chips')).toHaveCount(0);
    await input.fill('$导入的技能');
    await page.getByRole('option', { name: /导入的技能/ }).click();
    await expect(page.locator('.cap-chips')).toContainText('导入的技能');
    await chat('two');
    await page.evaluate(async () => {
      const catalog = await window.yispace.call<{ name: string; id: string; engine: string }[]>('capability.list', { conversationId: 'one' });
      const { id, engine } = catalog.find((item) => item.name === '导入的技能')!;
      await window.yispace.call('capability.toggle', { id, engine, kind: 'skill', enabled: false });
    });
    await chat('one');
    await expect(page.locator('.cap-chips')).toHaveCount(0);
    expect(await send('技能失效后')).toBeUndefined();
  } finally {
    await app.close();
  }
});

test('guides meeting installation, QQ protocol setup and official Tencent Docs token verification', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-plugin-wizard-'));
  const store = new Store(root);
  store.mutate((s) => {
    s.settings.onboarded = true;
    s.settings.learning = { accepted: true };
  });
  store.close();
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(join(root, 'tmeet.exe'), '');
  writeFileSync(
    bootstrap,
    [
      "const cp = require('node:child_process'), {promisify} = require('node:util');",
      'const real = cp.execFile, run = promisify(real); let installed = false, loggedIn = false, installs = 0, logins = 0;',
      'cp.execFile = (...args) => real(...args);',
      'cp.execFile[promisify.custom] = async (file, args, opts) => {',
      " if (args.some(s => s.includes('@tencentcloud/tmeet'))) { if (++installs === 1) { while(!require('fs').existsSync(require('path').join(__dirname,'finish-install'))) await new Promise(r=>setTimeout(r,50)); throw Object.assign(Error('fixture'),{code:1}); } installed=true; return {stdout:'',stderr:''}; }",
      " if (/tmeet/i.test(file)) { if(!installed) throw Error('missing'); if(args.includes('login')) { if(loggedIn || ++logins === 1) throw Object.assign(Error('fixture'),{code:7}); loggedIn=true; }",
      " return {stdout:args.includes('status') ? (loggedIn?'Logged in':'Logged out') : 'fixture',stderr:''}; }",
      ' return run(file,args,opts); };',
      'const http = global.fetch; global.fetch = (url, init) => {',
      " if(String(url)==='https://docs.qq.com/openapi/mcp'){if(new Headers(init.headers).get('authorization')!=='test-token')return Promise.resolve(new Response(null,{status:401})); if(init.method!=='POST')return Promise.resolve(new Response(null,{status:405})); const m=JSON.parse(init.body);if(m.id===undefined)return Promise.resolve(new Response(null,{status:202})); const result=m.method==='initialize'?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:{tools:[{name:'doc.read',inputSchema:{type:'object'}}]};return Promise.resolve(Response.json({jsonrpc:'2.0',id:m.id,result}));}",
      ' return http(url,init); };',
      'require(' + JSON.stringify(resolve('dist/main/index.js')) + ');',
    ].join('\n'),
  );
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path')!;
  env[key] = root + ';' + env[key];
  const app = await launchTestElectron({ args: [bootstrap], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '插件', exact: true }).click();
    const meeting = page.getByRole('article', { name: '腾讯会议' });
    await meeting.getByRole('button', { name: '安装插件' }).click();
    const setup = page.getByRole('dialog', { name: '腾讯会议设置' });
    await page.clock.install();
    await setup.getByRole('button', { name: '安装并继续' }).click();
    const progress = setup.getByRole('progressbar', { name: '腾讯会议 CLI安装进度' });
    await expect(progress).toBeVisible();
    await page.clock.fastForward(20_000);
    await expect(progress).toHaveAttribute('value', '90');
    await page.clock.fastForward(40_000);
    await expect(progress).toHaveAttribute('value', '99');
    await page.clock.fastForward(15_000);
    await expect(progress).toHaveAttribute('value', '99');
    writeFileSync(join(root, 'finish-install'), '1');
    await expect(setup.getByText('npm install -g @tencentcloud/tmeet@latest')).toBeVisible();
    await expect(progress).toHaveCount(0);
    await setup.getByRole('button', { name: '安装并继续' }).click();
    await expect(progress).toHaveAttribute('value', '100');
    await setup.getByRole('button', { name: '配置并授权' }).click();
    await expect(setup.getByRole('alert')).toContainText('CLI 退出码 7');
    await setup.getByRole('button', { name: '手动授权命令' }).click();
    await expect(setup.locator('.cli-login-command pre')).toContainText('auth login --no-browser');
    await setup.getByRole('button', { name: '配置并授权' }).click();
    await setup.getByRole('button', { name: '完成' }).click();
    await expect(meeting.getByRole('switch')).toBeChecked();
    await expect(meeting.getByText('已连接', { exact: true })).toBeVisible();
    await meeting.getByRole('button', { name: '重新配置' }).click();
    await setup.getByRole('button', { name: '下一步' }).click();
    await setup.getByRole('button', { name: '配置并授权' }).click();
    await setup.getByRole('button', { name: '完成' }).click();
    await meeting.getByRole('switch').click();
    await expect(meeting.getByRole('switch')).not.toBeChecked();
    await expect(meeting.getByText('未连接', { exact: true })).toBeVisible();
    const qq = page.getByRole('article', { name: 'QQ 邮箱' });
    await qq.getByRole('button', { name: '配置插件' }).click();
    const mail = page.getByRole('dialog', { name: 'QQ 邮箱设置' });
    await mail.getByRole('button', { name: '下一步' }).click();
    await expect(mail.getByRole('button', { name: '打开 QQ 邮箱' })).toBeVisible();
    await mail.getByText('收发服务器设置').click();
    await expect(mail.getByLabel('IMAP 服务器')).toHaveValue('imap.qq.com');
    await expect(mail.getByLabel('SMTP 端口')).toHaveValue('465');
    await expect(mail.getByRole('button', { name: '验证并开启' })).toBeDisabled();
    await expect(qq.getByRole('switch')).not.toBeChecked();
    await page.keyboard.press('Escape');
    const docs = page.getByRole('article', { name: '腾讯文档' });
    await docs.getByRole('button', { name: '配置插件' }).click();
    const wizard = page.getByRole('dialog', { name: '腾讯文档设置' });
    await wizard.getByRole('button', { name: '下一步' }).click();
    await expect(wizard.getByRole('button', { name: '获取腾讯文档 Token' })).toBeVisible();
    await wizard.getByLabel('腾讯文档个人 Token').fill('test-token');
    await wizard.getByRole('button', { name: '验证并开启' }).click();
    await wizard.getByRole('button', { name: '完成' }).click();
    await expect(docs.getByRole('switch')).toBeChecked();
  } finally {
    await app.close();
  }
});
