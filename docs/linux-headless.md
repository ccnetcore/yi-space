# YiSpace Linux版：安装与命令手册

无头主机在 Linux x64、Node.js 24 下运行，复用桌面端的服务和 SQLite 存储，不依赖 Electron 或图形环境。可分别开启客户端 WS 直连和 YiSpace Web 发布。Web 由主机主动连接已有的 Web 服务，不在主机上部署网站。同一数据目录只允许一个实例使用；不要与桌面版共用。

[安装与手动更新](#安装与手动更新) · [服务管理](#服务管理) · [日志与排障](#日志与排障) · [WS 与设备配对](#ws-与设备配对) · [YiSpace Web](#yispace-web)

## 命令速查

以下命令在安装了 YiSpace 的 Linux 主机上执行。使用 `root` 登录时可省略 `sudo`。安装包内的本手册位于 `/opt/yispace/current/README.md`。

```sh
yispace -h                   # 查看全部命令
yispace -v                   # 查看已安装版本，也可用 yispace --version
sudo yispace status --json   # 查看正在运行的版本、进程 ID、Node.js、WS 和 Web 状态
sudo yispace doctor          # 检查运行环境、SQLite、终端、服务状态和配置
sudo yispace config check    # 仅校验 YAML，服务停止时也能用
```

### 服务管理

服务名为 `yispace.service`。每行选一种写法即可，不必两条都执行。**停止或重启会断开连接并中断运行中的任务**，请先确认任务已结束。

| 操作                | YiSpace CLI            | systemd 命令                                      |
| ------------------- | ---------------------- | ------------------------------------------------- |
| 启动服务            | `sudo yispace start`   | `sudo systemctl start yispace`                    |
| 停止服务            | `sudo yispace stop`    | `sudo systemctl stop yispace`                     |
| 重启服务            | `sudo yispace restart` | `sudo systemctl restart yispace`                  |
| 查看状态            | `sudo yispace status`  | `sudo systemctl status yispace --no-pager`        |
| 开启开机自启        | `sudo yispace enable`  | `sudo systemctl enable yispace`                   |
| 关闭开机自启        | `sudo yispace disable` | `sudo systemctl disable yispace`                  |
| 查看最近 100 条日志 | `sudo yispace logs`    | `sudo journalctl -u yispace -n 100 --no-pager`    |
| 持续查看日志        | `sudo yispace logs -f` | `sudo journalctl -u yispace -n 100 -f --no-pager` |

`start` / `stop` 只改变当前运行状态；`enable` / `disable` 只改变开机自启设置。要同时改变两者，用 `sudo systemctl enable --now yispace` 或 `sudo systemctl disable --now yispace`。只想关闭网页访问时，使用 `sudo yispace web disable`，无需停止整个服务。

### 日志与排障

```sh
sudo systemctl is-active yispace          # 当前是否在运行
sudo systemctl is-enabled yispace         # 是否开机自启
sudo systemctl cat yispace                # 查看服务单元和附加配置
sudo journalctl -u yispace -b --no-pager  # 查看本次开机以来的服务日志
```

- **服务启动失败**：先执行 `sudo yispace config check`，再用 `sudo yispace logs` 查看最近错误。`sudo yispace status` 在服务运行时还会显示 WS 和 Web 状态；`status --json` 需要运行中的管理接口。
- **修改了主机配置** `/etc/yispace/headless.yaml`：执行 `sudo yispace config check && sudo yispace restart`。只改 YAML 不需要 `daemon-reload`。
- **手动修改了 systemd 单元或附加配置**：执行 `sudo systemctl daemon-reload && sudo systemctl restart yispace`。`daemon-reload` 只让 systemd 重读服务定义，不会重启 YiSpace。
- **提示管理接口未运行或无权访问**：确认服务已启动且使用了 `sudo`。安装器配置的管理接口是本机私有套接字 `/run/yispace/control.sock`，不开放管理端口。自行启动时需显式设置 `YISPACE_ADMIN_SOCKET`，放在服务用户独占的目录中。

## 安装与手动更新

在使用 systemd 的 Linux x64 机器上，从可信的 Release 下载 `yispace-linux-x64-install.sh`，进入下载目录执行以下命令。在线安装只需这一个脚本和 `curl`。

脚本优先使用当前目录的 `yispace-linux-x64.tar.gz` 和 `yispace-linux-x64.tar.gz.sha256`。缺少任一文件时，从 CNB 下载与脚本同版本的两个文件；下载或校验失败再尝试 GitHub。完整的本地文件校验失败时停止，不覆盖本地文件。`--file` 只使用指定包及其同名校验文件，`--offline` 禁止所有下载。

```sh
sudo bash ./yispace-linux-x64-install.sh
yispace -v
sudo yispace doctor
sudo yispace status --json
```

安装器检测 Node.js 24 x64 和内置 SQLite；未找到时从 Node.js 官网下载与构建机相同版本并校验。禁止下载可加 `--offline`；无合适运行时时还需传 `--node-archive ./node-v24.x.y-linux-x64.tar.xz`，旁边放同名 `.sha256` 文件。安装器使用独立的 `yispace` 服务账号和 `/opt/yispace/current` 版本链接，首次安装创建 `/etc/yispace/headless.yaml`、私有密钥和 `/var/lib/yispace/data`，启动服务并设置开机自启，默认不开启 WS 或 Web。

仅手动更新，不轮询新版本。先等待正在执行的任务结束，备份配置、密钥、工作目录和数据（停服复制或使用 SQLite 一致性备份）。将新包和同名校验文件放在一起，执行：

```sh
sudo yispace update --file ./yispace-linux-x64.tar.gz
sudo yispace status --json
```

旧版尚无 `yispace` 命令时，用新包配套的 `sudo bash ./yispace-linux-x64-install.sh --file ./yispace-linux-x64.tar.gz` 升级。更新会重启服务并短暂断开会话，不覆盖已有 YAML。新服务未能启动时安装器尝试切回旧程序，不能自动回滚数据库。保留旧版本及备份直至确认数据正常。

## WS 与设备配对

首次从其他设备连接前，先按 [WS 直连配置](#ws-直连配置) 设置监听地址和来源 IP。`ws enable` 只修改监听开关，不会把默认的 `127.0.0.1` 改成对外监听。开关发生变化时会重启运行中的服务；若服务已停止，需另行启动。

| 操作                                                       | 命令                                                  |
| ---------------------------------------------------------- | ----------------------------------------------------- |
| 查看监听状态、端口和在线设备数                             | `sudo yispace ws status`                              |
| 开启或关闭 WS 直连                                         | `sudo yispace ws enable` 或 `sudo yispace ws disable` |
| 生成 20 位一次性配对码，5 分钟有效，新码替换旧码           | `sudo yispace pair`                                   |
| 查看配对码是否有效及到期时间，不显示码本身                 | `sudo yispace pair status`                            |
| 立即作废尚未使用的配对码，不影响已配对设备                 | `sudo yispace pair cancel`                            |
| 列出已配对设备及在线状态                                   | `sudo yispace devices`                                |
| 撤销指定设备并断开连接，将 `DEVICE_ID` 替换为列表中的 `id` | `sudo yispace devices revoke DEVICE_ID`               |

生成配对码、查看和撤销设备需要先开启 WS。已配对设备重连无需重新生成配对码。

## YiSpace Web

`sudo yispace web setup` 按提示填写服务根地址、用户名、Web 管理员发放的对接码和登录密码。对接码不是 WS 配对码。密码留空会自动生成并显示一次，请妥善保存。也可用 `web setup --stdin` 从标准输入读取 JSON（`origin`、`username`、`invite` 和可选 `password`），勿将机密放在命令参数中。需要配置 `credentialKeyFile`，发布凭据加密保存在数据目录的 `config/headless-web.json`。

- `sudo yispace web status` 查看发布状态和授权有效期。新版 Web 服务返回 `license.status` 和 `validUntil`（UTC 截止时间或「永久有效」）。`sudo yispace web url` 查看浏览器访问地址。
- 新版中转服务按授权码限制同时在线的主机数（`license.maxDevices`）。每台 Linux 或桌面主机占一个名额，浏览器不占。满额时不会踢掉其他主机，可先在闲置主机执行 `sudo yispace web disable`，或在 **Web 中转服务器** 上用 `sudo yispace-web invite list` 查在线数、`sudo yispace-web invite devices 12 5` 将 ID 12 调为 5 台，再重试连接。`yispace-web` 与本机客户端 `yispace web` 是两个不同命令。
- 授权到期（`expired`）或被禁用（`disabled`）时，Web 发布自动关闭，所有浏览器退出，不影响 WS 直连及运行中的任务。管理员为原码续期或解除禁用后，运行 `sudo yispace web enable`，浏览器再重新登录。更换授权码需运行 `sudo yispace web setup`，填写授权链接中 `code=` 后的字符串。
- `sudo yispace web disable` 断开并保留配置，`sudo yispace web enable` 重新连接；启用状态在重启后保留。关闭 Web 不会关闭 WS，WS 来源白名单也不控制 Web 访问。
- `sudo yispace web password` 重置登录密码，`sudo yispace web forget` 断开并清除本机 Web 配置。
- Web 工作台权限默认关闭。仅向可信用户开放终端和文件访问：`sudo yispace web work enable`，关闭用 `sudo yispace web work disable`。

## 从源码运行

在目标 Linux x64 主机上执行。构建机需要 Python 3、make、g++ 和对应版本的 Node.js 头文件。跳过依赖安装脚本以避免下载 Electron，随后只编译终端所需的原生模块并应用 Codex ACP 补丁。

```sh
npm ci --ignore-scripts
npm rebuild node-pty
npm run postinstall
npm run build:headless
npm run check:headless-config -- --config /etc/yispace/headless.yaml
npm run start:headless -- --config /etc/yispace/headless.yaml
```

也可直接执行 `node dist/headless/headless.js`。无头构建只为该入口替换 Electron 平台模块和桌面更新器；不要用 `tsx src/main/headless.ts` 绕过构建。`SIGINT` / `SIGTERM` 会关闭监听器、停止任务并关闭数据库。

## 配置与配对

单个 YAML 映射，示例：

```yaml
hostName: YiSpace Linux
dataDir: /var/lib/yispace-headless
listen:
  enabled: false
  host: 127.0.0.1
  port: 17788
```

- 配置优先级：`--config PATH`（或 `--config=PATH`）> `YISPACE_CONFIG` > `${XDG_CONFIG_HOME:-$HOME/.config}/yispace/headless.yaml` > 内置默认值。命令行和环境变量指向的文件必须存在；相对配置文件路径从调用者的工作目录解析。不会合并多份配置。
- 数据目录优先级：`dataDir` > `YISPACE_DATA_DIR` > `${XDG_DATA_HOME:-$HOME/.local/share}/yispace-headless`。YAML 内所有路径都必须是绝对路径，不做 shell 展开。
- 未知字段、重复键、多个 YAML 文档、字符串形式的布尔值、无效端口（范围 1024–65535）都会报错。`--check-config` 只校验配置并显示有效路径与监听参数，不创建数据库、不读密钥、不检查 Codex、不启动服务。
- 默认不监听。设 `listen.enabled: true` 后默认只绑定 `127.0.0.1`。如需直接连接，可按下方示例显式指定监听地址和允许的来源 IP。
- 需要配对时，显式加 `--pair` 启动一次。运行中的 Linux 主机也可以向主进程发送 `SIGUSR2`（例如 `systemctl kill --kill-whom=main -s SIGUSR2 yispace`），无需重启，不中断会话。在受信任终端读取数据目录下的 `config/headless-pairing.json`（权限 0600）。配对码为 20 位大写字母和数字（每 4 位以 `-` 分隔，如 `XXXX-XXXX-XXXX-XXXX-XXXX`，校验时忽略 `-`），五分钟内一次有效；重新生成会替换旧码，成功后、过期或正常关机时清理。后续使用设备令牌重连。`config/headless-devices.json` 保存主机 ID 和设备令牌哈希，不保存原令牌；停机删除该文件将重置主机 ID 并撤销全部设备。仅授权可信设备：RPC 能以服务用户身份执行命令并访问该用户的凭据。
- 可选 `credentialKeyFile` 指向独立的 32 字节原始随机密钥文件，例如以运行用户执行 `umask 077; openssl rand -out /private/host.key 32`。不得给组或其他用户权限，不要覆盖已有密钥。分别保管密钥和备份；凭据使用 AES-256-GCM，不能解密桌面版 safeStorage 文件。不配置时禁用持久化 API Key 等机密，不会回退到明文。
- 可选 `codexExecutable` 覆盖 Codex 可执行文件路径。默认使用发行包 `codex/x86_64-unknown-linux-musl/bin/codex`，或源码安装下 `node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex`。发行包应使用自带的 Codex 与已打补丁的 ACP 适配器。

## WS 直连配置

将 `listen` 替换为以下配置，把 `192.0.2.1` 改成客户端的实际出口 IPv4 地址。`allowedIps` 精确匹配 TCP 连接来源，不信任转发头；不填写则不限制来源。地址变化时修改配置并重启服务。

```yaml
listen:
  enabled: true
  host: 0.0.0.0
  port: 17788
  allowedIps: [127.0.0.1, 192.0.2.1]
```

客户端在「设置 → YiSpace 主机 → 连接其他YiSpace主机 → 配对其他YiSpace主机」中输入 `ws://你的主机:17788/yispace/ws` 和配对码，无需 SSH 隧道。已经配对过的设备可编辑原主机地址后重连。WS 不加密，配对码和 IP 限制都不能防止链路窃听。仅在可信网络测试；正式公网使用请通过 TLS 反向代理提供 WSS。

## 工作台

在 Linux 主机上新建项目时选择运行用户可写的绝对路径。终端通过 `node-pty` 运行 Bash（或 sh）及 CLI，桌面端使用同一主机上的 ACP 适配器。发行包自带 Codex 和 Codex ACP；Claude Code、Antigravity 等需另外安装相应 CLI 与适配器，并对服务的 `PATH` 可见。

Chat 使用 YiSpace 供应商配置；工作台使用 CLI 自己的登录态和配置。Codex 默认读取服务用户的 `$HOME/.codex`，也可在服务环境中指定绝对路径 `CODEX_HOME`。该目录需要可读写，不能被 `InaccessiblePaths` 屏蔽；不要用 root 或把个人主目录暴露给服务。切换终端和 ACP 共用已保存的 Codex 会话。

## 打包与验证

只在 Linux x64 上执行 `npm run package:linux`。打包暂存目录执行 `npm ci --omit=dev --ignore-scripts` 并单独编译 `node-pty`，需要 npm 缓存或联网。通过 PTY、Codex 和启动器校验后，输出 `.local/package/` 下的安装脚本、Linux x64 发行包和 SHA-256 校验文件。包内不含 Node.js。

依赖安装完成后 `npm run test:headless` 可离线运行，在无 `DISPLAY` 和 `WAYLAND_DISPLAY` 的子进程中测试配置、启动、监听开关、一次配对、重启令牌认证、桌面能力拒绝及 `snapshot`。契约在临时端口短暂开启共享监听器，不使用真实模型或账户。

## 限制

无头监听器不会协商 `control.sessions.v1`，因为当前无头运行时没有本机审批入口；已配对客户端仍可使用既有 YSRP RPC 操作主机。

文件选择、剪贴板、系统打开/回收站、桌面确认、桌面更新及原生图片解码会返回错误。依赖 Electron 文档进程的附件解析显示不可用。此入口不启动桌面主机管理或主动控制其他主机。
