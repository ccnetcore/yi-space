import { pairingKey, publicKeyOptions, type SshProfile } from '../shared/ssh';

const install = [
  'set -e',
  'umask 077',
  'mkdir -p ~/.ssh',
  'cd ~/.ssh',
  'chmod 700 .',
  'touch authorized_keys',
  'chmod 600 authorized_keys',
  String.raw`tr -d '\r' | (read -r type key comment && { grep -qF -- $key authorized_keys || printf '\n%s %s YiSpace\n' $type $key >> authorized_keys; })`,
].join('; ');

const passwordOnly = '服务器当前仅提供密码认证。请让管理员检查 PubkeyAuthentication yes 和 AuthenticationMethods，重载 SSH 服务后重试。';
const verifyFailed = '公钥登录验证失败。请检查上方 SSH 错误、authorized_keys 和文件权限。如密钥设有口令，请先将其加入 ssh-agent。';

export function pairingScript(profile: Pick<SshProfile, 'host' | 'username' | 'port'>, windows: boolean) {
  const host = profile.host.trim();
  const username = profile.username.trim();
  const port = profile.port;
  const validHost = host.includes(':')
    ? /^[0-9a-f:.]+$/i.test(host) && URL.canParse('http://[' + host + ']/')
    : host.split('.').every((label) => /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i.test(label));
  if (
    !validHost ||
    host.length > 253 ||
    !/^[a-z0-9_][a-z0-9_.-]{0,63}$/i.test(username) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    return '';

  const target = '-i "$SSH_KEY" -p "$SSH_PORT" -l "$SSH_USER" "$SSH_HOST"';
  const enroll = 'ssh -F none -o StrictHostKeyChecking=ask ' + target;
  const verify = [
    'ssh -n -T',
    ...publicKeyOptions,
    '-o BatchMode=yes -o StrictHostKeyChecking=yes',
    target,
    'exit',
  ].join(' ');
  if (windows) {
    return [
      '& {',
      "  $ErrorActionPreference = 'Stop'",
      `  $SSH_USER = '${username}'`,
      `  $SSH_HOST = '${host}'`,
      `  $SSH_PORT = ${port}`,
      `  $SSH_KEY = Join-Path $HOME '.ssh/${pairingKey}'`,
      '  New-Item -ItemType Directory -Force -Path (Split-Path $SSH_KEY) | Out-Null',
      '  if (!(Test-Path -LiteralPath $SSH_KEY)) {',
      '    if (Test-Path -LiteralPath "$SSH_KEY.pub") { throw "已有同名公钥，请先检查密钥文件。" }',
      '    ssh-keygen -t ed25519 -C YiSpace -f $SSH_KEY',
      '    if ($LASTEXITCODE -ne 0) { throw "生成密钥失败。" }',
      '  }',
      '  $publicKey = Get-Content -LiteralPath "$SSH_KEY.pub" -TotalCount 1',
      String.raw`  if ($publicKey -notmatch '^ssh-ed25519 [A-Za-z0-9+/]+=*( |$)') { throw '公钥格式无效。' }`,
      `  $publicKey | ${enroll} '${install.replaceAll("'", "''")}'`,
      '  if ($LASTEXITCODE -ne 0) { throw "公钥安装失败，请检查登录权限。" }',
      '  try {',
      "    $ErrorActionPreference = 'Continue'",
      `    $result = ${verify} 2>&1`,
      '    $status = $LASTEXITCODE',
      "  } finally { $ErrorActionPreference = 'Stop' }",
      '  $result | ForEach-Object { Write-Host $_ }',
      '  if ($status -ne 0) {',
      `    if (($result | Out-String).Contains('Permission denied (password)')) { throw '${passwordOnly}' }`,
      `    throw '${verifyFailed}'`,
      '  }',
      '  Write-Host "配对成功，请返回 YiSpace 保存服务器。"',
      '}',
    ].join('\n');
  }
  return [
    '(',
    'set -e',
    `SSH_USER='${username}'`,
    `SSH_HOST='${host}'`,
    `SSH_PORT=${port}`,
    `SSH_KEY="$HOME/.ssh/${pairingKey}"`,
    'mkdir -p "$HOME/.ssh"',
    'if [ ! -e "$SSH_KEY" ]; then',
    '  [ ! -e "$SSH_KEY.pub" ] || { echo "已有同名公钥，请先检查密钥文件。"; exit 1; }',
    '  ssh-keygen -t ed25519 -C YiSpace -f "$SSH_KEY"',
    'fi',
    `grep -qE '^ssh-ed25519 [A-Za-z0-9+/]+=*( |$)' "$SSH_KEY.pub"`,
    `head -n 1 "$SSH_KEY.pub" | ${enroll} '${install.replaceAll("'", `'"'"'`)}'`,
    `if ! result=$(${verify} 2>&1); then`,
    `  printf '%s\\n' "$result" >&2`,
    '  case "$result" in',
    `    *'Permission denied (password)'*) echo '${passwordOnly}' >&2 ;;`,
    `    *) echo '${verifyFailed}' >&2 ;;`,
    '  esac',
    '  exit 1',
    'fi',
    'echo "配对成功，请返回 YiSpace 保存服务器。"',
    ')',
  ].join('\n');
}
