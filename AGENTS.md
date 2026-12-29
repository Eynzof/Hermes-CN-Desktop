# Codex 工作指引

## 项目概述

Hermes Agent CN 桌面端 — 用 Tauri v2 + React 构建的独立桌面应用，替代原 Electron 壳。
对接后端是 [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core) 的统一网关。托管发布版最低为 `runtime-v1.0.3-cn.15`，且必须通过生命周期 v1 和能力探测。网关在本机动态分配端口，桌面端通过控制通道取得地址。bundle identifier `cn.org.hermesagent.desktop`（升级承重标识，勿改）。

## 项目结构

```
Hermes-CN-Desktop/
├── src/                    Rust Tauri 后端（~24,000 行，crate lib 名 hermes_agent_cn）
│   ├── main.rs               二进制入口，传入 Tauri 上下文和默认构建器
│   ├── app.rs                共用启动流程、插件扩展、后端连接、命令注册和系统托盘
│   ├── app/startup.rs        平台窗口、资源加载、HERMES_HOME 解析和退出处理
│   ├── lib.rs / state.rs     库入口（声明 18 个 module）+ AppState（Mutex<AppStateInner>）
│   ├── gateway_link.rs        桌面端 /api/ws 连接、有界队列与轮询确认
│   ├── gateway_telemetry.rs   托盘和后台共享的状态轮询、唤醒、消息平台配置同步
│   ├── tray.rs               系统托盘菜单
│   ├── error.rs              AppError 统一错误类型
│   ├── environment.rs / bootstrap.rs / connection.rs / path_resolver.rs / env_file.rs
│   ├── supervisor.rs / prevent_sleep.rs / cron_runs.rs / update_stage.rs / util.rs / ui_store.rs
│   ├── session_archive.rs / session_log.rs   会话归档与日志读取
│   ├── commands/             #[tauri::command] 实现（注册列表见 app.rs 的 generate_handler!）
│   │   ├── api_proxy.rs         HTTP 代理（api_request / external_request / upload_file）
│   │   ├── gateway.rs           runtime config + gateway URL 刷新
│   │   ├── runtime_manager.rs   managed runtime 下载/更新/回滚
│   │   ├── desktop_update.rs    桌面端自更新
│   │   ├── profiles.rs          原地切换托管档案，保留主 WebSocket
│   │   ├── config_migration.rs  配置迁移
│   │   ├── im_onboarding.rs     飞书/钉钉/企微/微信 接入引导
│   │   └── connection/memory/skills/terminal/backup/log_export/debug_bundle/notify/
│   │       preview/environment/file_dialogs/restart/ui_store/yolo/mod.rs
│   └── process/
│       ├── managed_gateway.rs   版本及能力校验、启动和重新连接
│       ├── lifecycle.rs         跨进程锁、身份核验、受控停止
│       ├── gateway_control.rs   本机控制通道与一次性票据
│       ├── ws_dialer.rs         WebSocket 拨号与鉴权
│       ├── dashboard.rs         外部服务探测、本机外接令牌与 URL 工具
│       ├── process_util.rs      进程与路径工具、看板工作进程退出
│       └── runtime.rs           managed runtime 安装/签名验证
├── web/                    React 前端（Vite + TanStack Query + Jotai）
│   ├── src/
│   │   ├── lib/tauri-bridge.ts    Tauri invoke 包装 + hermesDesktop shim
│   │   ├── lib/runtime.ts         平台检测（web / electron / tauri）
│   │   ├── lib/transport.ts       HTTP 路由（native IPC vs fetch）+ auth header 注入
│   │   ├── lib/gateway-client.ts  网关 WS 客户端（JSON-RPC over /api/ws，退避/唤醒重连/session.resume）
│   │   └── lib/gateway-transport.ts    桌面端 GatewayLink 与浏览器 WebSocket 的入口
│   └── vite.config.ts
├── packages/
│   ├── gateway-client/        共享会话引擎、Core 协议、回放与持久化发件箱
│   ├── protocol/              Zod schemas（hermes-api.ts）、IPC 类型、会话日志解析
│   └── shared-ui/             设计 token（tokens/*.css）、components/composites/hooks
├── e2e/                       Playwright E2E（真实 web → 真实 Core 后端 → 本地 fake model）
├── tests/                     Rust 集成测试（crate 名 hermes_agent_cn）
├── static/                    打包 stage 目标（bundled-runtime / -skills / -plugins / dashboard）
├── Cargo.toml                 Rust 依赖
├── tauri.conf.json            Tauri 窗口/打包/CSP 配置
├── pnpm-workspace.yaml        pnpm monorepo（web + packages/* + e2e）
└── package.json               workspace root + 构建脚本
```

