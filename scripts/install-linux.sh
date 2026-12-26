#!/usr/bin/env bash
set -Eeuo pipefail
umask 022
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
unset NODE_OPTIONS NODE_PATH TAR_OPTIONS

fail() { printf 'YiSpace: %s\n' "$*" >&2; exit 1; }
usage() {
  printf '%s\n' 'sudo bash install.sh --file <yispace-版本-linux-x64.tar.gz>' \
    'sudo yispace update --file <yispace-版本-linux-x64.tar.gz>' \
    '使用本地安装包和同名 .sha256 文件，包含 Node.js，无需联网。'
}

base=/opt/yispace
config=/etc/yispace/headless.yaml
home=/var/lib/yispace
unit=/etc/systemd/system/yispace.service
package=
update=false
while (( $# )); do
  case "$1" in
    --file) package=${2:?缺少安装包路径}; shift 2 ;;
    --offline)
      shift
      if (( $# )) && [[ $1 != -* ]]; then package=$1; shift; fi ;;
    --update) update=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done
[[ -n $package ]] || { usage >&2; exit 2; }
bundle=${package##*/}
[[ $bundle =~ ^yispace-[0-9]+\.[0-9]+\.[0-9]+([+-][a-zA-Z0-9.-]+)?-linux-x64\.tar\.gz$ ]] || fail '安装包名称应为 yispace-<版本>-linux-x64.tar.gz'
bundle=${bundle%.tar.gz}

verify() {
  local file=$1 expected actual
  [[ -f $file && -f $file.sha256 ]] || fail "缺少文件 $file 或 $file.sha256"
  expected=$(awk 'NR==1 {print $1}' "$file.sha256")
  [[ $expected =~ ^[[:xdigit:]]{64}$ ]] || fail 'SHA-256 校验文件格式错误'
  actual=$(sha256sum < "$file") || fail '无法计算 SHA-256'
  [[ ${actual%% *} == "${expected,,}" ]] || fail "SHA-256 校验失败: $file"
}

[[ $(uname -sm) == 'Linux x86_64' ]] || fail '仅支持 Linux x64'
(( EUID == 0 )) || fail '请使用 sudo 运行'
[[ -d /run/systemd/system ]] || fail '需要 systemd 作为系统服务管理器'
for tool in systemctl flock tar sha256sum install realpath; do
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
  [[ -n $previous ]] && grep -Fxq "ExecStart=$base/current/yispace-headless --config $config" "$unit" || fail '检测到非标准服务，拒绝覆盖'
fi
if [[ -e /usr/local/bin/yispace || -L /usr/local/bin/yispace ]]; then
  [[ $(readlink /usr/local/bin/yispace) == "$base/current/yispace" ]] || fail '/usr/local/bin/yispace 已存在，拒绝覆盖'
fi

install -d -m 755 "$base" "$base/releases" /usr/local/bin
stage=$(mktemp -d "$base/releases/.install.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
verify "$package"
tar --extract --gzip --file="$package" --directory="$stage" --no-same-owner --no-same-permissions -- "$bundle"
release=$stage/$bundle
[[ -d $release && ! -L $release ]] || fail '包内目录不正确'
for file in yispace yispace-headless install.sh dist/headless/headless.js dist/headless/headless-cli.js \
  codex/x86_64-unknown-linux-musl/bin/codex codex-acp/index.mjs node-version nodejs/bin/node nodejs/LICENSE; do
  [[ -f $release/$file && ! -L $release/$file ]] || fail "安装包缺少 $file"
done
node_version=$(<"$release/node-version")
[[ $node_version =~ ^24\.[0-9]+\.[0-9]+$ ]] || fail '需要 Node.js 24 的发行包'
node=$release/nodejs/bin/node
[[ -x $node ]] || fail '包内 Node.js 不可执行'
for directory in "$home" "$home/data" "$home/work"; do
  install -d -o root -g root -m 700 "$directory"
done
install -d -o root -g root -m 700 /etc/yispace
if [[ ! -e $config ]]; then
  [[ -z $previous ]] || fail '原配置丢失，拒绝重新初始化'
  if [[ ! -e /etc/yispace/host.key ]]; then
    (umask 077; head -c 32 /dev/urandom > /etc/yispace/host.key)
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
  install -o root -g root -m 600 "$stage/headless.yaml" "$config"
fi
chmod 755 "$stage" "$release" "$release/yispace" "$release/yispace-headless" "$release/install.sh"
as_service() (
  cd "$release"
  env HOME="$home" PATH="$release/nodejs/bin:/usr/bin:/bin" "$@"
)
as_service "$node" -e 'if (process.platform !== "linux" || process.arch !== "x64" || process.versions.node !== process.argv[1]) process.exit(1); require("node:sqlite")' "$node_version" || fail '包内 Node.js 24 x64 版本不符或内置 SQLite 不可用'
printf 'Node.js v%s\n' "$node_version"
version=$(as_service "$release/yispace" -v)
[[ $bundle == "yispace-$version-linux-x64" ]] || fail '程序版本与安装包名称不一致'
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
User=root
Group=root
WorkingDirectory=/var/lib/yispace
Environment=HOME=/var/lib/yispace
Environment=PATH=/opt/yispace/current/nodejs/bin:/opt/yispace/current/codex/x86_64-unknown-linux-musl/bin:/usr/local/bin:/usr/bin:/bin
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
User=root
Group=root
RuntimeDirectory=yispace
RuntimeDirectoryMode=0700
Environment=YISPACE_ADMIN_SOCKET=/run/yispace/control.sock
UNIT
systemctl daemon-reload
[[ $(systemctl show yispace -p User --value) == root && $(systemctl show yispace -p Group --value) == root ]] || fail '请检查 systemd 覆盖配置，YiSpace 必须以 root:root 运行'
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
