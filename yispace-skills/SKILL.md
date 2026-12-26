---
name: yispace-skills
description: 通过 SSH 部署 YiSpace Linux，配置意心 AI 和 Codex，连接 YiSpace Web 并返回访问地址。
---

# YiSpace Skills

完整部署按顺序执行，不跳过 Web 连接。由 AI 逐步执行、检查结果并决定下一步，不把整套流程拼成无人值守脚本。仅询问方案或检查现状时只读，不执行部署。

## yispace-linux

完整部署：安装 [YiSpace Linux](./linux.md) → 分别配置意心 AI 聊天和 Codex → 连接 Web → 配置主机直连 → 交付两种入口。

### 1. 部署前必填

请用户通过安全渠道提供以下两项，**缺任一项就暂停，不安装、不修改服务器**。

- **意心 AI API Key**：用于配置 Codex，不是 Skills Key。
- **YiSpace Web 授权码**：用于最后的 Web 连接，不是 SSH 密码或 WS 配对码。

- 确认目标主机、端口（默认 22）、SSH 用户、认证方式和 sudo 权限。优先使用用户选中的 SSH 连接，遵守其认证限制。不要沿用其他会话的服务器或凭据。
- 确认新装、升级还是只修复指定项；默认选择正式版，不使用草稿或预发布版。已有正常部署不主动重装。重装系统前提醒备份工作区、数据、配置与凭据加密密钥，确认旧主机是否占用 Web 授权名额。不要自行格式化、解绑或删除数据。
- 确认 Web 用户名、主机名称和是否允许浏览器访问终端及文件。
- 使用安全输入或用户在可信终端直接输入。禁止将密码、私钥、API Key、授权码写入对话回报、命令参数、日志、仓库或临时脚本。没有安全输入渠道时，暂停对应步骤并指导用户在终端完成。不要打印完整环境、配置、认证文件或未脱敏的状态 JSON。

### 2. 只读预检与 SSH 配对

1. 首次连接先通过服务器控制台等可信渠道核对主机指纹。重装后指纹变化须重新核实，不关闭主机校验。确认目标身份、`uname -sm`、`/etc/os-release`、PID 1、磁盘、系统时间、DNS 和 HTTPS 出站。要求 Linux x86_64 和运行中的 systemd；不满足则停止并说明原因。
2. 检查 `command -v yispace`、`systemctl is-active yispace`、`systemctl is-enabled yispace`。已有服务检查版本、工作目录、运行用户、配置与数据路径、覆盖配置和 Web 在线状态。列出需要改动的项目；用户授权范围不明确时先确认。
3. 已能公钥登录则跳过配对。否则优先使用 YiSpace 的 SSH 配对功能，在本地生成或复用专用密钥 `~/.ssh/id_yispace_ed25519`，仅将 `.pub` 公钥去重追加至目标用户的 `authorized_keys`。检查属主及权限（目录 0700、文件 0600），不要覆盖现有密钥。
4. 若出现 `Permission denied (password)`，检查目标账号实际生效的 `sshd -T -C` 配置，关注 `PubkeyAuthentication`、`AuthenticationMethods`、`Match` 和包含文件。经授权后备份配置、核对将生效的授权密钥，开启公钥认证；不降低多因素要求、不改变密码或 root 登录策略。保留原会话，先 `sshd -t`，再重载实际的 `ssh` 或 `sshd` 服务。用独立连接和 `BatchMode=yes` 验证密钥登录，成功后才关闭原会话。失败则恢复本次改动并重新验证。

### 3. 用安装包部署 Linux 主机