## 后端事实来源

托管模式通过 Core 网关访问 REST 和 WebSocket。**不要凭参数名猜后端行为**。

后端源码在同级的 `../Hermes-CN-Core`（`pnpm tauri:dev` 默认从这里把 backend 装进桌面 dev-runtime，可用 `--source` 覆盖）。查：
- REST 路由：`hermes_cli/web_server.py`
- Gateway 事件：`tui_gateway/server.py`
- 上游 Web 实现：`web/src/lib/api.ts`、`gatewayClient.ts`

### 后端版本同步

桌面端在启动时会通过 `GET /api/version` 校验所连后端的版本，期望值写死在 `web/src/lib/build-info.ts` 的 `EXPECTED_BACKEND_VERSION`。 bumps Core `pyproject.toml` 版本时，**必须在同一次发版变更里同步更新 `EXPECTED_BACKEND_VERSION`**，否则新版桌面端启动时会直接弹出版本不匹配对话框并强制退出。

## 开发流程

### Git 工作流

Git 操作必须限定在当前任务的独立分支 / worktree，避免破坏性重置或覆盖其它工作区。双仓同步、收尾 commit → push → PR、Commit 风格、发版 tag 与 Landing 同步的完整流程见 `docs/agents/git-workflow.md`。

### 开发前准备

- 确认当前工作目录位于已同步的任务分支 / worktree。
- 需求同时横跨 Desktop 与 Core 时，使用独立 worktree 隔离两仓改动。
- 若发现工作区状态异常（意外脏树、分支不对或落后远端），先核对差异与归属，禁止破坏性重置或覆盖他人改动。

### 仓库技能

开始任何工作前，必须先阅读项目结构技能：`.codex/skills/project-structure/SKILL.md`。

双仓库（Desktop + Core）最新分支启动、dev 冒烟或打包态补验，必须使用：
`.codex/skills/desktop-dual-repo-test/SKILL.md`。

发版、版本号更新、安装包发布或 GitHub Release 相关任务必须按顺序使用仓库内技能：**先过** `.codex/skills/desktop-release-preflight/SKILL.md`（发版前安全闸门：防内核静默降级 / 防 schema 重置 / identifier 不变 / 公证签名 / 国内镜像先有 artifactUrl 再发清单 / 先发 canary），**再做** `.codex/skills/desktop-release-sync-landing/SKILL.md`（版本同步与官网清单）。
只要桌面端 **stable/正式公开版本** 发生变化，就必须同步处理 `Eynzof/hermes-agent-cn-desktop-landing`，
更新官网版本与 `https://desktop.hermesagent.org.cn/latest.json` 清单；如果 release 资产尚未生成，
需要明确说明 Landing 同步被阻塞，不能把正式发版任务当作已经完整结束（见 `docs/agents/git-workflow.md` §5）。
**RC / beta / alpha / canary 等预发布或内测版本禁止修改 Landing 仓库，禁止更新官网版本，
禁止让 `https://desktop.hermesagent.org.cn/latest.json` 指向预发布版本。** 预发布版本只能通过
GitHub Release、手工分发或明确的内测渠道验证，不能暴露给全量用户的官网入口和自动更新清单。

### 启动顺序

一步起 Tauri dev（推荐）。`pnpm tauri:dev` 会先 `version:sync`，再跑 `scripts/tauri-dev-managed.mjs`：把后端装进桌面 dev-runtime、禁用 PATH 上的全局 hermes，再启动 Tauri dev（自动加载 Vite devUrl 9545）：

