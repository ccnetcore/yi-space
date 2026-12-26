#!/usr/bin/env bash
set -Eeuo pipefail
umask 022
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
unset NODE_OPTIONS NODE_PATH TAR_OPTIONS

fail() { printf 'YiSpace: %s\n' "$*" >&2; exit 1; }
usage() {
  printf '%s\n' 'sudo bash yispace-linux-x64-install.sh [--file <Linux x64 包.tar.gz>] [--offline] [--node-archive <Node.js 24.tar.xz>]' \
    'sudo yispace update --file <Linux x64 包.tar.gz>' \
    '默认依次查找当前目录、CNB、GitHub。--file 指定本地包，--offline 禁止下载。'
}

base=/opt/yispace
config=/etc/yispace/headless.yaml
home=/var/lib/yispace
unit=/etc/systemd/system/yispace.service
bundle=yispace-headless-linux-x64
release_tag=
release_sha256=
package=
node_archive=
offline=false
update=false
while (( $# )); do
  case "$1" in
    --file) package=${2:?缺少安装包路径}; shift 2 ;;
    --offline)
      offline=true; shift
      if (( $# )) && [[ $1 != -* ]]; then package=$1; shift; fi ;;
    --node-archive) node_archive=${2:?缺少 Node.js 包路径}; shift 2 ;;
    --update) update=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

verify() {
  local file=$1 pinned=${2:-} expected actual
  [[ -f $file && -f $file.sha256 ]] || fail "缺少文件 $file 或 $file.sha256"
  expected=$(awk 'NR==1 {print $1}' "$file.sha256")
  [[ $expected =~ ^[[:xdigit:]]{64}$ ]] || fail 'SHA-256 校验文件格式错误'
  [[ -z $pinned || ${expected,,} == "$pinned" ]] || fail '安装包与安装脚本版本不匹配'
  actual=$(sha256sum < "$file") || fail '无法计算 SHA-256'
  [[ ${actual%% *} == "${expected,,}" ]] || fail "SHA-256 校验失败: $file"
}

select_package() {
  local filename=yispace-linux-x64.tar.gz origin
  if [[ -n $package ]]; then
    verify "$package"
    return
  fi
  if [[ -f $filename && -f $filename.sha256 ]]; then
    package=$PWD/$filename
    verify "$package" "$release_sha256"
    return
  fi
  $offline && fail "离线安装需要 $filename 和 $filename.sha256"
  [[ -n $release_tag && -n $release_sha256 ]] || fail '请使用 Release 发布的安装脚本或通过 --file 指定本地包'
  command -v curl >/dev/null || fail '在线安装需要 curl'
  package=$stage/$filename
  local -a fetch=(curl -q --proto '=https' --proto-redir '=https' -fsSL --connect-timeout 10 --max-time 900 --retry 1)
  for origin in "https://cnb.cool/yxai_chat/yi-space/-/releases/download/$release_tag" \
                "https://github.com/ccnetcore/yi-space/releases/download/$release_tag"; do
    printf 'YiSpace: 正在从 %s 下载\n' "$origin"
    if "${fetch[@]}" "$origin/$filename.sha256" -o "$package.sha256" &&
       "${fetch[@]}" "$origin/$filename" -o "$package" &&
       (verify "$package" "$release_sha256"); then
      return
    fi
    rm -f -- "$package" "$package.sha256"
  done
  fail 'CNB 和 GitHub 均未取得校验通过的安装包，请检查网络或使用 --file'
}

[[ $(uname -sm) == 'Linux x86_64' ]] || fail '仅支持 Linux x64'
(( EUID == 0 )) || fail '请使用 sudo 运行'
[[ -d /run/systemd/system ]] || fail '需要 systemd 作为系统服务管理器'
for tool in systemctl runuser getent flock tar sha256sum install realpath; do
  command -v "$tool" >/dev/null || fail "缺少命令: $tool"
