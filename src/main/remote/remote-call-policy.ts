const blockedMethods = new Set([
  'connection.qq.pair',
  'connection.qq.unbind',
  'capability.read',
  'data.clear',
  'provider.logout',
  'update.install',
  'update.now',
  'data.open',
  'logs.location',
  'logs.open',
  'auth.start',
  'auth.open',
  'auth.cancel',
  'onboard.skip',
  'app.quit',
  'window.minimize',
  'window.maximize',
  'window.close',
  'directory.pick',
  'avatar.pick',
  'attachment.pick',
  'attachment.clipboard',
  'clipboard.terminal',
  'clipboard.readText',
  'clipboard.write',
  'link.open',
  'update.page',
  'conversation.exportMarkdown',
  'codexImport.location',
  'plugin.import',
  'terminal.acp.exportMarkdown',
  'terminal.worktree.preview',
  'terminal.worktree.delete',
  'git.worktree.repository',
  'attachment.open',
  'attachment.reveal',
  'fileLink.open',
  'fileLink.reveal',
  'terminal.reveal',
  'session.subscribe',
]);

export function remoteCallDenial(method: string, params: unknown) {
  if (blockedMethods.has(method) || method.startsWith('host.') || method.startsWith('window.') || method.startsWith('ssh.')) {
    return { code: 'PERMISSION_DENIED', message: '此操作仅允许在主机本机执行' };
  }
  if (
    method === 'conversation.workspace' &&
    (!params || typeof params !== 'object' || !('path' in params) ||
      typeof (params as { path?: unknown }).path !== 'string' ||
      !(params as { path: string }).path)
  ) {
    return { code: 'PERMISSION_DENIED', message: '远程调用必须提供已选择的工作目录路径' };
  }
  return undefined;
}
