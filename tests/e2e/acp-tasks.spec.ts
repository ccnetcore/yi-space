import { test, expect, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';
import type { AcpSnapshot } from '../../src/shared/workbench';
import { launchTestElectron } from './launch-electron';

for (const transport of ['http', 'stdio'] as const)
  test(`delegates through ${transport} MCP, queues tasks and reports back to a busy creator`, async () => {
    test.setTimeout(120000);
    const root = mkdtempSync(join(tmpdir(), 'YiSpace ACP 委派 '));
    const workspace = join(root, 'workspace'),
      bin = join(root, 'bin'),
      data = join(root, 'data');
    mkdirSync(workspace);
    const skillDir=join(workspace,'.agents','skills','fixture-skill');
    mkdirSync(skillDir,{recursive:true});
    writeFileSync(join(skillDir,'SKILL.md'),'---\nname: fixture-skill\ndescription: test\n---\nfixture');
    execFileSync('git', ['init', '-q', workspace]);
    execFileSync('git', ['-C', workspace, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base', '--allow-empty']);
    mkdirSync(bin);
    const store = new Store(data);
    store.mutate((state) => {
      state.settings.onboarded = true;
      state.settings.acpAutoTitle = true;
      state.settings.learning = { accepted: true };
      state.terminalProjects.push({ id: 'project', name: '委派项目', workspace });
      state.terminals.push(
        {
          id: 'leader',
          name: '主 Agent',
          engine: 'codex',
          mode: 'acp',
          projectId: 'project',
          workspace,
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'worker',
          name: '审查 Agent',
          engine: 'claudeCode',
          mode: 'acp',
          projectId: 'project',
          workspace,
          createdAt: 2,
          updatedAt: 2,
        },
      );
      state.settings.terminalTabs = { ids: ['leader'], selected: 'leader' };
    });
    store.close();
    const fixture = `
    if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
    const send = msg => console.log(JSON.stringify({jsonrpc:'2.0',...msg}));
    const fs = require('node:fs');
    let mount, bridge, waitingPrompt, sequence = 0;
    const replies = new Map();
    const answer = (id, sessionId, text) => {
      send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
      send({id,result:{stopReason:'end_turn'}});
    };
    const waitFor = name => new Promise(resolve => {
      const timer = setInterval(() => { if (fs.existsSync(process.env.YISPACE_TASK_FIXTURE + name)) { clearInterval(timer); resolve(); } }, 30);
    });
    async function tool(name, args) {
      if (mount.command) {
        if (!bridge) {
          bridge = require('node:child_process').spawn(mount.command,mount.args,{
            windowsHide:true,env:{...process.env,...Object.fromEntries(mount.env.map(item=>[item.name,item.value]))},stdio:['pipe','pipe','ignore']
          });
          require('node:readline').createInterface({input:bridge.stdout}).on('line',line=>{
            const message=JSON.parse(line); const done=replies.get(message.id);
            if(done) { replies.delete(message.id); done(message); }
          });
        }
        const id=++sequence;
        const body=await new Promise(resolve=>{
          replies.set(id,resolve);
          bridge.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}})+'\\n');
        });
        if(body.error||body.result.isError) throw new Error(JSON.stringify(body));
        return JSON.parse(body.result.content[0].text);
      }
      const response = await fetch(mount.url, {method:'POST',headers:{
        'Content-Type':'application/json',Accept:'application/json, text/event-stream',
        ...Object.fromEntries(mount.headers.map(header=>[header.name,header.value]))
      },body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
      const body = await response.json();
      if (!response.ok || body.error || body.result.isError) throw new Error(JSON.stringify(body));
      return JSON.parse(body.result.content[0].text);
    }
    require('node:readline').createInterface({input:process.stdin}).on('line', async line => {
      const {id,method,params} = JSON.parse(line);
      try {
        if(method==='initialize') send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true,mcpCapabilities:{http:${transport === 'http'}}},authMethods:[]}});
        if(method==='session/new'||method==='session/load') {
          mount = params.mcpServers.find(server=>server.name==='yispace');
          send({id,result:{sessionId:params.sessionId||require('node:crypto').randomUUID()}});
        }
        if(method==='session/cancel' && waitingPrompt !== undefined) {
          send({id:waitingPrompt,result:{stopReason:'cancelled'}});
          waitingPrompt=undefined;
        }
        if(method==='session/prompt') {
          const text=params.prompt.filter(part=>part.type==='text').map(part=>part.text).join('\\n');
          if(text.includes('fixture-skill') && text.includes('SKILL.md')) answer(id,params.sessionId,'技能路径已接收');
          else if(text==='占用执行者') { await waitFor('worker'); answer(id,params.sessionId,'原始工作完成'); }
          else if(text==='测试手动停止等待') {
            waitingPrompt=id;
            await tool('delegate_task',{targetId:'worker',title:'独立自测',prompt:'执行专项检查',waitForResults:true});
          }
          else if(text.includes('<yispace_agent_references>')) {
            const agents=JSON.parse(text.split('<yispace_agent_references>\\n')[1].split('\\n')[0]);
            const wait=agents.length===2 && agents[1].textAfter.trim()==='复核结果';
            for(const agent of agents) {
              const titles = agent.textAfter.trim() === '委派审查工作并继续处理主任务' ? ['审查代码','检查测试'] : [agent.textAfter.trim()];
              for(const title of titles) {
                const last=wait && agent===agents.at(-1);
                if(last) waitingPrompt=id;
                const receipt=await tool('delegate_task',{targetId:agent.id,title,prompt:title,requestId:title + agent.id,waitForResults:last && !mount.command});
                if(!receipt.taskId || !receipt.accepted || receipt.prompt) throw new Error('invalid receipt');
                if(last && mount.command) await tool('task_wait',{taskId:receipt.taskId});
              }
            }
            if(wait) return;
            await waitFor('leader'); answer(id,params.sessionId,'主 Agent 原始工作完成');
          } else if(text === '使用工具分配独立目录') {
            await tool('delegate_task',{newAgent:{engine:'codex',worktree:{name:'direct'}},title:'工具委派',prompt:'工具委派',requestId:'direct'});
            answer(id,params.sessionId,'已委派');
          } else if(text.includes('<yispace_task id=')) {
            const taskId=text.match(/<yispace_task id="([^"]+)"/)[1];
            if(text.includes('任务标题 交给新建本地执行者；然后')) await waitFor('build');
            if(text.includes('任务标题 复核结果')) await waitFor('review');
            if(text.includes('任务标题 独立自测')) await waitFor('manual');
            await tool('task_report',{taskId,status:'completed',result:'已完成审查，检查通过'});
            answer(id,params.sessionId,'执行者最终回复');
          } else if(text.includes('<yispace_task_result') && text.includes('仍待回报的 taskId：')) {
            const taskId=text.match(/仍待回报的 taskId：([a-f0-9-]+)/)[1];
            send({method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'已集成第一项并验证'}}}});
            waitingPrompt=id;
            await tool('task_wait',{taskId});
          } else if(text.includes('<yispace_task_result')) answer(id,params.sessionId,'主 Agent 已接收任务回报');
          else answer(id,params.sessionId,'普通回复');
        }
        if(method==='session/close') { if(bridge) bridge.kill(); send({id,result:{}}); }
      } catch(error) { send({id,error:{code:-32603,message:String(error)}}); }
    });
  `;
    for (const [command, pkg] of [
      ['codex-acp', 'codex-acp'],
      ['claude-agent-acp', 'claude-agent-acp'],
    ]) {
      const dir = join(bin, 'node_modules/@agentclientprotocol', pkg, 'dist');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'index.js'), fixture);
      writeFileSync(join(bin, command + '.cmd'), '@echo fixture 1.0.0');
    }
    for (const command of ['codex', 'claude'])
      writeFileSync(join(bin, command + '.cmd'), '@echo fixture 1.0.0');
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !['PATH', 'ELECTRON_RUN_AS_NODE'].includes(key.toUpperCase()),
      ),
    ) as Record<string, string>;
    env.Path = bin + delimiter + process.env.PATH;
    env.YISPACE_DATA_DIR = data;
    env.CODEX_HOME = join(root, 'codex');
    env.YISPACE_TASK_FIXTURE = join(root, 'release-');
    const app = await launchTestElectron({ args: [resolve('.')], env });
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
      const state = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
      await expect
        .poll(
          async () => (await state()).terminalProcesses.find((item) => item.id === 'leader')?.acpConnected,
          { timeout: 20000 },
        )
        .toBe(true);
      await page.evaluate(async () => {
        await window.yispace.call('terminal.acp.open', 'worker');
        await window.yispace.call('terminal.acp.send', { id: 'worker', text: '占用执行者' });
      });
      const input = page.getByRole('textbox', { name: 'ACP 编程指令' });
      expect(await page.locator('.desktop-composer .composer-bottom-left > .icon-button').evaluateAll(buttons =>
        buttons.slice(0,3).map(button => button.getAttribute('aria-label')),
      )).toEqual(['添加图片或文件','选择协作 Agent','选择会话插件']);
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
      await input.fill('$fixture-skill');
      await page.getByRole('option',{name:/fixture-skill/}).click();
      await expect(input).toHaveValue('$fixture-skill ');
      await expect(page.locator('.acp-composer-backdrop .acp-draft-mention.is-capability.is-skill')).toHaveText('$fixture-skill');
      await input.press('End');
      await page.keyboard.insertText('测试技能');
      await input.press('Enter');
      await expect(page.getByText('技能路径已接收',{exact:true})).toBeVisible();
      await expect(page.locator('.acp-user-mention-pill.is-capability').first()).toContainText('$fixture-skill');
      await expect(page.locator('.cap-chips')).toContainText('fixture-skill');
      await page.evaluate(() => window.yispace.call('terminal.tab', { action: 'open', id: 'worker' }));
      await expect(page.getByLabel('Claude Code ACP 工作区')).toBeVisible();
      await expect(page.locator('.cap-chips:visible')).toHaveCount(0);
      await page.evaluate(() => window.yispace.call('terminal.tab', { action: 'close', id: 'worker' }));
      await expect(page.locator('.cap-chips:visible')).toContainText('fixture-skill');
      await page.reload();
      await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
      await expect(page.locator('.cap-chips')).toContainText('fixture-skill');
      await input.fill('再次测试技能');
      await input.press('Enter');
      await expect(page.getByText('技能路径已接收', { exact: true })).toHaveCount(2);
      await page.locator('.cap-chips button').click();
      await expect(page.locator('.cap-chips')).toHaveCount(0);
      await input.click();
      await page.keyboard.type('@');
      await expect(page.locator('.acp-agent-picker')).toBeVisible();
      await input.press('Escape');
      await expect(page.locator('.acp-agent-picker')).toHaveCount(0);
      await page.keyboard.type('abc');
      await expect(page.locator('.acp-agent-picker')).toHaveCount(0);
      await input.fill('1');
      await input.press('End');
      await page.keyboard.type('@');
      await expect(page.locator('.acp-agent-picker')).toBeVisible();
      await input.fill('@');
      const delegateTabs = page.locator('.acp-agent-picker-tabs button');
      await expect(delegateTabs.first()).toContainText('新建桌面端');
      await expect(delegateTabs.first()).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('.acp-agent-picker-tabs').getByRole('button', { name: /全部/ })).toHaveCount(0);
      await expect(page.locator('.acp-agent-picker-create')).toBeVisible();
      await expect(page.getByRole('option', { name: '新建远程 Antigravity CLI ACP api 桌面端' })).toBeVisible();
      await input.fill('@审查');
      await page.getByRole('option', { name: /审查 Agent/ }).click();
      await expect(input).toHaveValue('@审查 Agent ');
      await expect(page.locator('.acp-composer-backdrop .acp-draft-mention.is-agent')).toHaveText('@审查 Agent');
      await input.press('End');
      await page.keyboard.insertText('委派审查工作并继续处理主任务');
      await input.press('Enter');
      await expect.poll(async () => (await state()).acpTasks.length).toBe(2);
      const tasks = (await state()).acpTasks;
      expect(tasks.every((task) => task.status === 'queued')).toBe(true);
      await page.getByRole('tab', { name: '任务', exact: true }).click();
      await page.getByRole('button', { name: '我创建的', exact: true }).click();
      await page.getByRole('button', { name: /检查测试.*排队中/ }).click();
      await page.getByRole('button', { name: '移到队首', exact: true }).click();
      await expect
        .poll(async () => (await state()).acpTasks.find((task) => task.title === '检查测试')!.order)
        .toBe(0);
      await page.getByRole('button', { name: '取消任务', exact: true }).click();
      await expect
        .poll(async () => (await state()).acpTasks.find((task) => task.title === '检查测试')!.status)
        .toBe('cancelled');
      writeFileSync(join(root, 'release-worker'), 'go');
      await expect
        .poll(async () => (await state()).acpTasks.find((task) => task.title === '审查代码')!.status)
        .toBe('completed');
      await expect
        .poll(async () => (await state()).acpTasks.every((task) => task.delivery?.state === 'pending'))
        .toBe(true);
      expect((await state()).terminalProcesses.find((item) => item.id === 'leader')!.turnStatus).toBe(
        'working',
      );
      writeFileSync(join(root, 'release-leader'), 'go');
      await expect
        .poll(async () => (await state()).acpTasks.every((task) => task.delivery?.state === 'delivered'))
        .toBe(true);
      await expect(page.locator('.acp-answer').last()).toContainText('主 Agent 已接收任务回报');
      const taskBadge = page.getByRole('button', { name: '任务', exact: true }).locator('.unread');
      await expect(taskBadge).toHaveText('1');
      await expect(page.locator('.acp-task-row .unread')).toHaveText('1');
      await page.getByRole('button', { name: /审查代码.*已完成/ }).click();
      await expect(page.getByRole('article', { name: '任务详情' })).toContainText('已完成审查，检查通过');
      await expect(taskBadge).toHaveCount(0);
      await page.screenshot({ path: 'test-results/acp-tasks-' + transport + '.png' });
      // Selecting and removing a new target only edits the draft.
      await input.fill('@新建');
      await page.getByRole('option', { name: /新建 Codex 桌面端/ }).click();
      const config = page.getByRole('dialog', { name: /新建.*桌面端|新建远程/ });
      await expect(config.getByRole('button', { name: '同项目', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await config.getByRole('button', { name: 'Worktree', exact: true }).click();
      await config.getByRole('button', { name: '插入委派目标' }).click();
      await expect(input).toHaveValue(/@新建 Codex/);
      await expect(page.locator('.acp-composer-backdrop .acp-draft-mention.is-worktree')).toHaveText('@新建 Codex 桌面端〔Worktree〕');
      expect((await state()).terminals).toHaveLength(2);
      await input.fill('');
      await input.fill('@新建 Codex');
      await input.press('Enter');
      await config.getByRole('button', { name: 'Worktree', exact: true }).click();
      await config.getByRole('button', { name: '插入委派目标' }).click();
      await expect(input).toHaveValue(/@新建 Codex/);
      expect((await state()).terminals).toHaveLength(2);
      await input.press('End');
      await page.keyboard.insertText('交给新建本地执行者；然后@审查');
      await page.getByRole('option', { name: /审查 Agent/ }).click();
      await page.keyboard.insertText('复核结果');
      await input.press('Enter');
      await expect.poll(async () => (await state()).terminals.length).toBe(3);
      expect((await state()).settings.terminalTabs?.selected).toBe('leader');
      const local = (await state()).terminals.find(t => t.workspace === workspace + '-1')!;
      expect(local.name).toBe('yispace/1');
      const leader = () => page.evaluate(() => window.yispace.call<AcpSnapshot>('terminal.acp.state', 'leader'));
      const reports = async () => (await leader()).entries.filter(entry => entry.kind === 'user' && entry.text.startsWith('<yispace_task_result'));
      await expect.poll(async () => (await leader()).lastTurnStatus).toBe('waiting');
      expect(await leader()).toMatchObject({ working: false, queuePaused: false, queued: [] });
      expect((await state()).terminalProcesses.find(item => item.id === 'leader')?.turnStatus).toBe('waiting');
      expect(await reports()).toHaveLength(1);
      expect((await state()).acpTasks.slice(-2).map(task => task.targetId)).toEqual([local.id, 'worker']);
      await expect.poll(async () => (await state()).acpTasks.find(task => task.targetId === local.id)?.status,
        { timeout: 20000 }).toBe('running');
      expect((await state()).terminals.find(item => item.id === local.id)?.name).toBe('yispace/1');
      writeFileSync(join(root, 'release-build'), 'go');
      await expect.poll(async () => (await state()).acpTasks.find(task => task.title === '交给新建本地执行者；然后')?.delivery?.state).toBe('delivered');
      await expect.poll(async () => (await leader()).entries.at(-1)?.text).toBe('已集成第一项并验证');
      await expect.poll(async () => (await leader()).working).toBe(false);
      expect(await leader()).toMatchObject({ lastTurnStatus: 'waiting', queuePaused: false, queued: [] });
      expect(await reports()).toHaveLength(2);
      expect((await reports())[1].text).not.toContain('任务 复核结果');
      expect((await state()).acpTasks.find(task => task.title === '复核结果')?.status).toBe('running');
      writeFileSync(join(root, 'release-review'), 'go');
      await expect.poll(async () => (await leader()).lastTurnStatus).toBe('completed');
      expect(await reports()).toHaveLength(3);
      expect((await reports())[2].text).toContain('任务 复核结果');
      expect((await reports())[2].text).not.toContain('交给新建本地执行者');
      expect((await leader()).entries.filter(entry => entry.text === '已集成第一项并验证')).toHaveLength(1);
      expect((await state()).acpTasks.find(task => task.title === '交给新建本地执行者；然后')?.targetId).toBe(local.id);
      expect((await state()).acpTasks.find(task => task.title === '复核结果')?.targetId).toBe('worker');
      await expect(page.locator('.acp-user-body').filter({ hasText: '交给新建本地执行者' }).first())
        .toHaveText('@' + local.name + ' 交给新建本地执行者；然后@审查 Agent 复核结果');
      await expect(input).toHaveValue('');

      await page.evaluate(() => window.yispace.call('terminal.acp.send', { id: 'leader', text: '测试手动停止等待' }));
      await expect.poll(async () => (await leader()).lastTurnStatus).toBe('waiting');
      await page.getByRole('button', { name: '停止等待回报，不取消执行者任务', exact: true }).click({ timeout: 5000 });
      await expect.poll(async () => (await leader()).lastTurnStatus).toBe('cancelled');
      writeFileSync(join(root, 'release-manual'), 'go');
      await expect.poll(async () => (await state()).acpTasks.find(task => task.title === '独立自测')).toMatchObject({
        status: 'completed', delivery: { state: 'pending', manual: true },
      });
      await page.evaluate(() => window.yispace.call('terminal.acp.send', { id: 'leader', text: '新指令' }));
      await expect.poll(async () => (await leader()).entries.at(-1)?.text).toBe('普通回复');
      expect(await reports()).toHaveLength(3);

      if (transport === 'http') {
        const key = randomUUID();
        await app.evaluate((_electron, key) => {
          const fetchOriginal = globalThis.fetch;
          globalThis.fetch = async (input, init) => {
            const url = String(input);
            if (!url.startsWith('https://yxai.chat/acp/api/sessions')) return fetchOriginal(input, init);
            if (new Headers(init?.headers).get('Authorization') !== 'Bearer ' + key)
              return Response.json({}, { status: 401 });
            if (url.endsWith('/turn')) {
              const { text } = JSON.parse(String(init?.body));
              if (!text?.includes('<yispace_task id=') || text.includes('task_report'))
                return Response.json({}, { status: 400 });
              return new Response('event: message\ndata: {"text":"远程执行完毕"}\n\nevent: done\ndata: {"stopReason":"end_turn"}\n\n',
                { headers: { 'content-type': 'text/event-stream' } });
            }
            if (init?.method === 'DELETE') return Response.json({});
            return Response.json({ sessionId: crypto.randomUUID(), historyStorage: 'client',
              currentModelId: 'gemini-4-neon-acp', models: [] });
          };
        }, key);
        await input.fill('@新建远程');
        await page.getByRole('option', { name: /新建远程 Antigravity CLI ACP api 桌面端/ }).click();
        await config.getByRole('button', { name: 'Worktree', exact: true }).click();
        await config.getByLabel('Worktree 名称').fill('remote');
        await config.getByRole('button', { name: '插入委派目标' }).click();
        await expect(input).toHaveValue(/新建远程 Antigravity CLI ACP api 桌面端/);
        await expect(page.locator('.acp-composer-backdrop .acp-draft-mention.is-worktree')).toHaveText('@新建远程 Antigravity CLI ACP api 桌面端〔remote〕');
        expect((await state()).terminals).toHaveLength(3);
        await input.press('End');
        await page.keyboard.insertText('交给新建远程执行者');
        await input.press('Enter');
        await expect(page.getByText(/当前没有可用的意心 Ai 密钥/).first()).toBeVisible();
        expect((await state()).terminals).toHaveLength(3);
        await expect(input).toHaveValue(/@新建远程.*交给新建远程执行者/);
        await page.evaluate(apiKey => window.yispace.call('provider.save', {
          name:'意心 Ai', baseUrl:'https://yxai.chat/v1', defaultModel:'fixture', models:[], apiKey,
        }), key);
        await page.getByRole('button', { name: '发送指令' }).click();
        const remoteTask = async (title: string) => (await state()).acpTasks.find(task => task.title === title);
        await expect.poll(async () => (await remoteTask('交给新建远程执行者'))?.delivery?.state).toBe('delivered');
        const snapshot = await state();
        const remote = snapshot.terminals.find(row => row.remoteEndpoint)!;
        expect(remote.workspace).toBe(workspace + '-remote');
        expect(remote.name).toBe('yispace/remote');
        expect(remote.remoteUseYiKey).toBe(true);
        expect(JSON.stringify(snapshot.terminals)).not.toContain(key);
        expect(snapshot.settings.terminalTabs?.selected).toBe('leader');
        expect(await remoteTask('交给新建远程执行者')).toMatchObject({
          targetId: remote.id, status: 'completed', result: '远程执行完毕',
        });
        await input.fill('@' + remote.name);
        await page.getByRole('option', { name: /远程 Antigravity CLI ACP api/ }).filter({ hasText: remote.name }).click();
        await page.keyboard.insertText('复用远程执行者');
        await input.press('Enter');
        await expect.poll(async () => (await remoteTask('复用远程执行者'))?.delivery?.state).toBe('delivered');
        expect((await state()).terminals).toHaveLength(4);
        const projectToggle = page.locator('.project-toggle');
        if (await projectToggle.getAttribute('aria-expanded') !== 'true') await projectToggle.click();
        await page.locator('.project-session').filter({ hasText: remote.name }).click();
        await expect(page.getByRole('button', { name: '选择协作 Agent' })).toHaveCount(0);
        await page.getByRole('tab', { name: '任务', exact: true }).click();
        await expect(page.getByRole('button', { name: /复用远程执行者.*已完成/ })).toBeVisible();
        await expect(page.getByRole('button', { name: '我创建的' })).toHaveCount(0);
      } else {
        await input.fill('使用工具分配独立目录');
        await input.press('Enter');
        await expect.poll(async () => (await state()).acpTasks.find(t => t.title === '工具委派')?.status,
          { timeout: 20000 }).toBe('completed');
        const snapshot = await state();
        const direct = snapshot.terminals.find(t => t.workspace === workspace + '-direct');
        expect(direct?.name).toBe('yispace/direct');
        expect(snapshot.acpTasks.find(t => t.title === '工具委派')?.targetId).toBe(direct!.id);
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 620));
        await exerciseChatDelegation(page);
      }
    } finally {
      writeFileSync(join(root, 'release-manual'), 'go');
      writeFileSync(join(root, 'release-build'), 'go');
      writeFileSync(join(root, 'release-review'), 'go');
      writeFileSync(join(root, 'release-worker'), 'go');
      writeFileSync(join(root, 'release-leader'), 'go');
      await app.close();
    }
  });

