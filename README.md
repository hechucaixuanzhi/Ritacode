<p align="center">
  <img src="ui/icon.svg" alt="Ritacode" width="76" />
</p>
<h1 align="center">Ritacode</h1>
<p align="center"><strong>在一个工作区里，让多个 AI 编程助手接着干活。</strong></p>
<p align="center">Windows x64 · Electron · TypeScript · 中文界面 · MIT</p>
<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#试一个任务">试一个任务</a> ·
  <a href="#常用命令">常用命令</a> ·
  <a href="#接入与限制">接入与限制</a> ·
  <a href="#参与开发">参与开发</a>
</p>

你让一个模型写了页面，想换另一个模型审查，却又得解释一遍需求、文件位置和上次测试失败的原因。Ritacode 把这些信息留在同一个项目里。你可以自己换助手，也可以让群聊里的主控模型拆解任务、分配工作、检查结果。

**当前版本为 0.2.1 预览版。** 可以先用模拟模式体验流程。正式执行需要你自己的客户端、CLI 或服务账号。无需 D 盘。

## 两种工作方式

| | 单聊 · 自己掌握节奏 | 群聊 · 交给主控协调 |
| --- | --- | --- |
| 适合 | 边做边改，随时换模型 | 有明确交付目标的多步骤任务 |
| 如何开始 | 在输入框选择 App 或 CLI，再选模型 | 新建 Bot 群，描述目标和验收条件 |
| 如何接续 | 在原对话交接近期记录、进度和工作目录 | 主控按依赖拆分任务，独立模块可以并行 |
| 如何收尾 | 查看改动，按需发起复审 | 汇总产物、运行适用的检查，失败时返工或暂停 |

```mermaid
flowchart LR
    A[你的任务] --> B[主控分析与拆解]
    B --> C[模块执行]
    B --> D[快速子任务]
    C --> E[汇总与验收]
    D --> E
    E --> F{主控复审}
    F -->|通过| G[交付]
    F -->|需要修改| H[退回对应模块]
    H --> E
    F -->|无法继续| I[保留进度并暂停]
```

- **模型分档**　把架构和复审交给强模型，把明确的小任务交给快速模型。可在群聊里临时指定偏好的执行者。
- **额度与调度**　查看可获取的免费积分、订阅、API 余额和到期时间。调度会结合模型能力、额度有效期和可用状态。免费优先仍可能使用付费额度。
- **长任务**　支持排队、停止、接续和有限次数的返工。可对部分网页、文件等产物执行实际检查。自动复审仍可能漏掉问题。
- **语音草稿**　点击麦克风，说普通话，再点一次停止。文字插入光标位置，按 Esc 取消。使用 Windows 本地识别，最长 90 秒，转录后由你决定是否发送。

## 快速开始

### 直接安装

