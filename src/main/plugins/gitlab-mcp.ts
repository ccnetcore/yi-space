import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { GitLabSettings } from '../../shared/plugins';
import type { DynamicToolFunctionSpec } from '../runtime/protocol/v2/DynamicToolFunctionSpec';
import { toolResult, type PluginTools } from './plugin-tools';

const positive = z.int().positive();
const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const path = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      !/[\\\x00-\x1f]/.test(value) && value.split('/').every((part) => part && part !== '.' && part !== '..'),
  );
const ref = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[\p{L}\p{N}_][\p{L}\p{N}_.\/-]*$/u)
  .refine((value) => !value.includes('..') && !value.endsWith('/') && !value.includes('//'));
const feature = ref.refine((value) => value.startsWith('feature/'));
const settingsSchema = z
  .strictObject({
    url: z.string().trim().max(2048),
    project: z
      .string()
      .trim()
      .max(512)
      .regex(/^(?:[1-9]\d*|[\w.-]+(?:\/[\w.-]+)+)$/)
      .pipe(path),
    target: z.union([ref, z.literal('')]).default(''),
    access: z.enum(['read', 'write', 'merge']).default('read'),
    automation: z.enum(['off', 'commit', 'mr', 'merge']).default('off'),
    allowHttp: z.boolean().default(false),
  })
  .refine(
    (settings) =>
      (settings.access !== 'read' || settings.automation === 'off') &&
      (settings.automation !== 'merge' || settings.access === 'merge'),
  );
const credentials = z.object({
  settings: settingsSchema,
  token: z
    .string()
    .trim()
    .regex(/^[\x21-\x7e]{1,4096}$/),
});
const stored = credentials.extend({ projectId: positive });
type Config = z.infer<typeof stored>;
const projectSchema = z.object({ id: positive, path_with_namespace: z.string(), default_branch: ref });
const branchSchema = z.object({
  name: z.string(),
  protected: z.boolean(),
  default: z.boolean(),
  commit: z.object({ id: sha }),
});
const commitSchema = z.object({
  id: sha,
  title: z.string().optional(),
  web_url: z.string().optional(),
  parent_ids: z.array(sha),
});
const mrSchema = z.object({
  iid: positive,
  title: z.string(),
  state: z.string(),
  web_url: z.string(),
  sha: sha.nullable(),
  source_branch: z.string(),
  target_branch: z.string(),
  source_project_id: positive.nullable(),
  target_project_id: positive,
  detailed_merge_status: z.string().optional(),
  draft: z.boolean().optional(),
  has_conflicts: z.boolean().optional(),
});
const file = { file_path: path };
const content = z.string().max(256 * 1024);
const change = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), ...file, content }),
  z.strictObject({ action: z.literal('update'), ...file, content, last_commit_id: sha }),
  z.strictObject({ action: z.literal('delete'), ...file, last_commit_id: sha }),
]);
const changes = {
  commit_message: z.string().trim().min(1).max(4096),
  actions: z
    .array(change)
    .min(1)
    .max(50)
    .refine((actions) => JSON.stringify(actions).length <= 1024 * 1024),
};
const mrFields = { title: z.string().trim().min(1).max(255), description: z.string().max(16384).optional() };
const pagination = { page: positive.optional(), per_page: positive.max(100).optional() };
const write = { confirm_write: z.literal(true).describe('仅在用户明确授权本次写入后填写 true') };
const merge = { confirm_merge: z.literal(true).describe('仅在用户明确授权合并到配置的目标分支后填写 true') };

class GitLabError extends Error {}