Linux x64 + systemd。将可信来源的同版本 .tar.gz 和 .tar.gz.sha256 放在同一目录，进入该目录执行。已提供文件就不再下载；否则从 [CNB](https://cnb.cool/yxai_chat/yi-space/-/releases) 或 [GitHub](https://github.com/ccnetcore/yi-space/releases) 获取。内置 Node.js、Codex 和 Codex ACP。

```bash
set -e
version=0.8.1
bundle="yispace-${version}-linux-x64"
sha256sum -c "$bundle.tar.gz.sha256"
tar -xzf "$bundle.tar.gz" "$bundle/install.sh"
sudo bash "$bundle/install.sh" --file "$PWD/$bundle.tar.gz"
sudo yispace status --json
```

仅部署到专用服务器。安装和升级均以 `root:root` 运行服务，不创建账号。使用 root 登录时省略 `sudo`。升级前备份数据，校验后改用 `sudo yispace update --file "$PWD/$bundle.tar.gz"`。

### 4. 工作目录、Codex 与意心 AI

1. 执行 `systemctl show yispace -p User -p Group`，必须显示 `User=root` 和 `Group=root`，否则暂停部署并检查服务覆盖配置。
2. 使用 root 和服务的实际运行环境检查发行包内的 `codex/x86_64-unknown-linux-musl/bin/codex --version`、`codex-acp/index.mjs`、Git 及 PTY。上述相对路径以 `/opt/yispace/current/` 为根。优先使用内置 CLI 和已打补丁的 ACP，不重复全局安装；缺件先核对发行包和服务路径。
3. 从服务的 `CODEX_HOME` 确定配置目录，未设置时默认 `/var/lib/yispace/.codex`，不是 `/root/.codex`。先备份再合并 `config.toml`，保留其他供应商和项目配置。选择用户有权使用的模型，不照搬旧服务器模型名。以下是合并目标，不要重复追加 TOML 表：

   ```toml
   model_provider = "yxai"

   [model_providers.yxai]
   name = "意心 AI"
   base_url = "https://yxai.chat/v1"
   wire_api = "responses"
   requires_openai_auth = true
   ```

4. 先核对内置 CLI 的 `login --help` 和当前认证存储方式。使用用户提供的意心 AI API Key，以 root 在服务的 `HOME=/var/lib/yispace` 环境中通过安全标准输入执行 `codex login --with-api-key`，避免覆盖其他有效登录态。配置目录 0700，配置和凭据文件 0600，属主为 root。禁止将真实 Key 写入 TOML 示例、Shell 历史或日志。
5. **单独配置 YiSpace 聊天。** 执行 `sudo yispace login status`。未配置时用 `sudo yispace login --reuse` 复用已保存的意心 AI 聊天密钥；无可用密钥时用 `sudo yispace login` 隐藏输入，或安全地通过 `sudo yispace login --stdin` 传入单行 API Key。确认 `configured: true` 再接入 Web。不要修改 SQLite；实际模型调用需另获许可。

### 5. 必须连接 YiSpace Web

- 先检查 `sudo yispace web status`。已连接正确目标则复用。默认服务地址为 `https://yispace.chat`。
- 新绑定在可信终端运行 `sudo yispace web setup`，填写用户提供的 YiSpace Web 授权码（`invite`）；具备安全输入渠道时，AI 可用 `sudo yispace web setup --stdin`，通过标准输入传 JSON 字段 `origin`、`username`、`invite`、可选 `password`。若自动生成密码，只在用户控制的安全终端显示一次并提示保存，不把原始输出转入日志。
- 已配置但关闭时，按授权执行 `sudo yispace web enable`。检查 `web.status` 为 `online`，不能只看 `enabled`。若授权无效、过期或额度已满，请用户或管理员处理；不要循环重绑或撤销其他设备。
- 只有用户明确允许浏览器访问终端与文件时才执行 `sudo yispace web work enable`，并核对 `workAccess`。Web 主动出站连接，无需开放公网 17788、开启 WS 直连或修改防火墙。

### 6. Linux 主机直连

按 [直连配置](./linux.md#ws-直连配置) 确认客户端出口 IP、监听地址和端口。公网优先 WSS；使用明文 WS 须经用户确认并限制来源 IP。不要默认向所有来源开放 root 主机。执行 `sudo yispace ws status` 并从客户端确认可达。

### 7. 验收与交付

完整部署默认包含以下三项。缺项时明确说明原因，不把安装成功当作部署完成。

1. **Web**：交付实际 HTTPS 地址、用户名和登录密码。密码通过用户控制的安全渠道单独交付并确认收到，不在聊天或日志中明文回显。已有密码不可取回时先征得同意再重置。
2. **Linux 主机**：交付可访问的 `ws://主机:端口/yispace/ws` 或实际 WSS 地址。首次配对在交付时执行 `sudo yispace pair`，安全发送 `yispace://pair?url=<编码后的直连地址>&code=<编码后的配对码>`，注明一次有效、5 分钟过期。已配对不重新发码。
3. **意心 AI**：默认完成聊天登录，`sudo yispace login status` 中 `configured`、`hasKey`、`onboarded` 均须为 `true`。单独确认工作台 Codex 登录状态，不以其中一项代替另一项。

- 检查 `yispace -v`、`sudo yispace doctor`、`sudo yispace config check`、`systemctl is-active yispace` 和 `systemctl is-enabled yispace`。从 `sudo yispace status --json` 只提取必要字段。确认 Web 在线、权限符合用户选择、工作目录可读写。需要重启验收时先确认没有运行中的任务并取得许可。
- 通过 `sudo yispace web url` 获取实际访问地址，不猜测路径。核对域名和 HTTPS，去掉含凭据的参数，只向请求者返回地址。页面可达、登录成功、终端可用、ACP 实际对话成功分别记录，不能互相替代。
- 回报主机、版本和未验证项。失败时指出具体步骤、脱敏原因和下一步。网络故障最多重试两次；权限、指纹或校验失败立即停止。清理本次临时文件，保留必要的受限备份。