```bash
pnpm tauri:dev                                 # 托管 runtime（默认 source = ../Hermes-CN-Core）
pnpm tauri:dev -- --source ../Hermes-CN-Core   # 指定本地后端源码安装进 runtime
# pnpm tauri:dev:external 现已是 deprecated 别名：桌面端锁 managed runtime，跑的就是和 tauri:dev 相同的 managed 路径
```

手动分步（调试 Rust 时用）：
```bash
pnpm runtime:install-local   # 先安装本地开发内核，已有可用运行时时可跳过
pnpm web:dev                 # 终端 2：Vite dev server（9545）
pnpm tauri:run               # 终端 3：cargo run（tauri:run = cargo run，不是 tauri dev）
```

### 改完代码必做（本地优先验证）

```bash
pnpm verify                                # Push 前（~1 分钟）：typecheck + 全量 vitest + 脚本测试；涉及 Rust 自动跑 fmt/clippy/nextest
pnpm verify:e2e                            # 合并前（~3 分钟）：自动复用 ~/.cache/hermes-e2e-core/<pinned-ref> 跑本机 2 分片隔离 E2E（不碰线上 9120）
pnpm verify:merge                          # rebase origin/main + push 后运行：全量验证 + 2 分片 E2E 并回写 hermes/local-e2e，使 main 秒退跳过重复云端 E2E
pnpm verify -- --e2e-only --record-status  # 若 push 前已跑过 pnpm verify，push 后可仅补跑 2 分片 E2E 并回写状态
```

单独运行单项时仍可用：
```bash
pnpm typecheck        # license:check + version:check + 各 workspace typecheck
pnpm test:unit        # 全部 vitest 单元测试
cargo check           # Rust 编译检查
```

### 打包

```bash
pnpm tauri:build           # Release：web build + cargo tauri build
pnpm tauri:build:debug     # Debug：带调试信息的 .app / .dmg
```

产物在 `target/release/bundle/` 或 `target/debug/bundle/`。带内置 runtime/dashboard/skills/plugins 的发布包用 `pnpm tauri:build:bundled-{windows,macos-arm64,macos-intel}`；`scripts/stage-bundled-*.mjs` 与 `stage-dashboard-web-dist.mjs` 把 runtime / dashboard web dist / skills / plugins 拷进 `static/`。

## 架构约定

### 浏览器开发与 Tauri 桌面端

| | 浏览器开发 | Tauri 桌面端（开发和生产） |
|--|---------|---------|
| WebView 加载 | `http://localhost:9545`（Vite） | Vite 或打包的 `web/dist/` |
| REST API | Vite proxy → dashboard（同源） | Rust IPC 代理（`api_request` command） |
| Gateway 事件流 | WebSocket → Vite proxy 的 `/api/ws` | Tauri 通过 Rust GatewayLink 连接官方 `/api/ws` |
| 鉴权 | Vite `/__hermes_token` 端点 | 托管模式只用一次性票据。外接 Local 可用令牌，Remote 使用令牌或 OAuth |
| `apiBaseUrl` | 不设置（走相对路径） | 由连接模式和实际服务地址决定 |

### 前端兼容 shim

`web/src/lib/tauri-bridge.ts` 在启动时把 Tauri invoke 包装挂载到 `window.hermesDesktop`。
这样所有原来检查 `window.hermesDesktop?.someMethod` 的代码**无需修改**即可工作。

### 状态管理

- **服务端状态**：TanStack Query（REST API 数据）
- **本地/实时流**：Jotai atom
- **Rust 端**：`AppState`（`Mutex<AppStateInner>`），所有 command 通过 `tauri::State` 注入

### 样式

- CSS Modules，不用 Tailwind / styled-components
- 视觉变量在 `packages/shared-ui/src/tokens/*.css`，不要硬编码颜色/圆角/字号

### 托管网关

启动先核验现有网关，只有无可用实例时才执行 `--profile default gateway run`。升级、回滚和重装在停止旧实例前验证候选内核。托管模式中切档案只更换上下文，保留主连接。普通退出和切换连接模式均保留独立运行的网关。外接 Local 与 Remote 的版本和认证策略独立。详见 `docs/managed-runtime.md`。

