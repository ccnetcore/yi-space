import { dialog, safeStorage, shell } from 'electron';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { availablePlugin, chromeModeLabel, gitlabAccessLabel, isBuiltinMcp } from '../shared/plugins';
import { engineIds } from '../shared/work-engines';
import { DEFAULT_REMOTE_PERMISSION } from '../shared/workbench';
import type { CapabilityContext, InlineCapability } from '../shared/capabilities';
import type { Settings } from '../shared/types';
import type { Store } from './store';
import type { Plugins } from './plugins/manager';
import type { PluginTools } from './plugins/plugin-tools';
import { externalTools, TurnTools } from './capability-tools';
import { sshAddress } from '../shared/ssh';
import { findServer, sshHint } from './ssh';
import {
  NativeCatalog,
  publicItem,
  serverName,
  serverSchema,
  within,
  type NativeItem,
} from './native-catalog';

export const capabilityIds = z.array(z.string().min(1).max(128)).max(12).optional();
export const inlineCapabilities = z.array(z.object({
  id: z.string().min(1).max(128),
  start: z.number().int().nonnegative(),
  label: z.string().startsWith('$').max(160),
  kind: z.enum(['extension', 'skill', 'mcp', 'ssh']).optional(),
}).strict()).max(120).optional();
const contextSchema = z.union([
  z.object({ terminalId: z.string(), restoreIds: capabilityIds }),
  z.object({ conversationId: z.string(), restoreIds: capabilityIds }),
]);
const request = z.object({
  engine: z.enum(engineIds),
  kind: z.enum(['skill', 'mcp']),
  projectId: z.string().optional(),
  id: z.string().optional(),
  target: z.enum(engineIds).optional(),
  json: z.string().max(128000).optional(),
  content: z.string().max(512000).optional(),
  enabled: z.boolean().optional(),
});
async function confirm(message: string, detail: string) {
  const result = await dialog.showMessageBox({
    type: 'warning',
    message,
    detail,
    buttons: ['取消', '确认'],
    cancelId: 0,
    defaultId: 0,
  });
  if (result.response !== 1) throw new Error('已取消');
}
type SavedCapability = NonNullable<Settings['managedCapabilities']>[number];

