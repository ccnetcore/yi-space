import { createServer, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { McpServer as AcpMcpServer } from '@agentclientprotocol/sdk';
import { delegateAcpTaskSchema, delegationInstructions, reportAcpTaskSchema, type AcpTaskService } from './acp-tasks';
import { isPluginToolResult, toMcpContent } from './plugins/plugin-tools';

export class AcpTaskMcp {
  private credentials = new Map<string, string>();
  private server = createServer((request, response) => {
    void this.handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  private listening?: Promise<number>;
  private stopped = false;
  private clients = new Set<McpServer>();
  constructor(private tasks: AcpTaskService,private capability?:(actorId:string,args:Record<string,unknown>)=>Promise<unknown>) {}

  private listen() {
    this.listening ??= new Promise<number>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.server.removeListener('error', reject);
        resolve((this.server.address() as AddressInfo).port);
      });
    });
    return this.listening;
  }
  async mount(actorId: string): Promise<AcpMcpServer[]> {
    if (this.stopped) throw new Error('任务 MCP 服务已关闭');
    const port = await this.listen();
    let credential = this.credentials.get(actorId);
    if (!credential) {
      credential = randomBytes(32).toString('hex');
      this.credentials.set(actorId, credential);
    }
    return [
      {
        type: 'http',
        name: 'yispace',
        url: `http://127.0.0.1:${port}/mcp`,
        headers: [{ name: 'Authorization', value: `Bearer ${credential}` }],
      },
    ];
  }
  revoke(actorId: string) {
    this.credentials.delete(actorId);
  }
  stdio(actorId: string): AcpMcpServer[] {
    const port = (this.server.address() as AddressInfo).port;
    return [
      {
        name: 'yispace',
        command: process.execPath,
        args: [join(__dirname, 'acp-task-bridge.js')],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'YISPACE_TASK_MCP_URL', value: `http://127.0.0.1:${port}/mcp` },
          { name: 'YISPACE_TASK_MCP_TOKEN', value: this.credentials.get(actorId)! },
        ],
      },
    ];
  }
  private async handle(request: import('node:http').IncomingMessage, response: ServerResponse) {
    if (this.stopped || request.url !== '/mcp') {
      response.writeHead(404).end();
      return;
    }
    const host = request.headers.host;
    if (
      request.headers.origin ||
      !host ||
      host !== `127.0.0.1:${(this.server.address() as AddressInfo).port}`
    ) {
      response.writeHead(403).end();
      return;
    }
    const actorId = [...this.credentials].find(
      ([, credential]) => request.headers.authorization === `Bearer ${credential}`,
    )?.[0];
    if (!actorId) {
      response.writeHead(401).end();
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    const server = new McpServer(
      { name: 'yispace', version: '1.0.0' },
      {
        instructions:
          '使用 delegate_task 分配工作。用户 @ 的目标直接使用引用中的 id，list_agents 只列出桌面端。' + delegationInstructions + '接到委派任务时，使用 task_report 上报 completed、failed 或 waiting，再结束本轮。',
      },
    );
    const result = (value: unknown) => ({
      content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    });
    if (this.capability) server.registerTool('yispace_capability',{
      description:'列出本轮用户选中的工具（不传参数），或用 tool 和 args 调用其中一个工具。',
      inputSchema:{tool:z.string().optional(),args:z.record(z.string(),z.unknown()).optional()},
    },async input=>{const value=await this.capability!(actorId,input);return isPluginToolResult(value)?{isError:!value.success,content:value.contentItems.map(toMcpContent)}:result(value);});
    server.registerTool(
      'list_agents',
      { description: '列出当前项目可接单的本地 ACP 桌面端和远程 Antigravity CLI ACP api 会话及运行状态。', inputSchema: {} },
      () => result(this.tasks.agents(actorId)),
    );
    server.registerTool(
      'delegate_task',
      {
        description:
          '向已有 ACP 会话、新建执行者或本轮用户 @ 的联系人、聊天会话委派任务。聊天目标用引用中完整的 id 作为 targetId。新建执行者默认同目录，newAgent 可传 worktree: {} 或 {name: "review"}。远程使用 engine: "antigravity", remote: true。重试同一请求复用 requestId。' + delegationInstructions,
        inputSchema: delegateAcpTaskSchema,
      },
      async (input) => {
        const task = await this.tasks.delegate(actorId, input);
        const receipt = { taskId: task.id, targetId: task.targetId, status: task.status };
        if (['failed', 'cancelled', 'interrupted'].includes(task.status))
          return { ...result({ ...receipt, accepted: false, error: task.error ?? task.status }), isError: true };
        if (input.waitForResults) response.once('finish', this.tasks.waitForResults(actorId, task.id));
        return result({ ...receipt, accepted: true, message: input.waitForResults
          ? '已交单，结束本轮等待 YiSpace 回报。不要再执行操作。'
          : '已交单，不代表已完成。' + delegationInstructions });
      },
    );
    server.registerTool(
      'task_wait',
      {
        description: '派单或本次集成完成且无其他本职待办时，传入本批待回报的 taskId，立即结束本轮。任一新回报都会自动唤醒，不取消子任务。',
        inputSchema: { taskId: z.string().min(1) },
      },
      ({ taskId }) => {
        response.once('finish', this.tasks.waitForResults(actorId, taskId));
        return result({ waiting: true, message: '结束本轮，由 YiSpace 等待回报，无需再执行操作。' });
      },
    );
    server.registerTool(
      'task_status',
      { description: '按需查询任务状态和结果，禁止用于轮询等待。', inputSchema: { taskId: z.string() } },
      (input) => result(this.tasks.status(actorId, input.taskId)),
    );
    server.registerTool(
      'task_list',
      { description: '列出分配给当前会话和由当前会话创建的任务。', inputSchema: {} },
      () => result(this.tasks.list(actorId)),
    );
    server.registerTool(
      'task_cancel',
      { description: '仅在确需终止任务时取消，不用于结束等待。', inputSchema: { taskId: z.string() } },
      async (input) => result(await this.tasks.cancel(actorId, input.taskId)),
    );
    server.registerTool(
      'task_report',
      {
        description:
          '上报当前正在执行的任务结果。等待用户输入或子任务时使用 waiting，完成使用 completed，失败使用 failed。本轮结束后通知创建者。',
        inputSchema: reportAcpTaskSchema,
      },
      (input) => result(this.tasks.report(actorId, input)),
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    this.clients.add(server);
    response.once('close', () => {
      this.clients.delete(server);
      void server.close().catch(() => {});
    });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  }
  async close() {
    this.stopped = true;
    this.credentials.clear();
    await Promise.allSettled([...this.clients].map((client) => client.close()));
    if (this.listening) await this.listening.catch(() => {});
    this.server.closeAllConnections();
    if (this.server.listening) await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