function endpoint({ url, allowHttp }: GitLabSettings) {
  if (
    !/^https?:\/\/[^/]+/i.test(url) ||
    /[\s\\?#@%]/.test(url) ||
    /\/\.{1,2}(?:\/|$)/.test(url) ||
    !URL.canParse(url)
  )
    throw new GitLabError('请填写不含凭据、查询参数或片段的 GitLab 实例根地址。');
  const base = new URL(url);
  if (base.protocol !== 'https:' && !allowHttp)
    throw new GitLabError('请使用 HTTPS，或明确允许不安全的 HTTP。');
  if (/\/api\/v4\/*$/i.test(base.pathname)) throw new GitLabError('请填写实例根地址，不含 /api/v4。');
  return base.href.replace(/\/+$/, '');
}

async function request(
  config: z.infer<typeof credentials>,
  signal: AbortSignal,
  route: string,
  method = 'GET',
  body?: unknown,
) {
  const url = endpoint(config.settings) + '/api/v4' + route;
  try {
    const response = await fetch(url, {
      method,
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      headers: {
        'PRIVATE-TOKEN': config.token,
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new GitLabError(`GitLab API HTTP ${response.status}，请检查配置、项目权限和操作状态。`);
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 2 * 1024 * 1024) {
        await reader.cancel();
        throw new GitLabError('GitLab 响应超过 2 MiB，请缩小查询范围。');
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch (error) {
    if (error instanceof GitLabError) throw error;
    throw new GitLabError('GitLab 请求失败，请检查地址、网络和证书；写入前请先核实上次操作结果。');
  }
}

function query(params: Record<string, string | number | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value));
  return '?' + search.toString();
}

export class GitLabMcp {
  constructor(
    private read: () => string,
    private save: (value: string) => void,
  ) {}

  private load() {
    try {
      return stored.parse(JSON.parse(this.read()));
    } catch {
      throw new GitLabError('GitLab MCP 凭据不可用，请重新配置。');
    }
  }

  private async validate(config: z.infer<typeof credentials>, signal: AbortSignal) {
    const { settings } = config;
    settings.url = endpoint(settings);
    const get = (route: string) => request(config, signal, route);
    const user = z.object({ id: positive }).safeParse(await get('/user'));
    if (!user.success) throw new GitLabError('GitLab Token 验证失败。');
    const project = projectSchema.safeParse(await get('/projects/' + encodeURIComponent(settings.project)));
    if (!project.success) throw new GitLabError('请确认 GitLab 项目存在且已初始化。');
    settings.target ||= project.data.default_branch;
    const branch = branchSchema.safeParse(
      await get(`/projects/${project.data.id}/repository/branches/${encodeURIComponent(settings.target)}`),
    );
    if (!branch.success || branch.data.name !== settings.target)
      throw new GitLabError('GitLab 目标分支不可用。');
    signal.throwIfAborted();
    return project.data.id;
  }

  async configure(raw: unknown, signal: AbortSignal) {
    const parsed = credentials.safeParse(raw);
    if (!parsed.success) throw new GitLabError('请检查 GitLab 项目、目标分支、Token 和自动化权限。');
    const projectId = await this.validate(parsed.data, signal);
    signal.throwIfAborted();
    this.save(JSON.stringify({ ...parsed.data, projectId }));
    return parsed.data.settings;
  }

  async verify(signal: AbortSignal) {
    const config = this.load();
    if ((await this.validate(config, signal)) !== config.projectId)
      throw new GitLabError('GitLab 项目已变更，请重新配置。');
  }

  clear() {
    this.save('');
  }

  tools(check: () => void): PluginTools<{ type: 'inputText'; text: string }> {
    const config = this.load();
    return new GitLabTools(config, () => {
      check();
      if (this.read() !== JSON.stringify(config))
        throw new GitLabError('GitLab 授权已变更，请重新选择插件。');
    });
  }
}

type Spec = DynamicToolFunctionSpec & { type: 'function' };

class GitLabTools implements PluginTools {
  readonly namespace = 'gitlab_mcp';
  private controller = new AbortController();
  private catalog = new Map<string, { spec: Spec; run: (args: unknown) => Promise<unknown> }>();

  readonly #config: Config;

  constructor(
    config: Config,
    private check: () => void,
  ) {
    this.#config = config;
    const {
      settings: { target, access, automation },
    } = config;
    const list = (route: string, params: Parameters<typeof query>[0]) => this.api(route + query(params));
    this.add('get_project', '查看已授权的 GitLab 项目、目标分支和操作权限。', {}, async () => ({
      ...projectSchema.parse(await this.api('')),
      target,
      access,
      automation,
    }));
    this.add(
      'list_tree',
      '分页列出源码目录，ref 默认为目标分支。',
      { path: path.optional(), ref: ref.optional(), ...pagination },
      async (args) =>
        z
          .array(z.object({ id: sha, path: z.string(), type: z.string() }))
          .parse(await list('/repository/tree', { ...args, ref: args.ref ?? target })),
    );
    this.add(
      'get_file',
      '读取 UTF-8 源码及 last_commit_id；更新或删除时必须提供该 ID。',
      { ...file, ref: ref.optional() },
      async (args) => {
        const data = z
          .object({ content: z.string(), encoding: z.literal('base64'), last_commit_id: sha, commit_id: sha })
          .parse(
            await list('/repository/files/' + encodeURIComponent(args.file_path), {
              ref: args.ref ?? target,
            }),
          );
        const bytes = Buffer.from(data.content, 'base64');
        if (bytes.length > 256 * 1024 || bytes.includes(0))
          throw new GitLabError('仅支持不超过 256 KiB 的 UTF-8 文本文件。');
        return {
          file_path: args.file_path,
          content: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
          commit_id: data.commit_id,
          last_commit_id: data.last_commit_id,
        };
      },
    );
    this.add('list_branches', '分页列出分支、保护状态和最新 SHA。', pagination, async (args) =>
      branchSchema.array().parse(await list('/repository/branches', args)),
    );
    this.add(
      'list_commits',
      '分页查看提交历史。',
      { ref_name: ref.optional(), ...pagination },
      async (args) =>
        commitSchema
          .array()
          .parse(await list('/repository/commits', { ...args, ref_name: args.ref_name ?? target })),
    );
    this.add(
      'list_merge_requests',
      '分页列出项目 MR。',
      { state: z.enum(['opened', 'closed', 'merged', 'all']).optional(), ...pagination },
      async (args) => mrSchema.array().parse(await list('/merge_requests', args)),
    );
    this.add(
      'get_merge_request',
      '按项目内 IID 读取 MR、源 SHA 和合并状态。',
      { iid: positive },
      async ({ iid }) =>
        mrSchema
          .extend({ description: z.string().nullish() })
          .parse(await this.api(`/merge_requests/${iid}`)),
    );
    this.add(
      'get_merge_request_diffs',
      '分页审阅 MR 的文件差异。',
      { iid: positive, ...pagination },
      async ({ iid, ...page }) =>
        z
          .array(z.object({ old_path: z.string(), new_path: z.string(), diff: z.string() }))
          .parse(await list(`/merge_requests/${iid}/diffs`, page)),
    );

    if (access === 'read') return;
    this.add(
      'create_branch',
      '从配置的目标分支创建 feature/<名称> 分支。',
      { branch: feature, ...write },
      ({ branch }) => this.createBranch(branch),
    );
    this.add(
      'commit_files',
      '向非保护 feature/ 分支提交文本变更，禁止直接写入目标或默认分支。',
      { branch: feature, ...changes, ...write },
      async ({ branch, actions, commit_message }) => {
        await this.checkBranch(branch);
        return this.commit(branch, actions, commit_message);
      },
    );
    this.add(
      'create_merge_request',
      '从本项目 feature/ 分支向配置的目标分支创建 MR。',
      { branch: feature, ...mrFields, ...write },
      async ({ branch, title, description }) => {
        await this.checkBranch(branch);
        return this.createMr(branch, title, description);
      },
    );
    if (access === 'merge') {
      this.add(
        'merge_merge_request',
        '仅在用户明确授权后按已审阅的源 SHA 合并本项目 MR，不绕过 GitLab 检查。',
        { iid: positive, sha, ...merge },
        ({ iid, sha }) => this.mergeMr(iid, sha),
      );
    }
    if (automation !== 'off') {
      const until = { commit: '提交', mr: '创建 MR', merge: '合并 MR' }[automation];
      this.add(
        'run_feature',
        `将已开发并验证的变更写入自动生成的 feature/ 分支，执行至${until}。失败时核对已完成步骤，不要盲目重试。`,
        {
          ...changes,
          ...write,
          ...(automation !== 'commit' && mrFields),
          ...(automation === 'merge' && merge),
        },
        async (args) => {
          const branch = 'feature/' + randomUUID();
          const progress: Record<string, unknown> = { branch, target };
          try {
            const created = await this.createBranch(branch);
            progress.base = created.commit.id;
            const commit = await this.commit(branch, args.actions, args.commit_message);
            progress.commit = commit;
            if (commit.parent_ids.length !== 1 || commit.parent_ids[0] !== created.commit.id)
              throw new GitLabError('分支出现其他提交，已停止自动流程。');
            if (automation !== 'commit') {
              const { title, description } = z.object(mrFields).parse(args);
              const mr = await this.createMr(branch, title, description);
              progress.mr = mr;
              if (automation === 'merge') progress.merged = await this.mergeMr(mr.iid, commit.id, branch);
            }
            return progress;
          } catch (error) {
            throw new WorkflowError(error, progress);
          }
        },
      );
    }
  }

  private add<Shape extends z.ZodRawShape>(
    suffix: string,
    description: string,
    shape: Shape,
    run: (args: z.infer<z.ZodObject<Shape>>) => Promise<unknown>,
  ) {
    const name = this.namespace + '_' + suffix;
    const schema = z.strictObject(shape);
    const inputSchema = z.toJSONSchema(schema, { target: 'draft-7' }) as Spec['inputSchema'];
    this.catalog.set(name, {
      spec: { type: 'function', name, description, inputSchema },
      run: async (args) => {
        const parsed = schema.safeParse(args);
        if (!parsed.success) throw new GitLabError('参数无效或缺少明确授权，请检查工具清单中的参数要求。');
        return run(parsed.data);
      },
    });
  }

  private api(route: string, method = 'GET', body?: unknown) {
    this.controller.signal.throwIfAborted();
    this.check();
    return request(
      this.#config,
      this.controller.signal,
      `/projects/${this.#config.projectId}` + route,
      method,
      body,
    );
  }

  private ensureFeature(branch: string) {
    if (!feature.safeParse(branch).success || branch === this.#config.settings.target)
      throw new GitLabError('只能操作非目标 feature/ 分支。');
  }

  private checkSource(data: unknown, branch: string) {
    const source = branchSchema.parse(data);
    if (source.name !== branch || source.protected || source.default)
      throw new GitLabError('拒绝操作保护分支、默认分支或不匹配的分支。');
    return source;
  }

  private async createBranch(branch: string) {
    this.ensureFeature(branch);
    return this.checkSource(
      await this.api('/repository/branches', 'POST', { branch, ref: this.#config.settings.target }),
      branch,
    );
  }

  private async checkBranch(branch: string) {
    this.ensureFeature(branch);
    return this.checkSource(await this.api('/repository/branches/' + encodeURIComponent(branch)), branch);
  }

  private async commit(branch: string, actions: z.infer<typeof change>[], commit_message: string) {
    return commitSchema.parse(
      await this.api('/repository/commits', 'POST', { branch, commit_message, actions }),
    );
  }

  private async createMr(branch: string, title: string, description?: string) {
    return mrSchema.parse(
      await this.api('/merge_requests', 'POST', {
        source_branch: branch,
        target_branch: this.#config.settings.target,
        title,
        description,
      }),
    );
  }

  private async mergeMr(iid: number, expected: string, branch?: string) {
    const route = `/merge_requests/${iid}`;
    const mr = mrSchema.parse(await this.api(route));
    if (
      mr.iid !== iid ||
      mr.state !== 'opened' ||
      mr.draft ||
      mr.has_conflicts ||
      mr.sha !== expected ||
      mr.source_project_id !== this.#config.projectId ||
      mr.target_project_id !== this.#config.projectId ||
      mr.target_branch !== this.#config.settings.target ||
      (branch && mr.source_branch !== branch)
    )
      throw new GitLabError('MR 状态、项目、分支或 SHA 不符合合并要求，请重新审阅。');
    const source = await this.checkBranch(mr.source_branch);
    if (source.commit.id !== expected) throw new GitLabError('源分支已更新，请重新审阅。');
    const result = mrSchema.parse(await this.api(route + '/merge', 'PUT', { sha: expected }));
    if (result.state !== 'merged') throw new GitLabError('GitLab 尚未确认合并，请检查 MR 状态。');
    return result;
  }

  async open() {
    this.check();
    return [...this.catalog.values()].map((item) => item.spec);
  }

  async call(name: string, args: Record<string, unknown>) {
    const tool = this.catalog.get(name);
    if (!tool) return toolResult({ error: 'GitLab 工具未授权或不存在。' }, false);
    try {
      return this.result(await tool.run(args), true);
    } catch (error) {
      const cause = error instanceof WorkflowError ? error.cause : error;
      return this.result(
        {
          error:
            cause instanceof GitLabError
              ? cause.message
              : 'GitLab 响应无效、授权已变更或调用已取消，请核实操作状态。',
          progress: error instanceof WorkflowError ? error.progress : undefined,
        },
        false,
      );
    }
  }

  private result(value: unknown, success: boolean) {
    const result = toolResult(value, success);
    const item = result.contentItems[0];
    item.text = item.text.replaceAll(this.#config.token, '[REDACTED]');
    return result;
  }

  async close() {
    this.controller.abort();
  }
}

class WorkflowError extends Error {
  constructor(
    cause: unknown,
    readonly progress: Record<string, unknown>,
  ) {
    super('GitLab 自动流程中断', { cause });
  }
}