done
exec 9>/run/yispace-install.lock
flock -n 9 || fail '另一个安装或更新进程正在运行'
previous=
if [[ -L $base/current ]]; then
  previous=$(realpath -e "$base/current")
  [[ $previous == "$base"/releases/* && -f $previous/yispace-headless ]] || fail '现有 current 不是 YiSpace 发行目录'
elif [[ -e $base/current ]] || $update; then
  fail '未找到可切换的 current 软链接，请检查安装目录'
fi
if [[ -e $unit ]]; then
  [[ -n $previous ]] && grep -Eq '^User=yispace$' "$unit" && grep -Fq "$base/current" "$unit" || fail '检测到非标准服务，拒绝覆盖'
fi
if [[ -e /usr/local/bin/yispace || -L /usr/local/bin/yispace ]]; then
  [[ $(readlink /usr/local/bin/yispace) == "$base/current/yispace" ]] || fail '/usr/local/bin/yispace 已存在，拒绝覆盖'
fi

install -d -m 755 "$base" "$base/releases" /usr/local/bin
stage=$(mktemp -d "$base/releases/.install.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
select_package
tar --extract --gzip --file="$package" --directory="$stage" --no-same-owner --no-same-permissions -- "$bundle"
release=$stage/$bundle
[[ -d $release && ! -L $release ]] || fail '包内目录不正确'
for file in yispace yispace-headless install.sh dist/headless/headless.js dist/headless/headless-cli.js codex-acp/index.mjs node-version; do
  [[ -f $release/$file && ! -L $release/$file ]] || fail "安装包缺少 $file"
done
node_version=$(<"$release/node-version")
[[ $node_version =~ ^24\.[0-9]+\.[0-9]+$ ]] || fail '需要 Node.js 24 的发行包'
node_ok() {
  [[ -x $1 ]] && "$1" -e 'if(process.platform!=="linux"||process.arch!=="x64"||!process.versions.node.startsWith("24."))process.exit(1);require("node:sqlite")' >/dev/null 2>&1
}
mkdir "$release/runtime"
node=$release/runtime/bin/node
if [[ -z $node_archive ]]; then
  for candidate in "$base/node/bin/node" /usr/local/bin/node /usr/bin/node; do
    if node_ok "$candidate"; then
      mkdir "$release/runtime/bin"
      ln -s "$(realpath "$candidate")" "$node"
      break
    fi
  done
  if [[ ! -x $node && -n $previous ]] && node_ok "$previous/runtime/bin/node"; then
    cp -a "$previous/runtime/." "$release/runtime/"
  fi
fi
if [[ ! -x $node ]]; then
  if [[ -z $node_archive ]]; then
    $offline && fail '未检测到 Node.js 24，请使用 --node-archive 指定离线 Node.js 24 Linux x64 包'
    command -v curl >/dev/null || fail '缺少 curl，无法获取 Node.js 24'
    filename=node-v$node_version-linux-x64.tar.xz
    origin=https://nodejs.org/dist/v$node_version
    node_archive=$stage/$filename
    curl -q --proto '=https' -fsS --retry 2 "$origin/SHASUMS256.txt" -o "$stage/node-checksums"
    awk -v file="$filename" '$2 == file {print $1}' "$stage/node-checksums" > "$node_archive.sha256"
    curl -q --proto '=https' -fsS --retry 2 "$origin/$filename" -o "$node_archive"
  fi
  verify "$node_archive"
  tar --extract --file="$node_archive" --directory="$release/runtime" --strip-components=1 --no-same-owner --no-same-permissions
fi
node_ok "$node" || fail 'Node.js 24 x64 或内置 SQLite 不可用'
printf 'Node.js %s\n' "$("$node" -v)"
if ! getent group yispace >/dev/null; then groupadd --system yispace; fi
if ! id yispace >/dev/null 2>&1; then
  useradd --system --gid yispace --home-dir "$home" --shell /usr/sbin/nologin yispace
fi
[[ $(id -u yispace) != 0 && $(id -gn yispace) == yispace ]] || fail '请检查 yispace 服务账户'
for directory in "$home" "$home/data" "$home/work"; do
  if [[ ! -d $directory ]]; then install -d -o yispace -g yispace -m 700 "$directory"; fi
done
if [[ ! -d /etc/yispace ]]; then install -d -o root -g yispace -m 750 /etc/yispace; fi
if [[ ! -e $config ]]; then
  [[ -z $previous ]] || fail '原配置丢失，拒绝重新初始化'
  if [[ ! -e /etc/yispace/host.key ]]; then
    (umask 077; head -c 32 /dev/urandom > /etc/yispace/host.key)
    chown yispace:yispace /etc/yispace/host.key
  fi
  cat > "$stage/headless.yaml" <<'YAML'
hostName: YiSpace Linux
dataDir: /var/lib/yispace/data
credentialKeyFile: /etc/yispace/host.key
listen:
  enabled: false
  host: 127.0.0.1
  port: 17788
YAML
  install -o root -g yispace -m 640 "$stage/headless.yaml" "$config"
fi
chmod 755 "$stage" "$release" "$release/yispace" "$release/yispace-headless" "$release/install.sh"
as_service() (
  cd "$release"
  runuser -u yispace -- env HOME="$home" PATH="$release/runtime/bin:/usr/bin:/bin" "$@"
)
version=$(as_service "$release/yispace" -v)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+([+-][a-zA-Z0-9.-]+)?$ ]] || fail '发行包版本无效'
as_service "$release/yispace-headless" --check-config --config "$config" >/dev/null
as_service "$release/codex/x86_64-unknown-linux-musl/bin/codex" --version >/dev/null
as_service "$node" -e 'const pty=require(process.argv[1]+"/node_modules/node-pty");pty.spawn("/bin/true",[],{cwd:"/tmp"}).onExit(({exitCode})=>process.exit(exitCode))' "$release"
destination=$base/releases/$version-${stage##*.}
mv -T "$release" "$destination"

if [[ ! -e $unit ]]; then
  cat > "$unit" <<'UNIT'
[Unit]
Description=YiSpace Headless
After=network.target

[Service]
Type=simple
User=yispace
Group=yispace
WorkingDirectory=/var/lib/yispace
Environment=HOME=/var/lib/yispace
Environment=PATH=/opt/yispace/current/runtime/bin:/opt/yispace/current/codex/x86_64-unknown-linux-musl/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/opt/yispace/current/yispace-headless --config /etc/yispace/headless.yaml
Restart=on-failure
RestartSec=5
TimeoutStopSec=60
UMask=0077
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNIT
fi
install -d -m 755 "$unit.d"
cat > "$unit.d/50-yispace-admin.conf" <<'UNIT'
[Service]
RuntimeDirectory=yispace
RuntimeDirectoryMode=0700
Environment=YISPACE_ADMIN_SOCKET=/run/yispace/control.sock
UNIT
systemctl daemon-reload
switch_to() {
  ln -s "$1" "$stage/current"
  mv -Tf "$stage/current" "$base/current"
}
healthy() {
  local attempt
  for attempt in {1..30}; do
    if systemctl is-active --quiet yispace && "$base/current/yispace" status --json >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}
if [[ -n $previous ]]; then systemctl stop yispace; fi
switch_to "$destination"
if ! systemctl start yispace || ! healthy; then
  systemctl stop yispace || true
  if [[ -n $previous ]]; then
    switch_to "$previous"
    systemctl start yispace || fail '已恢复旧版本链接，但启动失败，请检查 journalctl -u yispace'
    fail '新版本启动失败，已切回旧版本；请检查日志和数据兼容性'
  fi
  fail '启动失败，请检查 journalctl -u yispace'
fi
if [[ ! -L /usr/local/bin/yispace ]]; then ln -s "$base/current/yispace" /usr/local/bin/yispace; fi
if [[ -z $previous ]]; then systemctl enable yispace; fi
printf 'YiSpace %s 已启动。运行 sudo yispace status 查看状态，sudo yispace web setup 配置 Web。\n' "$version"