async function exerciseChatDelegation(page: Page) {
  const server = createServer(async (request, response) => {
    for await (const chunk of request) void chunk;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, data: object) =>
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const turn = {
      id: randomUUID(),
      model: 'fixture',
      object: 'response',
      status: 'in_progress',
      output: [],
    };
    const item = { id: randomUUID(), type: 'message', role: 'assistant', status: 'in_progress', content: [] };
    const text = '聊天已完成审查';
    const done = { ...item, status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
    emit('response.created', { response: turn });
    emit('response.output_item.added', { output_index: 0, item });
    emit('response.output_text.delta', { output_index: 0, item_id: item.id, content_index: 0, delta: text });
    emit('response.output_item.done', { output_index: 0, item: done });
    emit('response.completed', { response: { ...turn, status: 'completed', output: [done] } });
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as import('node:net').AddressInfo;
    const group = await page.evaluate(async (baseUrl) => {
      await window.yispace.call('provider.save', {
        name: '本地聊天测试',
        baseUrl,
        apiKey: 'fixture',
        models: ['fixture'],
        defaultModel: 'fixture',
      });
      const members: string[] = [];
      for (const name of ['测试评审员', '测试记录员']) {
        const agent = await window.yispace.call<{ id: string }>('agent.save', {
          name,
          avatar: '📝',
          model: 'fixture',
        });
        members.push(agent.id);
      }
      return window.yispace.call<{ id: string }>('conversation.saveGroup', {
        name: '文档评审群',
        leaderId: members[0],
        members,
      });
    }, `http://127.0.0.1:${port}/v1`);
    const input = page.getByRole('textbox', { name: 'ACP 编程指令' });
    const picker = page.getByRole('listbox', { name: '选择委派 Agent' });
    const state = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    const results = async () =>
      (await state()).acpTasks.filter((task) => task.chat && task.delivery?.state === 'delivered');
    await input.fill('@');
    await expect(picker).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('delegation-picker.png'), animations: 'disabled' });
    await input.fill('@测试评审员');
    await picker.getByRole('button', { name: /通讯录/ }).click();
    await picker.getByRole('option', { name: /测试评审员.*联系人/ }).click();
    expect((await state()).conversations).toHaveLength(1);
    await page.keyboard.insertText('聊天委派一');
    await input.press('Enter');
    await expect.poll(async () => (await results()).length, { timeout: 30000 }).toBe(1);
    const first = (await results())[0];
    expect(first).toMatchObject({ status: 'completed', result: '聊天已完成审查', chat: { kind: 'direct' } });
    await input.fill('@');
    await picker.getByRole('button', { name: /聊天会话/ }).click();
    await picker.getByRole('option', { name: /测试评审员.*私聊/ }).click();
    await page.keyboard.insertText('聊天委派二 @文档评审群');
    await picker.getByRole('option', { name: /文档评审群.*群聊/ }).click();
    await page.keyboard.insertText('聊天委派三');
    await input.press('Enter');
    await expect.poll(async () => (await results()).length, { timeout: 45000 }).toBe(3);
    expect((await results()).map((task) => task.chat?.conversationId)).toEqual([
      first.chat!.conversationId,
      first.chat!.conversationId,
      group.id,
    ]);
    await page.getByRole('button', { name: '任务', exact: true }).click();
    await page.getByRole('textbox', { name: '搜索任务' }).fill('聊天委派');
    await expect(page.locator('.task-card')).toHaveCount(3);
    await expect(page.locator('.task-list-summary .unread')).toHaveText('3');
    await page.getByRole('group', { name: '任务来源' }).getByRole('button', { name: /聊天/ }).click();
    await expect(page.locator('.task-card')).toHaveCount(0);
    await page
      .getByRole('group', { name: '任务来源' })
      .getByRole('button', { name: /桌面端/ })
      .click();
    await page.screenshot({ path: test.info().outputPath('task-center.png'), animations: 'disabled' });
    await page.locator('.task-card').filter({ hasText: '聊天委派三' }).click();
    const detail = page.getByRole('dialog', { name: '桌面端委派详情' });
    await expect(detail).toContainText('聊天已完成审查');
    await page.screenshot({ path: test.info().outputPath('chat-delegation.png'), animations: 'disabled' });
    await detail.getByRole('button', { name: /文档评审群/ }).click();
    await expect(page.locator('.message.mine').filter({ hasText: '聊天委派三' })).toContainText(
      '来自桌面端 主 Agent',
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
