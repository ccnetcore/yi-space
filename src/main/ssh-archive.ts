import { posix } from 'node:path';
import type { SshFileResult } from '../shared/ssh-files';
import { runFile } from './local-tools';
import { sshQuote } from './ssh';
import type { SshConnection } from './ssh-sftp';

const managers = ['apt', 'apt-get', 'dnf', 'yum', 'apk', 'pacman', 'zypper'];

function installHint(output: string, tools: string[]): SshFileResult {
  const [marker, manager, uid, ...names] = output.trim().split(/\s+/);
  const missing = tools.filter((tool) => names.includes(tool));
  if (marker !== 'YISPACE_MISSING' || !missing.length) throw new Error('服务器未返回有效的命令检测结果');
  const notice = '服务器缺少 ' + missing.join('、') + '。';
  if (!managers.includes(manager)) {
    return { install: '', notice: notice + '请在服务器终端用系统包管理器安装后重试。' };
  }
  const verb = manager === 'apk' ? 'add' : manager === 'pacman' ? '-S' : 'install';
  return {
    install: (uid === '0' ? '' : 'sudo ') + [manager, verb, ...missing].join(' '),
    notice: notice + '请在服务器终端执行以下命令，安装完成后重试。',
  };
}

const prepare = `set -eu
sourcePath=$1
destination=$2
parent=$3
shift 3
missing=''
for tool do
  command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
done
if [ -n "$missing" ]; then
  manager=unknown
  for candidate in ${managers.join(' ')}; do
    if command -v "$candidate" >/dev/null 2>&1; then manager=$candidate; break; fi
  done
  printf 'YISPACE_MISSING %s %s%s\\n' "$manager" "$(id -u)" "$missing"
  exit 42
fi
fail() { printf '%s\\n' "$1" >&2; exit 1; }
if [ -e "$destination" ] || [ -L "$destination" ]; then fail '目标已存在，请换一个名称'; fi
if [ -L "$sourcePath" ]; then fail '请直接选择文件或文件夹，而不是符号链接'; fi
stage=$(mktemp -d "$parent/.yispace-XXXXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
`;

function compress(zip: boolean, gzip: boolean) {
  return `cd "$parent"
sourceName="./\${sourcePath##*/}"
output="$stage/archive.${zip ? 'zip' : 'tar'}"
${zip ? 'zip -qry "$output" "$sourceName"' : `tar -${gzip ? 'cz' : 'c'}f "$output" -- "$sourceName"`}
ln -- "$output" "$destination"`;
}

function extract(zip: boolean, gzip: boolean) {
  const tar = gzip ? 'tar -z' : 'tar -';
  return `[ -f "$sourcePath" ] || fail '请选择普通压缩文件'
${zip ? 'unzip -Z1' : tar + 'tf'} "$sourcePath" > "$stage/names"
while IFS= read -r entry; do
  case "$entry" in /*|..|../*|*/..|*/../*) fail '压缩包包含不安全路径';; esac
done < "$stage/names"
${zip ? 'unzip -Z -l' : tar + 'tvf'} "$sourcePath" > "$stage/details"
while IFS= read -r entry; do
  case "$entry" in [lhbcps]*) fail '不解压链接和特殊文件';; esac
done < "$stage/details"
mkdir "$stage/out"
${zip ? 'unzip -nq "$sourcePath" -d "$stage/out"' : `${tar}xf "$sourcePath" --no-same-owner --no-same-permissions -C "$stage/out"`}
mv -nT -- "$stage/out" "$destination"
[ ! -d "$stage/out" ] || fail '目标已存在，请换一个名称'`;
}

export async function sshArchive(
  connection: SshConnection,
  action: 'compress' | 'extract',
  path: string,
  destination: string,
): Promise<SshFileResult> {
  const unpack = action === 'extract';
  const name = (unpack ? path : destination).toLowerCase();
  const zip = name.endsWith('.zip');
  const gzip = name.endsWith('.tar.gz') || name.endsWith('.tgz');
  if (!zip && !gzip && !name.endsWith('.tar')) throw new Error('支持 .zip、.tar、.tar.gz 和 .tgz');
  const parent = posix.dirname(destination);
  if (!unpack && parent !== posix.dirname(path)) throw new Error('压缩包请保存到当前目录');
  const tools = zip ? [unpack ? 'unzip' : 'zip'] : gzip ? ['tar', 'gzip'] : ['tar'];
  const script = prepare + (unpack ? extract(zip, gzip) : compress(zip, gzip));
  const command = ['sh', '-c', script, 'yispace', path, destination, parent, ...tools]
    .map(sshQuote)
    .join(' ');
  const result = await runFile(connection.file, ['-n', ...connection.args, command], {
    timeout: 3600000,
    allowFailure: true,
  });
  if (result.code === 42) return installHint(result.stdout, tools);
  if (result.code !== 0) throw new Error(result.stderr.trim().slice(-800) || '服务器压缩包处理失败');
  return {};
}