### Gateway transport

唯一传输是 JSON-RPC over WebSocket（官方 `/api/ws`），与 Core 官方桌面端架构一致；SSE+POST 旧路径（P-009）已删。
`gateway-client.ts` 负责拨号和 1→15s 退避。桌面端与 Webapp 共用 `packages/gateway-client` 的会话引擎和持久化发件箱。每代连接独立协商、回放并执行 `session.resume`。唤醒、online、visibility 恢复时按 Core 策略探测 `gateway.ping`，原生连接已关闭或溢出时直接重连。桌面端使用 `TauriLinkSocket`。Rust 通过 `gateway-link-wake` 提示可读，前端调用 `gateway_link_poll` 按序拉取并确认处理进度。浏览器、LAN Webapp 和 Vite 浏览器开发环境使用 `BrowserWsTransport`。详见 `docs/gateway-connection-overhaul.md`。

## 不要做的事

- ❌ 不要在 `web/src/lib/transport.ts` 之外手写 fetch — auth header 注入在 transport 层
- ❌ 不要直接调 `gateway-client.ts` 的 raw socket — 走 `hooks/use-gateway.ts`
- ❌ 不要在 `web/src/routes/` 里塞业务逻辑 — 抽到 `hooks/` 或 `lib/`
- ❌ 不要在组件里写硬编码颜色 — 用 `packages/shared-ui/src/tokens/` 里的 CSS 变量

## 端口

- **9120**：浏览器开发和 E2E 可选用的外部 Dashboard 端口。托管模式按网关返回的地址连接
- **9545**：Vite dev server（`web/vite.config.ts` 默认值，strictPort；Windows 可能因 Hyper-V/WSL2 的“排除端口范围”屏蔽 9545 —— `run.py` 与 vite config 都会在启动时探测并自动回退到空闲端口，见 `docs/run-py-usage.md` 的 EACCES FAQ）

## Rust 测试约定

- **单元测试**：`#[cfg(test)] mod tests { ... }` 内嵌在源文件底部，可触及私有函数；新增 module 一定要带
- **集成测试**：跨模块或带 HTTP/FS mock 的测试放仓库根 `tests/` 目录，仅依赖 `pub` API；用 crate 名 `hermes_agent_cn` 引入
- **env 依赖测试**：必须 `#[serial_test::serial]`，否则会被并行测试污染
- **文件系统测试**：用 `tempfile::TempDir`，禁止写 `/tmp`、cwd 或固定路径
- **HTTP 测试**：用 `wiremock::MockServer`，禁止打真实网络
- **真实后端测试（opt-in）**：`tests/real_backend.rs` 是 wiremock 套件的真实后端版，默认跳过（无 `HERMES_REAL_BACKEND_URL` 且找不到 `../Hermes-CN-Core` 时静默通过），CI 保持封闭；配置 `HERMES_REAL_BACKEND_URL`（外部后端）或 `HERMES_CORE_DIR`（自动起 Core venv dashboard）后跑 `cargo test --test real_backend`
- **断言**：优先 `pretty_assertions::assert_eq` 拿更好的 diff
- **CI**（分层单槽门禁）：`web-test.yml`（PR/main 单作业 typecheck + 全量 workspace/脚本单测，main 同树跳过）、`rust-test.yml`（按 Rust/Tauri 路径触发，`cargo fmt --check` / `clippy -D warnings` / `cargo test`，main 同树跳过）、`rust-test-windows.yml`（Windows 相关路径触发）、`web-e2e.yml`（面向 `main` 的 PR 仅在打 `ci:e2e` 标签时运行，面向 `release/**` 或 `push: main` 自动运行单作业，若 `hermes/local-e2e` 已记录同树通过则 `main` 跳过）、`release-desktop.yml`（发布构建）
- **本地**：改完后跑 `cargo test --all-features`；运行 dashboard 相关测试不需要起 hermes 后端，全部走 mock
