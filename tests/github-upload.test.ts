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

it('restricts uploads to confirmed workspace files and sends a file-backed body', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-upload-'));
  roots.push(root);
  const workspace = join(root, 'workspace');
  const outside = join(root, 'outside');
  mkdirSync(workspace);
  mkdirSync(outside);
  writeFileSync(join(outside, 'file.txt'), 'private');
  symlinkSync(outside, join(workspace, 'linked'), 'junction');
  writeFileSync(join(workspace, 'file.txt'), 'release');
  const confirm = vi.fn(async (_detail: string) => false);
  const tools = new GitHubMcp(() => 'fixture', () => {}, confirm).tools(() => {}, workspace);
  const request = vi.fn(async (_url: URL | string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json({ upload_url: 'https://uploads.github.com/test{?name}' });
    expect(init.body).toBeInstanceOf(Blob);
    expect(await (init.body as Blob).text()).toBe('release');
    return Response.json({ id: 1 });
  });
  vi.stubGlobal('fetch', request);
  const upload = (path: string) => tools.call('github_mcp_upload_release_asset', {
    owner: 'fixture', repo: 'repo', release_id: 11, file_path: path,
  });
  await expect(upload('../outside/file.txt')).rejects.toThrow('工作区');
  await expect(upload('linked/file.txt')).rejects.toThrow('工作区');
  expect(confirm).not.toHaveBeenCalled();
  await expect(upload('file.txt')).rejects.toThrow('取消');
  expect(request).not.toHaveBeenCalled();
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('fixture/repo · Release #11'));
  confirm.mockResolvedValue(true);
  await expect(upload('file.txt')).resolves.toMatchObject({ success: true });
  expect(request).toHaveBeenCalledTimes(2);
  await tools.close();
});
