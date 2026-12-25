import { basename, resolve } from 'node:path';
import { openAsBlob } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { within } from '../native-catalog';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { DynamicToolFunctionSpec } from '../runtime/protocol/v2/DynamicToolFunctionSpec';
import { toolResult, type PluginTools } from './plugin-tools';

const endpoint = 'https://api.githubcopilot.com/mcp/';
const restEndpoint = 'https://api.github.com';
const supplementalTools: (DynamicToolFunctionSpec & { type: 'function' })[] = [
  {
    type: 'function',
    name: 'github_mcp_create_release',
    description: 'Create a GitHub release for a tag.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
        tag_name: { type: 'string' },
        name: { type: 'string' },
        body: { type: 'string' },
        draft: { type: 'boolean' },
        prerelease: { type: 'boolean' },
        target_commitish: { type: 'string' },
        generate_release_notes: { type: 'boolean' },
      },
      required: ['owner', 'repo', 'tag_name'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'github_mcp_upload_release_asset',
    description: 'Upload a local file as an asset on an existing GitHub release.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
        release_id: { type: 'integer' },
        file_path: { type: 'string' },
        name: { type: 'string' },
        label: { type: 'string' },
      },
      required: ['owner', 'repo', 'release_id', 'file_path'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'github_mcp_list_issues',
    description: 'List issues in a GitHub repository. Pull requests are excluded by GitHub.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
        state: { type: 'string', enum: ['open', 'closed', 'all'] },
        labels: { type: 'string' },
        assignee: { type: 'string' },
        per_page: { type: 'integer', minimum: 1, maximum: 100 },
        page: { type: 'integer', minimum: 1 },
      },
      required: ['owner', 'repo'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'github_mcp_get_issue',
    description: 'Get a GitHub issue and its current state.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
        issue_number: { type: 'integer', minimum: 1 },
      },
      required: ['owner', 'repo', 'issue_number'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'github_mcp_create_issue',
    description: 'Create an issue in a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        assignees: { type: 'array', items: { type: 'string' } },
        labels: { type: 'array', items: { type: 'string' } },
        milestone: { type: 'integer' },
      },
      required: ['owner', 'repo', 'title'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'github_mcp_create_issue_comment',
    description: 'Reply to a GitHub issue or pull request conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
        issue_number: { type: 'integer', minimum: 1 },
        body: { type: 'string' },
      },
      required: ['owner', 'repo', 'issue_number', 'body'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'github_mcp_update_issue',
    description: 'Update issue fields or close/reopen an issue.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
        issue_number: { type: 'integer', minimum: 1 },
        title: { type: 'string' },
        body: { type: 'string' },
        state: { type: 'string', enum: ['open', 'closed'] },
        state_reason: { type: 'string', enum: ['completed', 'not_planned'] },
        labels: { type: 'array', items: { type: 'string' } },
        assignees: { type: 'array', items: { type: 'string' } },
      },
      required: ['owner', 'repo', 'issue_number'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'github_mcp_list_releases',
    description: 'List releases for a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
        per_page: { type: 'integer', minimum: 1, maximum: 100 },
        page: { type: 'integer', minimum: 1 },
      },
      required: ['owner', 'repo'],
      additionalProperties: false,
    },
  },
];