**[下载 Ritacode 0.2.1 · Windows x64 安装包](https://github.com/hechucaixuanzhi/Ritacode/releases/download/v0.2.1/Ritacode-Setup-0.2.1-x64.exe)** · [发布说明与 SHA-256](https://github.com/hechucaixuanzhi/Ritacode/releases/tag/v0.2.1)

安装后从开始菜单打开 **Ritacode Demo** 可试用模拟助手，打开 **Ritacode** 则连接自己的工具。安装包自带 Electron，无需自行编译。程序未签名，Windows 可能提示未知发布者，请核对下载来源和校验值。

第三方 Agent、CLI 和服务账号需自行准备。部分 CLI 还需要 Node.js。升级或卸载前请从托盘退出程序。卸载会保留本地会话和设置。

### 从源码运行

使用 **Windows 10/11 x64、Node.js 24、npm 和 Git**。构建脚本还会使用 Windows 的 .NET Framework 4.x 编译器、UI Automation 和 System.Speech。首次安装需联网下载依赖和 Electron。

在 PowerShell 中运行：

```powershell
git clone https://github.com/hechucaixuanzhi/Ritacode.git
cd Ritacode
npm ci
npm run setup
npm run demo
```

模拟模式使用测试助手，适合熟悉界面和流程。语音、真实额度、签到和真实模型调用需要正式模式。关闭演示后运行：

```powershell
npm start
```

第一次连接时，先在原应用或 CLI 中完成登录，确认它能独立回复。然后在 Ritacode 中输入 `/cli` 查看识别到的入口，选择一个空目录试跑。**不需要安装全部助手。**

## 试一个任务

在新建的测试目录里打开群聊，发送下面这段话：

> 做一个离线可用的分账网页。三个人分别付了 90、30、0 元，页面应该算出后两人分别向第一人转 10 和 40 元。请实际打开页面，用这组数据验证结算结果，再交付文件和测试记录。

验收时可以检查三件事：文件是否实际存在、页面能否离线打开、转账方向和金额是否正确。如果想换人复核，在单聊输入 `/handoff` 整理交接内容，再切换模型使用 `/review`。

## 常用命令

在输入框输入 `/` 可查看当前会话可用的命令。部分命令会生成可编辑的任务草稿。

| 命令 | 用途 |
| --- | --- |
| `/app` · `/model` | 在单聊中切换应用和模型 |
| `/group` · `/tiers` | 创建协作群、查看模型分档 |
| `/prefer` · `/only` | 本次优先使用或限定执行者，保留主控 |
| `/files` · `/progress` | 查看项目文件、执行进度和工具记录 |
| `/handoff` · `/review` · `/verify` | 整理交接、独立复审、运行验收 |
| `/quota` · `/cli` | 查看额度、管理命令行助手 |
| `/memory` · `/remember` | 查看记忆、记录项目约定 |

## 接入与限制

| 类型 | 当前情况 |
| --- | --- |
| Agent CLI | 包含 Codex CLI、Claude Code、Qwen Code、GitHub Copilot 等适配逻辑。安装、认证、模型可用性需要分别验证。 |
| 桌面应用 | WorkBuddy、MiniMax Code、Kimi Code、MiMo Code 等入口依赖相应的本地运行时。桌面端已登录不保证 CLI 也已登录。 |
| ZCode | 依赖已登录且空闲的桌面窗口，文字派单可能操作窗口。豆包工作尚未接入原生任务会话。 |
| 后台福利 | 尝试检查 WorkBuddy、MiniMax Code、豆包工作、ZCode、Kimi Code 的免费活动。不会为签到还原窗口，应用休眠、入口变化或活动未开放时可能无法领取。 |
| 额度 | 来源包括供应商接口、CLI、后台已加载的页面和手动记录。未知余额不代表免费，实际扣费以供应商账单为准。 |

启动和刷新时，Ritacode 从 Windows 注册表、开始菜单、桌面快捷方式、常用安装目录和本地固定盘查找支持的应用。CLI 会检查 PATH、用户目录、npm 等常见安装位置。安装新工具后可用 `/cli` 重新扫描。修改系统 PATH 后请从托盘完全退出再打开。只安装桌面端的用户可能仍需单独安装相应 CLI。识别到程序并不代表已登录、有额度或已通过调用验证。

无人值守群聊会重试派单前的暂时网络故障。对于隔离的离线文件任务，若程序在复审中意外退出，30 分钟内重开可核对文件指纹，符合条件时自动恢复一次，后续复审或返工可能消耗额度。手动停止、暂停和文件变化不会触发此恢复。本地验收明确失败时先退回对应步骤，修好后再向总控请求复审。

语音输入需要普通话识别包和桌面应用麦克风权限。部分网页验收需要本机安装 Edge。

### 数据与权限

- 正式数据位于 `%APPDATA%\Ritacode\Local`，演示数据位于 `%APPDATA%\Ritacode\Demo`。会话数据库为 `ritacode.sqlite`。
- 切换助手或使用群聊时，任务、上下文和所选文件内容可能传给不同服务商。提交前检查敏感信息，避免把密钥写进提示词、项目记忆或问题报告。
- Agent 可能执行命令和修改文件。初次试用建议选空目录，保留审批并做好备份。不同客户端的权限能力有差异，工作目录限制不能替代系统沙箱。

## 参与开发

```powershell
npm run typecheck
npm run build
node --test --test-concurrency=3 tests/*.test.mjs
```

| 入口 | 内容 |
| --- | --- |
| [ui](ui) | React 界面、输入框、群聊和额度面板 |
| [src/main.ts](src/main.ts) · [src/service.ts](src/service.ts) | Electron 主进程、会话和任务生命周期 |
| [src/groupRun.ts](src/groupRun.ts) · [src/reviewLoop.ts](src/reviewLoop.ts) | 群任务协调、复审与返工 |
| [src/workspaceScope.ts](src/workspaceScope.ts) · [src/runtimeReview.ts](src/runtimeReview.ts) | 工作目录约束和运行验收 |
| [tests](tests) | 单元测试、集成测试与隔离界面测试 |

[Windows 安装包构建说明](packaging/README.md) · [NSIS 安装脚本](packaging/windows.nsi)

欢迎提交 Issue 或 Pull Request。报告问题时请注明 Windows 版本、客户端或 CLI 版本、最短复现步骤、预期与实际结果，并移除账号、密钥和私人路径。

## 许可证

项目源码使用 [MIT License](LICENSE)。第三方应用、模型服务和依赖各自遵循原有许可证及服务条款。
