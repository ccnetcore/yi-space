import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import type { McpServer } from '@agentclientprotocol/sdk/experimental/v2';
import type { PluginTools } from '../plugins/plugin-tools';
import { actionTool } from './chat-tools';

type ToolResult = Awaited<ReturnType<PluginTools['call']>> & { terminal?: boolean };

/** Each run exposes only its own chat actions and selected plugins. */
export class ChatMcp {
  private readonly token = randomBytes(32).toString('hex');
  private readonly tools: Tool[] = [];
  private readonly handlers = new Map<string, PluginTools>();
  private accepting = true;
  private readonly clients = new Set<Server>();
  private readonly server = createServer(async (req, res) => {
    const address = this.server.address() as AddressInfo | null;
    if (!address || req.headers.host !== '127.0.0.1:' + address.port || req.headers.origin ||
        req.headers.authorization !== 'Bearer ' + this.token || req.url !== '/mcp') {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const client = new Server({ name: 'chat', version: '1' }, { capabilities: { tools: {} } });
    this.clients.add(client);
    res.once('close', () => {
      this.clients.delete(client);
      void client.close().catch(() => {});
    });
    client.setRequestHandler(ListToolsRequestSchema, () => ({ tools: this.tools }));
    client.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
      if (params.name === 'yispace_before_model_request') {
        await this.beforeModelRequest(signal);
        return { content: [{ type: 'text', text: '{}' }] };
      }
      if (!this.accepting) return { isError: true, content: [{ type: 'text', text: '本轮已结束。' }] };
      const { name, arguments: args = {} } = params;
      const handler = this.handlers.get(name);
      const result: ToolResult = handler ? await handler.call(name, args) : await this.action(name, args, signal);
      return { isError: !result.success, content: result.contentItems.map(item => ({ type: 'text', text: item.text })),
        ...(result.terminal && { _meta: { 'yispace/terminal': true } }) };
    });
    try {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await client.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });

  constructor(private action: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<ToolResult>,
    private beforeModelRequest: (signal: AbortSignal) => Promise<void>) {}

  stopAccepting() { this.accepting = false; }

  async open(plugins: PluginTools[]): Promise<McpServer> {
    for (const plugin of plugins) {
      for (const spec of await plugin.open()) {
        this.handlers.set(spec.name, plugin);
        this.tools.push({ name: spec.name, description: spec.description, inputSchema: spec.inputSchema as Tool['inputSchema'] });
      }
    }
    if (!this.accepting) throw new Error('本轮已结束。');
    this.tools.push({ name: actionTool.name, description: actionTool.description, inputSchema: actionTool.inputSchema as Tool['inputSchema'] });
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    return { type: 'http', name: 'chat', url: 'http://127.0.0.1:' + (this.server.address() as AddressInfo).port + '/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer ' + this.token }] };
  }

  async close() {
    this.stopAccepting();
    await Promise.allSettled([...this.clients].map(client => client.close()));
    this.server.closeAllConnections();
    if (this.server.listening) await new Promise<void>(resolve => this.server.close(() => resolve()));
  }
}