function protectConfig(config: SavedCapability['config']) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，未停用 MCP。');
  return safeStorage.encryptString(JSON.stringify(config)).toString('base64');
}
function restoreConfig(item: SavedCapability) {
  if (item.config) return serverSchema.parse(item.config);
  if (!item.encryptedConfig || !safeStorage.isEncryptionAvailable()) throw new Error('无法解密 MCP 配置。');
  return serverSchema.parse(JSON.parse(safeStorage.decryptString(Buffer.from(item.encryptedConfig, 'base64'))));
}
export class Capabilities {
  constructor(
    private store: Store,
    private plugins: Plugins,
  ) {
    if (store.state.settings?.managedCapabilities?.some(item => item.config) && safeStorage.isEncryptionAvailable()) {
      store.mutate(state => {
        for (const item of state.settings.managedCapabilities ?? []) {
          if (!item.config) continue;
          item.encryptedConfig = protectConfig(item.config);
          delete item.config;
        }
      });
    }
  }
  private context(context: CapabilityContext) {
    const state = this.store.state;
    const terminal =
      'terminalId' in context ? state.terminals.find((item) => item.id === context.terminalId) : undefined;
    const chat =
      'conversationId' in context
        ? state.conversations.find((item) => item.id === context.conversationId)
        : undefined;
    if (!terminal && !chat) throw new Error('会话不存在');
    const workspace =
      terminal?.workspace ??
      chat?.workspace ??
      state.agents.find((item) => item.id === chat?.members[0])?.workspace;
    const remote = !!terminal?.remoteEndpoint;
    const limited = remote && (terminal?.remotePermission ?? DEFAULT_REMOTE_PERMISSION) !== 'full';
    return { workspace, remote, limited, terminal, chat };
  }
  private list(context: CapabilityContext) {
    const { workspace, remote, limited, terminal } = this.context(context);
    if (terminal?.target) return [];
    const items: NativeItem[] = this.store.state.plugins
      .filter((plugin) => !remote && plugin.kind === 'builtin')
      .map((plugin) => ({
        id: `extension:${plugin.id}:${plugin.revision}`,
        kind: isBuiltinMcp(plugin.id) ? 'mcp' : 'extension',
        name: plugin.name,
        description: plugin.id === 'github-mcp'
          ? 'GitHub 官方 MCP 全部工具集'
          : plugin.id === 'gitlab-mcp'
            ? `${gitlabAccessLabel(plugin.gitlabSettings)} · ${plugin.gitlabSettings?.project ?? '自托管 GitLab'}`
            : plugin.id === 'chrome-mcp'
              ? `${chromeModeLabel(plugin.chromeSettings)} · Google Chrome DevTools MCP`
              : 'YiSpace 内置扩展',
        unavailable: availablePlugin(plugin) ? undefined : '请先在插件中开启并连接',
      }));
    for (const engine of terminal && !remote ? [terminal.engine] : engineIds) {
      for (const dir of workspace && existsSync(workspace) ? [undefined, workspace] : [undefined]) {
        const catalog = new NativeCatalog(engine, dir);
        try {
          items.push(...catalog.skills());
        } catch {}
        if (remote) continue;
        try {
          items.push(...catalog.servers());
        } catch {}
      }
    }
    if (!limited) for (const server of this.store.state.settings?.sshServers ?? []) {
      items.push({
        id: 'ssh:' + server.id, kind: 'ssh', name: server.name, avatar: server.avatar,
        description: sshAddress(server),
      });
    }
    for (const item of items) {
      item.enabled = this.store.state.settings?.capabilityStates?.[item.id] ?? true;
      if (!item.enabled) item.unavailable = '已关闭';
    }
    if (limited)
      for (const item of items) {
        if (!workspace || !within(realpathSync(workspace), realpathSync(item.path!)))
          item.unavailable = '此远程权限只允许工作区内的技能';
      }
    return items;
  }
  private selected(context: CapabilityContext, ids: string[]) {
    const items = this.list(context);
    return [...new Set(ids)].map((id) => {
      const item = items.find((entry) => entry.id === id);
      if (!item || item.unavailable) throw new Error(item?.unavailable ?? '插件已变更，请重新选择');
      return item;
    });
  }
  async authorize(context: CapabilityContext, ids?: string[]) {
    if (!ids?.length) return;
    const items = this.selected(context, ids);
    return items.map((item) => item.name);
  }
  async authorizeInline(
    context: CapabilityContext,
    text: string,
    ids?: string[],
    inline?: InlineCapability[],
  ): Promise<{ capabilityNames?: string[]; inlineCapabilities?: InlineCapability[] }> {
    if (!ids?.length) {
      if (inline?.length) throw new Error('插件已变更，请重新选择');
      return {};
    }
    const items = this.selected(context, ids);
    const byId = new Map(items.map((item) => [item.id, item]));
    let normalized: InlineCapability[] | undefined;
    if (inline?.length) {
      let end = 0;
      normalized = inline.map((ref) => {
        const item = byId.get(ref.id);
        if (!item || ref.label !== '$' + item.name || ref.start < end || !text.startsWith(ref.label, ref.start))
          throw new Error('插件引用与正文位置不符，请重新选择插件');
        end = ref.start + ref.label.length;
        return { id: item.id, start: ref.start, label: ref.label, kind: item.kind };
      });
    }
    return { capabilityNames: items.map((item) => item.name), inlineCapabilities: normalized };
  }
  resolve(context: CapabilityContext, ids: string[], agent: string, model: string, runWorkspace?: string) {
    const { chat, terminal, workspace, remote } = this.context(context);
    const selected = this.selected(context, ids);
    const extensions = selected
      .filter((item) => item.kind === 'extension' || item.id.startsWith('extension:'))
      .map((item) => item.id.split(':')[1]);
    const plugins = remote
      ? { instructions: '', meetingConfig: undefined, pluginTools: [] as PluginTools[] }
      : this.plugins.runtime((chat ?? terminal)!.id, agent, model, extensions, runWorkspace ?? workspace);
    const hints: string[] = [];
    const external: PluginTools[] = [];
    for (const item of selected) {
      if (item.kind === 'ssh') hints.push(sshHint(findServer(this.store, item.id.slice(4))));
      if (item.kind === 'skill')
        hints.push(
          `请先读取技能 ${JSON.stringify(item.name)} 的 ${JSON.stringify(item.path)}，相对路径以该文件所在目录为准。若无法读取请明确说明。`,
        );
      if (item.kind === 'mcp' && item.config) {
        hints.push(`优先使用所选 MCP ${JSON.stringify(item.name)} 的工具。`);
        const engine = (item.engine ?? 'unknown').replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
        const namespace = `mcp_${engine}_${item.scope ?? 'legacy'}_${item.name}`;
        external.push(externalTools(item.config, workspace || this.store.root, namespace));
      }
    }
    if (terminal && plugins.meetingConfig)
      hints.push('腾讯会议 CLI 的 TMEET_CLI_CONFIG_DIR 为 ' + JSON.stringify(plugins.meetingConfig));
    if (chat && external.length) plugins.pluginTools.push(new TurnTools(external).asPlugin());
    else plugins.pluginTools.push(...external);
    if (external.length || (terminal && plugins.pluginTools.length))
      hints.push(
        '使用 yispace_capability：先不传参数列出本轮工具，再按清单中的 tool ID 和 inputSchema 调用。工具 ID 使用稳定的“插件编码_工具名”格式；只有原名唯一时才可省略前缀。不要猜测清单中不存在的工具名或参数。若有同名原生工具，优先原生，不重复执行。',
      );
    return {
      ...plugins,
      hints: hints.join('\n'),
      tools: remote ? undefined : new TurnTools(plugins.pluginTools),
      label: selected.map((item) => '$' + item.name).join(' '),
    };
  }
  async call(method: string, raw: unknown) {
    if (method === 'capability.list') {
      const context = contextSchema.parse(raw);
      if (context.restoreIds?.length) await this.plugins.waitForSelection(context.restoreIds);
      return this.list(context).map(publicItem);
    }
    const { engine, projectId, kind, id, target, json, content, enabled } = request.parse(raw);
    const workspace = this.store.state.terminalProjects.find(
      (project) => project.id === projectId,
    )?.workspace;
    if (projectId && !workspace) throw new Error('项目不存在');
    const catalog = new NativeCatalog(engine, workspace);
    const dest = target ? new NativeCatalog(target, workspace) : catalog;
    const entries = kind === 'skill' ? catalog.skills() : catalog.servers();
    const managed = this.store.state.settings.managedCapabilities ?? [];
    const saved = managed.filter(
      (entry) => entry.engine === engine && entry.kind === kind && entry.projectId === projectId,
    );
    if (method === 'capability.manage')
      return {
        path: kind === 'skill' ? catalog.roots[0] : catalog.file,
        items: [
          ...entries.map((item) => publicItem({ ...item, enabled: true })),
          ...saved.map((entry) => ({
            id: entry.id,
            kind: entry.kind,
            scope: projectId ? 'project' as const : 'global' as const,
            engine: entry.engine,
            name: entry.name,
            description: entry.description,
            path: kind === 'skill' ? join(entry.directory!, 'SKILL.md') : catalog.file,
            enabled: false,
          })),
        ],
      };
    const item = entries.find((entry) => entry.id === id);
    const savedItem = saved.find((entry) => entry.id === id);
    if (id && !item && !savedItem) throw new Error('内容已变更，请刷新');
    if (method === 'capability.toggle' && enabled !== undefined && (item || savedItem)) {
      if (savedItem && enabled) {
        if (kind === 'skill') {
          catalog.install(savedItem.directory!, savedItem.folder!);
          rmSync(savedItem.directory!, { recursive: true, force: true });
        } else {
          catalog.save(savedItem.name, restoreConfig(savedItem));
        }
        this.store.mutate((state) => {
          state.settings.managedCapabilities = (state.settings.managedCapabilities ?? []).filter(
            (entry) => entry.id !== savedItem.id,
          );
        });
        return true;
      }
      if (!item || enabled) return true;
      const snapshotId = randomUUID();
      const record = {
        id: snapshotId,
        engine,
        kind,
        projectId,
        name: item.name,
        description: item.description,
        ...(kind === 'mcp' && item.config ? { encryptedConfig: protectConfig(item.config) } : {}),
        ...(kind === 'skill'
          ? { directory: join(this.store.root, 'managed-capabilities', snapshotId), folder: basename(dirname(item.path!)) }
          : {}),
      } as const;
      if (kind === 'skill') {
        mkdirSync(dirname(record.directory!), { recursive: true });
        cpSync(dirname(item.path!), record.directory!, { recursive: true, errorOnExist: true });
        const directory = catalog.uninstallPath(item.id);
        rmSync(directory, { recursive: true });
      } else {
        if (!item.config) throw new Error('此 MCP 配置格式暂不支持停用保存');
        catalog.save(item.name, undefined, item.id);
      }
      this.store.mutate((state) => {
        state.settings.managedCapabilities = [...(state.settings.managedCapabilities ?? []), record];
      });
      return true;
    }
    if (savedItem && method === 'capability.remove') {
      await confirm('永久删除此能力？', savedItem.name + '\n删除后无法从 YiSpace 恢复。');
      if (savedItem.directory) rmSync(savedItem.directory, { recursive: true, force: true });
      this.store.mutate((state) => {
        state.settings.managedCapabilities = (state.settings.managedCapabilities ?? []).filter(
          (entry) => entry.id !== savedItem.id,
        );
      });
      return true;
    }
    if (savedItem && method === 'capability.read') {
      if (kind === 'skill') return readFileSync(join(savedItem.directory!, 'SKILL.md'), 'utf8');
      return JSON.stringify({ mcpServers: { [savedItem.name]: restoreConfig(savedItem) } }, null, 2);
    }
    if (savedItem) throw new Error('请先启用此能力再编辑');
    if (method === 'capability.open' && item?.path) {
      const error = await shell.openPath(dirname(item.path));
      if (error) throw new Error(error);
    } else if (kind === 'skill') {
      if (method === 'capability.import') {
        const pick = await dialog.showOpenDialog({
          title: '选择包含 SKILL.md 的文件夹',
          properties: ['openDirectory'],
        });
        if (pick.canceled) return false;
        catalog.install(pick.filePaths[0]);
      } else if (method === 'capability.copy' && item?.path) dest.install(dirname(item.path));
      else if (method === 'capability.read' && item?.path) {
        if (statSync(item.path).size > 512000) throw new Error('文件过大，请打开目录查看');
        return readFileSync(item.path, 'utf8');
      } else if (method === 'capability.save' && item?.path && content !== undefined) {
        catalog.saveSkill(item.id, content);
      } else if (method === 'capability.remove' && item) {
        const directory = catalog.uninstallPath(item.id);
        await confirm('将整个技能目录移入回收站？', directory + '\n共享该目录的其他工具也会受到影响。');
        await shell.trashItem(catalog.uninstallPath(item.id));
      } else throw new Error('不支持的技能操作');
    } else if (method === 'capability.read' && item) {
      return JSON.stringify({ mcpServers: { [item.name]: item.config ?? item.raw ?? {} } }, null, 2);
    } else if (method === 'capability.save' && json) {
      let parsed;
      try {
        parsed = JSON.parse(json);
      } catch {
        throw new Error('请输入有效的 MCP JSON');
      }
      const checked = z.record(serverName, serverSchema).safeParse(parsed?.mcpServers ?? parsed);
      if (!checked.success)
        throw new Error('不支持此配置，请提供服务名及 command、args、env 或 url、headers');
      const servers = checked.data;
      const names = Object.keys(servers);
      if (!names.length || (item && (names.length !== 1 || names[0] !== item.name)))
        throw new Error('请填写 MCP 配置，编辑时须保持原名');
      if (!item && entries.some((entry) => names.includes(entry.name)))
        throw new Error('存在同名 MCP，请使用编辑');
      await confirm(
        '保存 MCP 配置？',
        `${names.join('、')}\n${catalog.file}\n原生工具可能自动执行其中的程序，仅添加可信配置。${workspace ? '项目配置可能提交到 Git，请勿包含密钥。' : ''}`,
      );
      catalog.saveAll(servers, id);
    } else if (method === 'capability.remove' && item) {
      await confirm('移除 MCP 配置？', item.name + '\n' + catalog.file);
      catalog.save(item.name, undefined, item.id);
    } else if (method === 'capability.copy' && item?.config) {
      await confirm('复制 MCP 配置（包括环境变量和请求头）？', item.name + '\n' + dest.file);
      dest.save(item.name, item.config);
    } else if (method === 'capability.test' && item?.config) {
      const tools = externalTools(item.config, workspace || this.store.root);
      try {
        return (await tools.open()).map((tool) => tool.name);
      } finally {
        await tools.close();
      }
    } else throw new Error('不支持此 MCP 操作');
    return true;
  }
}
