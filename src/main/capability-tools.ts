import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ServerConfig } from './native-catalog';
import { toolResult, type PluginTools } from './plugins/plugin-tools';

export function externalTools(config: ServerConfig, cwd: string, namespace?: string): PluginTools {
  const client = new Client({ name: 'yispace', version: '1' });
  return {
    namespace,
    async open() {
      const transport =
        'command' in config
          ? new StdioClientTransport({
              command: config.command,
              args: config.args,
              cwd,
              stderr: 'ignore',
              env: config.env,
            })
          : new StreamableHTTPClientTransport(new URL(config.url), {
              requestInit: { headers: config.headers, redirect: 'error' },
            });
      try {
        await client.connect(transport, { timeout: 15000 });
        const tools = [];
        let cursor: string | undefined;
        do {
          const page = await client.listTools({ cursor }, { timeout: 15000 });
          tools.push(...page.tools);
          cursor = page.nextCursor;
          if (tools.length > 1000) throw new Error('MCP 工具过多');
        } while (cursor);
        return tools.map((tool) => ({
          type: 'function' as const,
          name: namespace ? `${namespace}_${tool.name}` : tool.name,
          description: tool.description ?? '',
          inputSchema: JSON.parse(JSON.stringify(tool.inputSchema)),
        }));
      } catch {
        await client.close().catch(() => {});
        throw new Error('MCP 连接失败，请检查命令、环境变量或原生登录状态');
      }
    },
    async call(name, args) {
      const prefix = namespace ? `${namespace}_` : '';
      const originalName = prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name;
      const response = await client.callTool({ name: originalName, arguments: args });
      return toolResult(response.content, !response.isError);
    },
    close: () => client.close(),
  };
}

const bridgeSpec = {
  name: 'yispace_capability',
  description:
    'List tools selected for this turn or invoke one. Omit tool to list. Use the exact listed tool ID in the format <pluginCode>_<toolName>. An unprefixed tool name is accepted only when unique. Pass JSON arguments in args.',
  parameters: {
    type: 'object',
    properties: { tool: { type: 'string' }, args: { type: 'object', additionalProperties: true } },
  },
};

export class TurnTools {
  private ready?: ReturnType<TurnTools['load']>;
  private closed = false;
  constructor(private providers: PluginTools[]) {}
  private async load() {
    const tools = new Map<
      string,
      { provider: PluginTools; name: string; description: string; inputSchema: unknown }
    >();
    for (const provider of this.providers) {
      if (this.closed) throw new Error('当前轮次已结束');
      if (!provider.namespace) throw new Error('插件工具缺少稳定编码，无法生成可调用名称。');
      for (const spec of await provider.open()) {
        const prefix = `${provider.namespace}_`;
        const id = spec.name.startsWith(prefix) ? spec.name : prefix + spec.name;
        if (tools.has(id)) throw new Error(`插件工具 ID 冲突：${id}。请为 MCP 服务配置不同的插件编码。`);
        tools.set(id, { ...spec, provider });
      }
    }
    return tools;
  }
  async invoke(input: Record<string, unknown>) {
    if (this.closed) throw new Error('本轮工具调用已结束。');
    if (!this.providers.length) throw new Error('当前会话没有已选择的插件或 MCP 工具。');
    const tools = await (this.ready ??= this.load());
    if (this.closed) throw new Error('本轮工具调用已结束。');
    if (input.tool === undefined || input.tool === null || input.tool === '')
      return [...tools].map(([tool, { description, inputSchema }]) => ({ tool, description, inputSchema }));
    if (typeof input.tool !== 'string') throw new Error('tool 必须是清单中的工具 ID 字符串。');
    const requested = input.tool.trim();
    if (!requested)
      return [...tools].map(([tool, { description, inputSchema }]) => ({ tool, description, inputSchema }));
    let selected = tools.get(requested);
    if (!selected) {
      const matches = [...tools].filter(
        ([, tool]) =>
          tool.name === requested ||
          (tool.provider.namespace && tool.name === `${tool.provider.namespace}_${requested}`),
      );
      if (matches.length === 1) selected = matches[0][1];
      else if (matches.length > 1) {
        const ids = matches.map(([id]) => id).join('、');
        throw new Error(`工具名 ${JSON.stringify(requested)} 有多个匹配项，请使用完整 ID：${ids}。`);
      }
    }
    if (!selected) {
      const listed = [...tools.keys()];
      const sample = listed.slice(0, 20).join('、');
      const suffix = listed.length > 20 ? `（另有 ${listed.length - 20} 个，请重新列出完整清单）` : '';
      const guidance =
        `工具 ${JSON.stringify(requested)} 不在本轮工具清单中。这是本地调用名匹配失败，不是 MCP 服务端的授权结果。` +
        '请先不传参数列出工具，再原样使用清单中的完整 ID（格式为插件编码_工具名，如 github_mcp_issue_write）。';
      throw new Error(
        `${guidance}${sample ? `本轮工具：${sample}${suffix}` : '本轮没有可用工具。'}`,
      );
    }
    const args = input.args ?? {};
    if (typeof args !== 'object' || args === null || Array.isArray(args))
      throw new Error('args 必须是 JSON 对象，并符合该工具清单中的 inputSchema。');
    return selected.provider.call(selected.name, args as Record<string, unknown>);
  }
  async close() {
    this.closed = true;
    await this.ready?.catch(() => {});
    await Promise.allSettled(this.providers.map((provider) => provider.close()));
  }
  asPlugin(): PluginTools {
    return {
      open: async () => [
        {
          type: 'function',
          name: bridgeSpec.name,
          description: bridgeSpec.description,
          inputSchema: bridgeSpec.parameters,
        },
      ],
      namespace: 'mcp_bridge',
      call: async (_, args) => {
        try {
          const result = await this.invoke(args);
          if (
            typeof result === 'object' &&
            result !== null &&
            'success' in result &&
            typeof result.success === 'boolean' &&
            'contentItems' in result &&
            Array.isArray(result.contentItems)
          )
            return result as Awaited<ReturnType<PluginTools['call']>>;
          return toolResult(result);
        } catch (error) {
          return toolResult(error instanceof Error ? error.message : String(error), false);
        }
      },
      close: () => this.close(),
    };
  }
}