type Args = Record<string, unknown>;
type ConfirmUpload = (detail: string) => Promise<boolean>;
function text(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${key} must be a non-empty string.`);
  return value.trim();
}
function integer(args: Args, key: string): number {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new Error(`${key} must be a positive integer.`);
  return value;
}
function repoPath(args: Args, suffix: string) {
  const owner = encodeURIComponent(text(args, 'owner'));
  const repo = encodeURIComponent(text(args, 'repo'));
  return `/repos/${owner}/${repo}${suffix}`;
}

class GitHubMcpTools implements PluginTools {
  namespace = 'github_mcp';
  private client = new Client({ name: 'YiSpace', version: '0.7' });
  private catalog = new Map<string, Tool>();

  constructor(private token: () => string, private workspace?: string, private confirmUpload?: ConfirmUpload) {}

  async open(signal?: AbortSignal) {
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
      fetch: async (input, init) => {
        if (String(input) !== endpoint) throw new Error('GitHub MCP endpoint is invalid.');
        const headers = new Headers(init?.headers);
        headers.set('Authorization', 'Bearer ' + this.token());
        headers.set('X-MCP-Toolsets', 'all');
        return fetch(input, { ...init, headers, redirect: 'error' });
      },
    });
    try {
      await this.client.connect(transport, { signal, timeout: 20000 });
      let cursor: string | undefined;
      do {
        const page = await this.client.listTools({ cursor }, { signal, timeout: 20000 });
        for (const tool of page.tools) this.catalog.set(tool.name, tool);
        cursor = page.nextCursor;
        if (this.catalog.size > 1000) throw new Error('GitHub MCP returned too many tools.');
      } while (cursor);
      if (!this.catalog.size) throw new Error('GitHub MCP returned no tools.');
      const official = [...this.catalog.values()].map((tool) => ({
        type: 'function' as const,
        name: `${this.namespace}_${tool.name}`,
        description: tool.description ?? '',
        inputSchema: JSON.parse(JSON.stringify(tool.inputSchema)) as DynamicToolFunctionSpec['inputSchema'],
      }));
      const names = new Set(official.map((tool) => tool.name));
      return [...official, ...supplementalTools.filter((tool) => !names.has(tool.name))];
    } catch {
      await this.client.close().catch(() => {});
      throw new Error('GitHub MCP connection failed. Check the token and network connection.');
    }
  }

  private async request(path: string, method = 'GET', body?: unknown) {
    const response = await fetch(`${restEndpoint}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token()}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
    });
    const payload = await response.text();
    if (!response.ok) throw new Error(`GitHub API ${response.status}: ${payload.slice(0, 4000)}`);
    return payload ? (JSON.parse(payload) as unknown) : {};
  }

  private async callSupplemental(name: string, args: Args) {
    switch (name) {
      case 'create_release':
        return this.request(repoPath(args, '/releases'), 'POST', {
          tag_name: text(args, 'tag_name'),
          ...(typeof args.name === 'string' ? { name: args.name } : {}),
          ...(typeof args.body === 'string' ? { body: args.body } : {}),
          ...(typeof args.draft === 'boolean' ? { draft: args.draft } : {}),
          ...(typeof args.prerelease === 'boolean' ? { prerelease: args.prerelease } : {}),
          ...(typeof args.target_commitish === 'string' ? { target_commitish: args.target_commitish } : {}),
          ...(typeof args.generate_release_notes === 'boolean'
            ? { generate_release_notes: args.generate_release_notes }
            : {}),
        });
      case 'upload_release_asset': {
        if (!this.workspace || !this.confirmUpload) throw new Error('请在已绑定的本地工作区中上传文件。');
        const releaseId = integer(args, 'release_id');
        const root = await realpath(this.workspace);
        const candidate = resolve(root, text(args, 'file_path'));
        if (!within(root, candidate)) throw new Error('仅可上传工作区内的文件。');
        const path = await realpath(candidate);
        if (!within(root, path)) throw new Error('仅可上传工作区内的文件。');
        const info = await stat(path);
        if (!info.isFile()) throw new Error('file_path must point to a regular file.');
        if (info.size > 2 * 1024 * 1024 * 1024) throw new Error('Release assets cannot exceed 2 GiB.');
        const owner = text(args, 'owner');
        const repo = text(args, 'repo');
        const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : basename(path);
        if (![owner, repo].every(value => /^[\w.-]+$/.test(value) && !/^\.{1,2}$/.test(value)) || /[\r\n]/.test(name))
          throw new Error('仓库名或附件名称无效。');
        if (!await this.confirmUpload(`目标：${owner}/${repo} · Release #${releaseId}\n本地文件：${path}\n上传名称：${name}\n大小：${info.size} 字节`))
          throw new Error('已取消上传。');
        const release = (await this.request(repoPath(args, `/releases/${releaseId}`))) as {
          upload_url?: string;
        };
        if (!release.upload_url) throw new Error('GitHub did not return an upload URL for this release.');
        const upload = new URL(release.upload_url.replace(/\{[^}]+\}$/, ''));
        if (upload.protocol !== 'https:' || upload.hostname !== 'uploads.github.com')
          throw new Error('Unexpected GitHub release upload host.');
        upload.searchParams.set('name', name);
        if (typeof args.label === 'string' && args.label.trim())
          upload.searchParams.set('label', args.label.trim());
        const body = await openAsBlob(path);
        const current = await stat(path);
        if (await realpath(path) !== path || info.dev !== current.dev || info.ino !== current.ino ||
          info.size !== current.size || info.mtimeMs !== current.mtimeMs) throw new Error('文件已变更，请重新确认上传。');
        const response = await fetch(upload, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.token()}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'Content-Type': 'application/octet-stream',
          },
          body,
          redirect: 'error',
        });
        const payload = await response.text();
        if (!response.ok)
          throw new Error(`GitHub asset upload ${response.status}: ${payload.slice(0, 4000)}`);
        return JSON.parse(payload) as unknown;
      }
      case 'list_issues': {
        const query = new URLSearchParams();
        for (const key of ['state', 'labels', 'assignee'] as const)
          if (typeof args[key] === 'string') query.set(key, args[key] as string);
        query.set(
          'per_page',
          String(typeof args.per_page === 'number' ? Math.min(100, Math.max(1, args.per_page)) : 30),
        );
        query.set('page', String(typeof args.page === 'number' ? Math.max(1, args.page) : 1));
        return this.request(repoPath(args, `/issues?${query}`));
      }
      case 'get_issue':
        return this.request(repoPath(args, `/issues/${integer(args, 'issue_number')}`));
      case 'create_issue': {
        const body: Args = { title: text(args, 'title') };
        for (const key of ['body', 'assignees', 'labels', 'milestone'])
          if (args[key] !== undefined) body[key] = args[key];
        return this.request(repoPath(args, '/issues'), 'POST', body);
      }
      case 'create_issue_comment':
        return this.request(repoPath(args, `/issues/${integer(args, 'issue_number')}/comments`), 'POST', {
          body: text(args, 'body'),
        });
      case 'update_issue': {
        const body: Args = {};
        for (const key of ['title', 'body', 'state', 'state_reason', 'labels', 'assignees'] as const)
          if (args[key] !== undefined) body[key] = args[key];
        if (!Object.keys(body).length) throw new Error('Provide at least one issue field to update.');
        return this.request(repoPath(args, `/issues/${integer(args, 'issue_number')}`), 'PATCH', body);
      }
      case 'list_releases': {
        const query = new URLSearchParams({
          per_page: String(
            typeof args.per_page === 'number' ? Math.min(100, Math.max(1, args.per_page)) : 30,
          ),
          page: String(typeof args.page === 'number' ? Math.max(1, args.page) : 1),
        });
        return this.request(repoPath(args, `/releases?${query}`));
      }
      default:
        throw new Error('Unknown GitHub helper tool.');
    }
  }

  async call(name: string, args: Record<string, unknown>) {
    const prefix = `${this.namespace}_`;
    const originalName = name.startsWith(prefix) ? name.slice(prefix.length) : name;
    if (this.catalog.has(originalName)) {
      const result = await this.client.callTool({ name: originalName, arguments: args });
      return toolResult(result.content, !result.isError);
    }
    if (!supplementalTools.some((tool) => tool.name === `${this.namespace}_${originalName}`))
      throw new Error("GitHub tool was not found in this turn's catalog.");
    return toolResult(await this.callSupplemental(originalName, args));
  }

  close() {
    return this.client.close();
  }
}

export class GitHubMcp {
  constructor(
    private read: () => string,
    private save: (value: string) => void,
    private confirmUpload?: ConfirmUpload,
  ) {}

  async configure(token: string, signal: AbortSignal) {
    const value = token.trim();
    if (!value || value.length > 512 || /\s/.test(value)) throw new Error('Enter a valid GitHub token.');
    await this.verify(signal, value);
    signal.throwIfAborted();
    this.save(value);
  }

  async verify(signal: AbortSignal, token = this.read()) {
    if (!token) throw new Error('Configure a GitHub token first.');
    const tools = new GitHubMcpTools(() => token);
    try {
      await tools.open(signal);
    } finally {
      await tools.close().catch(() => {});
    }
  }

  tools(check: () => void, workspace?: string) {
    return new GitHubMcpTools(() => {
      check();
      const token = this.read();
      if (!token) throw new Error('GitHub token was removed. Configure it again.');
      return token;
    }, workspace, this.confirmUpload);
  }

  clear() {
    this.save('');
  }
}
