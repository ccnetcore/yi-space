export type AcpLog = (event: string, fields: Record<string, unknown>, level?: 'info' | 'error') => void;

// Adapter output and remote error bodies may contain chat text or credentials.
// Keep only recognizable failure signatures in the shareable diagnostic log.
export function acpErrorFields(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  const errors = [error, cause].filter((value): value is Error => value instanceof Error);
  const messages = errors.map(value =>
    value instanceof Error ? value.message : typeof value === 'string' ? value : '').join(' ');
  const signatures = messages.match(/\bagy\s*连接已结束|连接已关闭|远程连接中断|远程 ACP 未返回事件流|远程 ACP 事件过大|\b(?:connection (?:closed|ended|reset|refused)|socket hang up|broken pipe|unexpected EOF|out of memory|panic|fatal error|deadline exceeded|timed?\s*out|unauthorized|rate limit(?:ed)?|ECONN\w+|EPIPE|ENOENT|ETIMEDOUT|UND_ERR_[A-Z_]+|HTTP\s*\d{3})\b/gi);
  return {
    signature: [...new Set(signatures)].slice(-8).join(', ') || 'unclassified',
    errorType: error instanceof Error ? error.name : undefined,
    stack: errors.flatMap(value => value.stack?.split('\n').slice(1) ?? []).slice(0, 40).join('\n'),
  };
}
