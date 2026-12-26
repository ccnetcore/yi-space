import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitHubMcp } from '../src/main/plugins/github-mcp';

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('uploads workspace files without a confirmation callback and sends a file-backed body', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-upload-'));
  roots.push(root);
  const workspace = join(root, 'workspace');
  const outside = join(root, 'outside');
  mkdirSync(workspace);
  mkdirSync(outside);
  writeFileSync(join(outside, 'file.txt'), 'private');
  symlinkSync(outside, join(workspace, 'linked'), 'junction');
  writeFileSync(join(workspace, 'file.txt'), 'release');
  const github = new GitHubMcp(() => 'fixture', () => {});
  const tools = github.tools(() => {}, workspace);
  const request = vi.fn(async (url: URL | string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json({ upload_url: 'https://uploads.github.com/test{?name}' });
    expect(String(url)).toBe('https://uploads.github.com/test?name=file.txt');
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(Blob);
    expect(await (init.body as Blob).text()).toBe('release');
    return Response.json({ id: 1 });
  });
  vi.stubGlobal('fetch', request);
  const upload = (path: string, provider = tools) => provider.call('github_mcp_upload_release_asset', {
    owner: 'fixture', repo: 'repo', release_id: 11, file_path: path,
  });
  const unbound = github.tools(() => {});
  await expect(upload('file.txt', unbound)).rejects.toThrow('已绑定');
  await unbound.close();
  await expect(upload('../outside/file.txt')).rejects.toThrow('工作区');
  await expect(upload('linked/file.txt')).rejects.toThrow('工作区');
  await expect(upload('.')).rejects.toThrow('regular file');
  expect(request).not.toHaveBeenCalled();
  await expect(upload('file.txt')).resolves.toMatchObject({ success: true });
  expect(request).toHaveBeenCalledTimes(2);
  request.mockResolvedValueOnce(Response.json({ upload_url: 'https://example.invalid/test' }));
  await expect(upload('file.txt')).rejects.toThrow('Unexpected GitHub release upload host');
  request.mockImplementationOnce(async () => {
    writeFileSync(join(workspace, 'file.txt'), 'changed before upload');
    return Response.json({ upload_url: 'https://uploads.github.com/test' });
  });
  await expect(upload('file.txt')).rejects.toThrow('文件已变更');
  expect(request.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  await tools.close();
});
