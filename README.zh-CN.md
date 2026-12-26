<div align="center">

<img src="./images/logo.png" alt="YiSpace Logo" width="96" height="96" />

# YiSpace · 意空间

**一个 AI 空间，装下所有可能。**

集 Chat / Code / Work / Claw / Bot / ADE 于一体的工作台，随时开聊，并行开工，跨端接力。

[🇺🇸 English](./README.md) | **🇨🇳 简体中文**

⚡ 多引擎 ADE（Codex · Claude Code · Antigravity · 远程 ACP） · 🌿 原生 Git Worktree · 🤖 跨场景 `@` 委派 · 🌐 多端主机与 Web 访问 · 🧩 Skills & MCP · 💻 Windows x64 · Linux x64

[官网](https://yispace.chat) · [📥 下载 Windows / Linux](https://cnb.cool/yxai_chat/yi-space/-/releases/latest) · [GitHub 备用](https://github.com/ccnetcore/yi-space/releases/latest) · [💬 问题反馈](https://github.com/ccnetcore/yi-space/issues)

</div>

---

## ✨ 从群里的一句话，到多 Agent 跨端并行交付

在群里 `@` 产品经理和设计师定下方案；准备写代码时，打开项目目录，用 **Codex、Claude Code、Antigravity CLI** 或 **远程 ACP api** 启动开发会话。在 ACP 桌面端输入 `@`，就能把子任务委派给已有会话、在独立 **Git Worktree** 中随手新建执行者，或直接派给通讯录联系人与群聊；敲下 `$` 按需挂载 **GitHub MCP**、办公扩展、**Skills** 与 **MCP** 工具——完成后自动结构化回报，主控审查差异并合并分支；离开电脑也能通过 **YiSpace Web**、局域网主机或 **微信 / 飞书 / QQ 机器人** 随时接力。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./images/delegation.png" />
  <img src="./images/delegation-light.png" alt="微光笔记 ACP 桌面端展示 @ 多 Agent 任务委派、Worktree 隔离会话、任务回报卡片与右侧任务面板" width="100%" />
</picture>

<p align="center"><sub>跨场景 `@` 多 Agent 任务委派、原生 Worktree 隔离与任务面板 · 微光笔记（虚构示例项目）</sub></p>

---

## 🌟 核心亮点

- **🤖 跨场景 `@` 多 Agent 委派与统一任务中心**  
  在本地 ACP 桌面端输入 `@`，即可选择当前项目已有协作会话（实时展示引擎、模型、运行状态与排队数）、**不切窗口随手新建 Worktree 协作桌面端**，或直接委派给**通讯录联系人、私聊与群聊**。通过内置 MCP 任务总线异步并行执行并自动回传结构化「任务回报」卡片，「任务中心」统一汇总聊天与桌面端全部任务。
- **🌐 多端主机互联与 YiSpace Web（跨设备访问）**  
  在「设置 → YiSpace 主机」中开启 **YiSpace Web**，即可通过专属链接与独立密码在手机、平板或电脑浏览器上继续聊天、管理任务与定时任务，并可按需授权远程操作**交互式终端与 ACP 桌面端**；同一局域网下的多台 YiSpace 支持扫码或 8 位配对码直连，从顶部空间菜单一键切换。
- **🧩 插件中心：GitHub MCP、办公扩展与 Skills / MCP 统一管理 + `$` 快捷调用**  
  内置 **GitHub MCP**（查看与回复 Issue、创建 Release、上传发布附件）以及 **QQ 邮箱、腾讯会议、腾讯文档** 办公扩展；在「Skills / MCP」标签下按引擎（Codex / Claude Code / Antigravity）与全局/项目范围统一导入 `SKILL.md` 文件夹及配置 `mcpServers` JSON（stdio / HTTP）。在聊天或 ACP 输入框敲下 `$`，即可仅对当前一轮随选即用。
- **🌿 原生 Git Worktree 并行隔离与工作区分支合并**  
  新建会话或 `@` 委派新建执行者时一键开启 **Worktree**，自动规划同级隔离目录与 `yispace/<名称>` 分支并在侧栏展示 Worktree 标识。多个 Agent 同时修改同一仓库互不覆盖，审查差异后可直接在工作区内完成分支合并。
- **🧩 四类会话模式 × 为高频工程流打磨的实用能力**  
  在同一项目下自由混用 **Codex、Claude Code、Antigravity CLI** 与 **远程 ACP api**：
  - **终端模式** — 原生本机命令行进程，支持随时转为 ACP 桌面端。
  - **ACP 模式** — 结构化对话、工具调用、文件差异、计划与思考过程一目了然，支持随时切回终端。
  - **ACP api 模式（远程 ACP）** — 直连远程 ACP 接口（支持复用「意心 Ai」密钥或自定义密钥，支持工作区只读 / 工作区执行 / 完全访问三档权限），无需本机登录 CLI。
  - **从终端恢复** — 按会话 ID 或本地历史无缝接续已有命令行会话。  
  同时支持拖动标签自由**多屏分屏**、指令排队与**「立即发送」插队**、**会话归档与恢复**、细粒度**沙盒与审批权限**、**清屏 / 导出 Markdown** 及从资源管理器**混合拖入文件与文件夹**。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./images/worktree.png" />
  <img src="./images/worktree-light.png" alt="引导式四模式会话创建弹窗，支持一键开启 Git Worktree 并自动规划分支与目录" width="100%" />
</picture>

<p align="center"><sub>引导式四模式新建会话（终端 / ACP / 远程 ACP api / 从终端恢复）与原生 Git Worktree 一键规划</sub></p>

---

## 工作台实览

点击任意截图查看原图。

| 多端主机与 YiSpace Web | 插件中心、GitHub MCP 与 Skills / MCP |
| :---: | :---: |
| [![多端主机与 YiSpace Web](./images/hosts.png)](./images/hosts.png) | [![插件中心与 MCP](./images/plugins.png)](./images/plugins.png) |
| **统一任务中心** | **微信、飞书与 QQ 机器人** |
| [![统一任务中心](./images/tasks.png)](./images/tasks.png) | [![微信、飞书与 QQ 机器人](./images/connections.png)](./images/connections.png) |
| **AI 群聊与 `$` 快捷挂载** | **逐行审查 Git 差异与分支合并** |
| [![群聊中分配任务](./images/chat-light.png)](./images/chat-light.png) | [![逐行审查 Git 改动](./images/git.png)](./images/git.png) |

---

## 🚀 功能一览

| 功能 | 可以做什么 |
| :--- | :--- |
| [🤖 跨场景 `@` 委派](./images/delegation.png) | 在本地 ACP 桌面端输入 `@`，可委派桌面端会话、随手新建 Worktree 执行者、通讯录联系人或指定私聊/群聊，结果自动结构化回传。 |
| [🌐 多端主机与 YiSpace Web](./images/hosts.png) | 同局域网主机扫码/配对码直连并从顶部切换空间；开启 YiSpace Web 后在手机、平板或电脑浏览器继续对话、管任务并按需操作终端与 ACP。 |
| [🧩 插件、GitHub 与 Skills / MCP](./images/plugins.png) | 内置 **GitHub MCP**、**QQ 邮箱、腾讯会议、腾讯文档**；一站管理三引擎全局与项目级 Skills / MCP，聊天与 ACP 输入框敲 `$` 仅本次随选即用。 |
| [🌿 原生 Git Worktree](./images/worktree.png) | 一键为开发会话或委派子任务规划独立 Worktree 目录与 `yispace/*` 分支，多路并行开发零冲突。 |
| [⌨️ 终端与 ACP 桌面端](./images/terminal.png) | 按项目分组管理会话，终端与 ACP 双向互转；支持三档权限/沙盒模式、指令排队与「立即发送」、会话归档恢复及导出 Markdown。 |
| [🪟 多屏协作分屏](./images/multiscreen.png) | 拖动标签自由横竖分屏，一边终端跑构建与回归测试，一边在 ACP 桌面端审查与汇总交付。 |
| [📋 统一任务中心](./images/tasks.png) | 统一汇集「聊天」与「桌面端」所有任务，按来源筛选状态、查看完整计划与结果、继续或重试任务。 |
| [💬 对话协作](./images/chat-dark.png) | 单聊或在群里 `@` 多位 AI 伙伴，独立配置模型与思考等级；支持 `$` 能力挂载、导入 Codex 会话、导出 Markdown 及勾选「发布任务」。 |
| [🔀 源代码管理与 Git](./images/git.png) | 左右并排查看高可读性代码差异，直接暂存、提交、分支合并与同步；在 Git 工作台按项目分组管理仓库。 |
| [🗓 定时任务](./images/schedules.png) | 指定执行伙伴按单次、每天定点或固定间隔自动运行，支持编辑任务、绑定项目目录、独立/共享会话并回溯历史记录。 |
| [🔗 微信、飞书与 QQ 机器人](./images/connections.png) | 绑定微信扫码、飞书私聊/群 `@` 或 QQ 机器人到群聊或已开启的 ACP 会话，在手机上直接派发任务、接收回复。 |

---

## 选择运行环境

| 环境 | 下载与启动 |
| --- | --- |
| Windows x64 桌面端 | 下载并运行 `YiSpace-版本号-x64-setup.exe`。 |
| Linux x64 服务器（systemd） | 只下载 `yispace-linux-x64.tar.gz`，按对应版本公告中的命令校验并安装，再连接 YiSpace Web。 |

## 0.8.0 新功能

- **远程开发**：从本机 SSH 配置和连接历史发现服务器，配对专用密钥，创建会话时选择目标主机。
- **工具管理**：查看 CLI 和 ACP 适配器版本，跟踪安装与升级进度，保存常用 ACP 选项。
- **学习清单**：从 11 项挑战中选择下一步，跟踪进度，按需调整通知。
- **语言切换**：登录页和设置支持简体中文、繁體中文、English、日本語，并记住选择。

## 桌面端三步开始

1. **下载安装**：获取 Windows x64 安装包。[默认下载线路](https://cnb.cool/yxai_chat/yi-space/-/releases/latest)（或 [GitHub 备用](https://github.com/ccnetcore/yi-space/releases/latest)）
2. **连接模型**：使用「意心 Ai」一键授权，或填写兼容供应商的 API Key 并选择模型；也可以先跳过登录体验工作台。
3. **并行开发与跨端接力**：从通讯录发起群聊，或进入「终端与桌面端」开启终端、ACP、远程 ACP api 或 Worktree 会话；需要远程跟进时开启 **YiSpace Web** 或绑定消息机器人。

> 💡 **群聊试试**：`@产品经理 @UIUX设计师 帮我定一个轻量笔记工具的首版范围，先说打开应用后要怎么记下第一条笔记。`  
> 💡 **桌面端试试**：在 ACP 输入框敲 `@` 新建带独立 Worktree 的 Claude Code 或 Codex 执行者，再敲 `$` 挂载 **GitHub MCP** 或项目 Skill。

### 环境说明

- **聊天与群任务**内置 Codex ACP 运行时，安装即可使用。
- **本地开发会话**需要对应引擎 CLI（`codex`、`claude`、`agy`）及 ACP 支持，应用会自动检测并引导安装；**远程 ACP api** 模式无需本机登录 CLI。
- **Git 与 Worktree** 功能需要本机已安装 Git。
- 模型调用费用以所选供应商为准；使用定时任务、YiSpace Web、局域网主机或微信、飞书、QQ 机器人连接时请保持 YiSpace 运行。

---

## 📢 更新与反馈

- **版本发布与更新日志**：[CNB 发布页](https://cnb.cool/yxai_chat/yi-space/-/releases) · [GitHub Releases](https://github.com/ccnetcore/yi-space/releases)
- **问题反馈与建议**：[GitHub Issues](https://github.com/ccnetcore/yi-space/issues)
- **日志排查**：遇到问题可从客户端「设置 → 日志」打开本地日志目录。

---

## 🛠 从源码运行

在 Windows x64 上安装 Git 和 Node.js 24 LTS，然后运行：

```powershell
git clone https://github.com/ccnetcore/yi-space.git
cd yi-space
npm ci
npm run build
npm start
```

运行 `npm run typecheck` 检查类型，运行 `npm test` 执行单元测试。`npm run package` 会将 Windows 安装包和自动更新文件写入 `release/<版本号>/`。

YiSpace 的原创代码使用 MIT 许可证。第三方运行时、协议类型和素材沿用各自的许可。[MIT 许可证](./LICENSE) · [第三方声明](./THIRD_PARTY_NOTICES.md)

---

## 联系我们

用微信扫码加入 YiSpace 交流群，分享工作流，交流使用问题。

<a href="https://cos.ccnetcore.com/aihub/wwwroot/aihub/jlq_yispace.png"><img src="https://cos.ccnetcore.com/aihub/wwwroot/aihub/jlq_yispace.png" alt="YiSpace 微信交流群二维码" width="220" /></a>

[打开最新二维码](https://cos.ccnetcore.com/aihub/wwwroot/aihub/jlq_yispace.png)
