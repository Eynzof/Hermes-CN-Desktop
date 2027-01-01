# Hermes Agent CN Desktop

简体中文 · [English](./README.en-US.md)

[![web-test](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/web-test.yml/badge.svg)](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/web-test.yml)
[![rust-test](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/rust-test.yml/badge.svg)](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/rust-test.yml)
[![release-desktop](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/release-desktop.yml/badge.svg?event=push)](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/release-desktop.yml)
[![License: PolyForm NC 1.0.0](https://img.shields.io/badge/License-PolyForm%20NC%201.0.0-orange.svg)](./LICENSE)
[![Hermes Agent 中文社区](https://img.shields.io/badge/Hermes%20Agent-%E4%B8%AD%E6%96%87%E7%A4%BE%E5%8C%BA-7c3aed)](https://hermesagent.org.cn)

Hermes Agent CN Desktop 是 Hermes Agent 中文社区推出的桌面客户端，原生支持 Windows、macOS 与 Linux x64 系统。项目基于 [Tauri v2](https://v2.tauri.app/)、Rust、React 和 TypeScript 构建，内置 [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core) 中文社区内核与个人长期记忆引擎 [WanderMemory](https://github.com/Eynzof/Wander-Memory)。

官网与下载页见 [desktop.hermesagent.org.cn](https://desktop.hermesagent.org.cn)。桌面端隶属于 [Hermes Agent 中文社区](https://hermesagent.org.cn) 生态，社区主站提供中文文档、实践指南、社群入口和更多生态项目。

> 当前版本是 `v1.1.1`（内置 `runtime-v1.0.3-cn.19` 与开箱内置个人记忆星图 `WanderMemory v0.2.1`）。完整更新内容见 [v1.1.1 发布说明](./docs/release/notes/v1.1.1.md)。

## ❤️赞助商

<table>
<tr>
<td width="180"><a href="https://www.packyapi.com/register?aff=3lj3"><img src="./docs/assets/packyapi.svg" alt="PackyAPI" width="150"></a></td>
<td>感谢 PackyAPI 赞助了本项目！Claude、GPT、Gemini 强模型低至 0.4 折，国内直连，免代理、免海外卡，一个 Key 接入 Hermes Agent 及其他常用 Agents。桌面版已内置 PackyCode 预设，填入 API Key 即可使用。通过<a href="https://www.packyapi.com/register?aff=3lj3">此链接</a>注册。</td>
</tr>
</table>

## Hermes Agent 中文社区

Hermes Agent CN Desktop 由 Hermes Agent 中文社区维护。你可以访问 [Hermes Agent 中文社区主站](https://hermesagent.org.cn) 了解项目动态，通过 [中文文档](https://hermesagent.org.cn/docs) 学习使用方式，在 [实践指南](https://hermesagent.org.cn/practice-guides) 查看落地案例，也可以进入 [社群入口](https://hermesagent.org.cn/community) 加入更多讨论渠道。

扫码加入 Hermes Agent 中文社区微信群；如果二维码过期，请访问 [最新微信群入口](https://hermesagent.org.cn/qr-entrance)。

[<img src="./docs/assets/community/wechat-qr.png" alt="Hermes Agent 中文社区微信群二维码" width="260">](https://hermesagent.org.cn/qr-entrance)

## 演示

### 原型图预览

可以在 [hermes-cn-ui-prototypes-sans.vercel.app](https://hermes-cn-ui-prototypes-sans.vercel.app/) 浏览高保真 UI 原型图。

### 演示视频

点击下方预览图，或直接打开 [MP4 演示视频](./docs/assets/demo/hermes-agent-cn-desktop-demo.mp4)。README 渲染器对本地视频内嵌播放支持不稳定，因此这里用可点击预览图链接到视频文件。

[<img src="./docs/assets/demo/screenshots/workbench-light.png" alt="Hermes Agent 中文社区桌面版演示视频预览" width="100%">](./docs/assets/demo/hermes-agent-cn-desktop-demo.mp4)

### 界面截图

下面的截图采集自 `v1.1.1` 正式版（内置 `runtime-v1.0.3-cn.19` 与 `WanderMemory v0.2.1`），覆盖全新三区左侧栏浅深双主题工作台、个人记忆星图（WanderMemory）、对话与右侧统一预览器、轻量改动 Git Diff、内置命令行、产物库画廊、电脑操控、Telegram / 飞书消息接入、多 Agent 群聊、原生看板、智能体名册、能力总览、强绑定软件更新、LaTeX/Markdown 渲染、用量统计、系统健康与后台服务等页面。

| 工作台（深色主题） | 工作台（浅色主题） |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/workbench-dark.png" alt="Hermes Agent 中文社区桌面版深色主题工作台" width="100%"> | <img src="./docs/assets/demo/screenshots/workbench-light.png" alt="Hermes Agent 中文社区桌面版浅色主题工作台" width="100%"> |

| 个人记忆星图（WanderMemory） | 对话与右侧统一预览器 |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/wander-memory.png" alt="个人记忆星图 WanderMemory 互动观测台" width="100%"> | <img src="./docs/assets/demo/screenshots/chat-response.png" alt="对话工作流与右侧统一预览器" width="100%"> |

| 轻量改动（Git Diff）与安全交付 | 内置命令行终端 |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/git-changes.png" alt="轻量改动 Git Diff 审阅与安全交付面板" width="100%"> | <img src="./docs/assets/demo/screenshots/console.png" alt="内置命令行终端与快捷命令栏" width="100%"> |

| 产物库画廊 | 电脑操控（Computer Use） |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/artifacts.png" alt="产物库跨档案缩略图画廊" width="100%"> | <img src="./docs/assets/demo/screenshots/computer-use.png" alt="电脑操控驱动与权限配置页面" width="100%"> |

| 多 Agent 群聊协作 | 原生看板任务流转 |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/group-chat.png" alt="多 Agent 群聊协作页面" width="100%"> | <img src="./docs/assets/demo/screenshots/kanban.png" alt="原生看板任务流转页面" width="100%"> |

| Bot 模式与多智能体名册 | 软件更新（桌面与内核强绑定） |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/bots.png" alt="Bot 模式与多智能体名册页面" width="100%"> | <img src="./docs/assets/demo/screenshots/software-updates.png" alt="桌面与内核强绑定软件更新页面" width="100%"> |

| 飞书平台接入 | Telegram 平台接入 |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/feishu.png" alt="飞书平台接入配置" width="100%"> | <img src="./docs/assets/demo/screenshots/telegram.png" alt="Telegram 平台接入配置" width="100%"> |

| LaTeX 与 Markdown 渲染 | 对话历史 |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/latex.png" alt="LaTeX 与 Markdown 渲染效果" width="100%"> | <img src="./docs/assets/demo/screenshots/chat-history.png" alt="对话历史页面" width="100%"> |

| 能力总览 | 模型服务商配置 |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/config.png" alt="能力总览页面" width="100%"> | <img src="./docs/assets/demo/screenshots/model-provider-setup.png" alt="模型服务商配置页面" width="100%"> |

| 记忆管理 | 内置 Skills |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/memory-panel.png" alt="记忆管理页面" width="100%"> | <img src="./docs/assets/demo/screenshots/skills-library.png" alt="内置 Skills 管理页面" width="100%"> |

| 用量统计与图表 | 系统健康检查 |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/stats.png" alt="用量统计与图表页面" width="100%"> | <img src="./docs/assets/demo/screenshots/health.png" alt="系统健康检查面板" width="100%"> |

| 后台服务与常驻网关 | 运行日志 |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/runtime.png" alt="后台服务与常驻网关页面" width="100%"> | <img src="./docs/assets/demo/screenshots/log.png" alt="运行日志查看页面" width="100%"> |

## 项目定位

Hermes Agent 已经提供本地 Dashboard。本仓库专注于 Dashboard 之外的桌面体验：原生窗口、本地进程管理、文件对话框、托管运行时安装、运行时诊断，以及生产模式下更安全的 REST 代理层与必要时的 WS 中继。

本仓库是桌面端外壳。Agent runtime 和 Dashboard 源码位于 [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core)。

## 亮点

- **一键安装，全平台开箱即用**：覆盖 Windows x64、macOS 14+（Apple Silicon / Intel，Apple 官方公证）与 Linux x64（`.deb` / `.AppImage`），基于 Tauri v2 系统原生 WebView，无需打包 Chromium，安装后配好模型即可使用。
- **开箱内置个人记忆星图（WanderMemory v0.2.1）**：集成中文社区自研零显存本地长期记忆引擎 [WanderMemory](https://github.com/Eynzof/Wander-Memory)（详细介绍见 [hermesagent.org.cn/wander-memory](https://hermesagent.org.cn/wander-memory)），在侧栏一级入口「记忆星图」即可查看互动星盘、追踪事实演进、处理冲突拍板、按时间轴回溯、导出离线隐私星图名片，并支持对话内回忆胶囊一键定位。
- **Bot 模式、多档案隔离与主流消息平台接入**：支持多智能体独立档案并行对话、小团子头像自定义、智能体卡片直达会话、常驻后台网关与开机自启（默认关），提供飞书、个人微信、企业微信、钉钉、QQ 机器人与 Telegram 图形化接入引导。
- **多 Agent 群聊、蜂群协作与原生看板**：支持多角色群聊 `@` 接力协作、Swarm / Zerg 蜂群模式与子代理续接、`/goal` 长目标与 `/loop` 循环调度，以及应用内原生看板自动认领流转。
- **电脑操控、全局代理、内置终端与轻量改动**：支持国内镜像一键拉取 `cua-driver` 开启电脑操控、按栈分流的全局网络代理、高级命令行与右侧终端三态融合、工作区轻量 Git 改动摘要与安全提交、统一图片/文件预览器、HEIC/HEIF 自动转图、冷启动 5 步进度条与极简离线 PE 自救，以及手机局域网 Web 抽屉适配。
- **内置 `1.0.3-cn.19` 社区内核与强绑定更新**：内置 `Hermes-CN-Core`（`runtime-v1.0.3-cn.19`），支持前缀缓存工具面冻结、智能收敛门、探索/委派预算、外部约束账本、上下文占用分析器与签名社区中文技能库；桌面端与内核强绑定单步升级，支持 Ed25519 签名校验与国内 CNB 加速分发。
- **面向 Agent 的完整 UI**：支持按回合编号合并的流式聊天、附件、MCP 工具、Skills、Memory、Profiles、定时任务（含新结果通知）、模型收藏、LaTeX/Mermaid 渲染、`/analytics` 用量统计和运行时健康面板。
- **中文模型与平台生态**：覆盖主流云端模型服务商（含火山方舟 Ark 等）和 Ollama、vLLM、LM Studio、llama.cpp 等本地部署方案；更多中文生态内容见 [Hermes Agent 中文社区](https://hermesagent.org.cn)。
- **网关连接与后台运行**。Rust 代理 REST 和上传，通过 `/api/ws` 收发事件。切换档案保留主连接。普通退出和切换连接模式保留后台网关，停止服务、重启或更新时才协调退出。
- **YOLO 模式开关**：「设置 → 常规」底部独立的「高风险操作」区提供开关，开启需二次确认，自动批准危险命令（对应后端 `HERMES_YOLO_MODE`），切换后自动重启内核生效，详见 [docs/yolo-mode.md](./docs/yolo-mode.md)。

在全局搜索中输入「字体大小」可打开主题设置，调整整个界面的缩放或单独调整对话字号。使用 Ctrl（Mac 上用 ⌘）配合 `=`、`-`、`0` 可放大、缩小或恢复到 100%。

## 下载

安装包可以从 [桌面端官网](https://desktop.hermesagent.org.cn) 下载，也会同步发布在 [GitHub Releases](https://github.com/Eynzof/Hermes-CN-Desktop/releases) 页面。

当前版本（`v1.1.1`）全四端安装包如下：

- macOS Apple Silicon（公证）：`Hermes_Agent_CN_Desktop_1.1.1_aarch64.dmg` / `Hermes.Agent.CN.Desktop_1.1.1_aarch64-macos-portable.zip`
- macOS Intel（公证）：`Hermes_Agent_CN_Desktop_1.1.1_x64.dmg` / `Hermes.Agent.CN.Desktop_1.1.1_x64-macos-portable.zip`
- Windows x64：`Hermes_Agent_CN_Desktop_1.1.1_x64-setup.exe` / `Hermes.Agent.CN.Desktop_1.1.1_x64-windows-portable.zip`
- Linux x64：`Hermes_Agent_CN_Desktop_1.1.1_amd64.deb` / `Hermes_Agent_CN_Desktop_1.1.1_amd64.AppImage`

以上四平台安装包均已预置 `Hermes-CN-Core`（`runtime-v1.0.3-cn.19`）与 `WanderMemory v0.2.1` 插件，安装后开箱即用，无需手动配置 Python 环境。

### 自建 HTTPS 模型服务刷新失败

如果「刷新模型列表」提示 `CERTIFICATE_VERIFY_FAILED`，先检查服务端是否提供了完整的证书链，以及系统是否信任签发证书的根 CA。0.9.x 内置内核刷新模型时使用自己的证书包，单独将私有根证书加入系统信任库，仍可能遇到这个错误。

在运行内核的机器上，把标准公共根证书包和管理员提供的私有根证书合并成一个 PEM 文件，再将环境变量 `SSL_CERT_FILE` 设为这个文件的绝对路径。内置内核需要在运行时管理中重启，外部内核需要重启对应的服务。随后回到同一服务商，重新刷新模型列表。

`SSL_CERT_FILE` 会替换默认的公共证书包。合并文件里要保留公共根证书，否则其他公共 HTTPS 模型服务也可能连接失败。

## 开发环境要求

- [Rust](https://rustup.rs/) stable
- [Node.js](https://nodejs.org/) 20+
- [pnpm](https://pnpm.io/) 9+
- [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core) 或本机已安装的 Hermes CLI，用于本地 Dashboard 开发

macOS 还需要安装 Xcode Command Line Tools：

```bash
xcode-select --install
```

## 快速开始

安装依赖：

```bash
pnpm install
```

将 [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core) 放在同级目录，启动桌面端开发模式。`pnpm tauri:dev` 会安装本地开发内核并启动 Vite。托管发布版需要 `runtime-v1.0.3-cn.15` 或更高版本，源码构建也需要支持托管生命周期 v1。

```bash
pnpm tauri:dev
```

## 构建

```bash
# 为当前平台构建生产包
pnpm tauri:build

# 构建带调试信息的 Debug 包
pnpm tauri:build:debug

# 在 Linux x64 上构建内置 runtime 的 .deb 和 .AppImage
pnpm tauri:build:bundled-linux
```

构建产物位于 `target/release/bundle/` 或 `target/debug/bundle/`。

GitHub Actions 的 `release-desktop` 工作流通过 `workflow_dispatch` 按 `build` / `publish` / `promote` 三阶段构建与发布 Windows x64、macOS Apple Silicon、macOS Intel 与 Linux x64 全四端正式包，并在公开后自动镜像至 CNB 国内下载节点。

## 仓库结构

```text
├── src/                    Rust 后端：Tauri commands、进程管理、runtime 管理
├── web/                    React 前端：Vite、TanStack Query、Jotai
├── packages/
│   ├── gateway-client/     WebSocket 与网关客户端封装
│   ├── icons/              全站统一双色调矢量图标库
│   ├── protocol/           Zod schema、API 契约、IPC 类型
│   ├── shared-ui/          设计 token 和共享 UI 组件
│   └── wiki-ui/            个人记忆星图（WanderMemory）观测与星盘界面
├── static/                 打包时注入的 Dashboard、runtime、内置 skills
├── scripts/                本地开发、runtime staging、release staging 脚本
├── .github/workflows/      CI 和桌面端发布流水线
├── Cargo.toml              Rust crate 配置
├── tauri.conf.json         Tauri 窗口、安全和打包配置
└── package.json            pnpm workspace root
```

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm web:dev` | 启动 Vite dev server，默认端口 `9545` |
| `cargo run` | 编译并启动 Tauri 桌面窗口 |
| `pnpm typecheck` | 运行 TypeScript 类型检查 |
| `pnpm test:unit` | 运行 Vitest 单元测试 |
| `cargo check` | 运行 Rust 编译检查 |
| `cargo test --all-features` | 运行 Rust 测试 |
| `pnpm tauri:build` | 构建生产桌面包 |

## 质量门禁

提交 Pull Request 前，建议运行相关检查：

```bash
pnpm typecheck
pnpm test:unit
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo test --all-features --no-fail-fast
```

CI 会在 `main` 和指向 `main` 的 Pull Request 上分别运行前端和 Rust 测试流水线。

## 发布流程

版本使用 SemVer tag：

```text
v0.1.0-alpha.1
v0.1.0-beta.1
v0.1.0
v0.1.1
```

推送 `v*` tag 后会触发 `.github/workflows/release-desktop.yml`，自动构建并上传桌面端安装包到 GitHub Releases。Alpha、beta 和 release candidate tag 会被标记为 GitHub 预发布。

## Roadmap

近期重点包括：

- 加固托管 runtime 的安装、更新和回滚链路；
- 改进首次启动引导和模型服务商配置体验；
- 扩展 Dashboard、gateway、MCP、skills 和模型配置诊断；
- 打磨 macOS 与 Windows 的打包和安装行为；
- 完善桌面端与 runtime 边界文档，降低贡献门槛。

## Star History

<a href="https://www.star-history.com/?type=date&repos=Eynzof%2FHermes-CN-Desktop">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=Eynzof/Hermes-CN-Desktop&type=date&theme=dark&legend=top-left&sealed_token=1yWT1YhOm_nQRCzqz4de_7wD5ywAiitmzgl3f_7gbSrJ0IMKbRxWPWKm1b5tColqNfKlW-bbWgi_ie7K7W9Q5XkQZm-qZBxDh5PykgvrQMP1Fx9wQYhSBKEyDwxGbi_DsogupN-z_1_Hwt2tZJC8dkq1l4fEH_U8onywopylj5X6qGAwwVBXnT9MTBHP" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=Eynzof/Hermes-CN-Desktop&type=date&legend=top-left&sealed_token=1yWT1YhOm_nQRCzqz4de_7wD5ywAiitmzgl3f_7gbSrJ0IMKbRxWPWKm1b5tColqNfKlW-bbWgi_ie7K7W9Q5XkQZm-qZBxDh5PykgvrQMP1Fx9wQYhSBKEyDwxGbi_DsogupN-z_1_Hwt2tZJC8dkq1l4fEH_U8onywopylj5X6qGAwwVBXnT9MTBHP" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=Eynzof/Hermes-CN-Desktop&type=date&legend=top-left&sealed_token=1yWT1YhOm_nQRCzqz4de_7wD5ywAiitmzgl3f_7gbSrJ0IMKbRxWPWKm1b5tColqNfKlW-bbWgi_ie7K7W9Q5XkQZm-qZBxDh5PykgvrQMP1Fx9wQYhSBKEyDwxGbi_DsogupN-z_1_Hwt2tZJC8dkq1l4fEH_U8onywopylj5X6qGAwwVBXnT9MTBHP" />
 </picture>
</a>

## 贡献

欢迎提交 Issue 和 Pull Request。参与贡献前请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。如果你想先了解中文社区动态、文档和实践案例，可以访问 [Hermes Agent 中文社区](https://hermesagent.org.cn)、[中文文档](https://hermesagent.org.cn/docs) 与 [实践指南](https://hermesagent.org.cn/practice-guides)。

如果要报告安全问题，请遵循 [SECURITY.md](./SECURITY.md)，不要直接创建公开 Issue。

## 许可

本项目的非商业使用遵守 [PolyForm Noncommercial License 1.0.0](./LICENSE)。商业使用、商业分发、商业集成、托管销售或作为商业产品组成部分使用，需提前获得青岛万德缦思网络科技有限公司的单独商业授权；授权联系邮箱：lijiale@wanderminds.cn。
