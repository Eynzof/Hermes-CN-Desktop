# Claude 工作指引

## 项目概述

Hermes Agent CN 桌面端 — 用 Tauri v2 + React 构建的独立桌面应用，替代原 Electron 壳。
对接后端是 [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core) 的统一网关。托管发布版最低为 `runtime-v1.0.3-cn.15`，且必须通过生命周期 v1 和能力探测。网关在本机动态分配端口，桌面端通过控制通道取得地址。bundle identifier 固定为 `cn.org.hermesagent.desktop`（升级安全承重标识，勿改）。版本号以 `package.json` 为唯一真相（勿在本文件硬编码版本号），由 `pnpm version:sync` 传播到 `tauri.conf.json` / `Cargo.toml` / `Cargo.lock` / 各 workspace `package.json` / README，`pnpm version:check` 校验。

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
│   │       preview/environment/file_dialogs/restart/ui_store/yolo/devtools/mod.rs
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

后端源码在同级的 `../Hermes-CN-Core`（`pnpm tauri:dev` 默认从这里安装 managed runtime，可用 `--source` 覆盖）。查：
- REST 路由：`hermes_cli/web_server.py`
- Gateway 事件：`tui_gateway/server.py`
- 上游 Web 实现：`web/src/lib/api.ts`、`gatewayClient.ts`

## 开发流程

### Git 操作边界（铁律）

编码代理**绝不自动执行**任何 Git 写操作：不 `git commit` / `git push` / `git pull` / `git fetch` / `git checkout`、不创建 `git worktree` / 分支、不开 PR、不打 tag、不发布 Release、不同步 landing 仓库。

所有仓库同步、分支 / worktree 隔离、commit、push、PR、tag、Release 与 Landing 同步均由**人**执行（或由 CI/CD 流水线触发）。代理只做只读检查（`git status` / `git diff` / `git log` / `git rev-parse`）用于验证与报告。

完整的人工 Git 工作流（双仓同步 + worktree 预检、收尾 commit → push → PR、Commit 风格、发版 tag 与 Landing 同步）见 `docs/agents/git-workflow.md`。

### 开发前准备

- 确认当前工作目录位于**人已准备好**的仓库状态（已同步、已开好分支 / worktree）；不要自己 `git checkout` 切分支或同步远端。
- 需求同时横跨 Desktop 与 Core 时，人会用独立 worktree 隔离两仓改动；代理不要自己创建 / 操作 worktree。
- 若发现工作区状态异常（脏树、分支不对、落后远端），**报告给人处理**，不要自行 commit / stash / reset / pull。

### 仓库技能

双仓库（Desktop + Core）最新分支启动、dev 冒烟或打包态补验，必须参考：
`.codex/skills/desktop-dual-repo-test/SKILL.md`。

发版、版本号更新、安装包发布或 GitHub Release 相关任务必须参考仓库内技能。**发版前先过**发版前预检（覆盖升级安全性：防内核静默降级 / 防 schema 重置 / identifier 不变 / 公证签名 / 国内镜像 / 先发 canary）：
`.codex/skills/desktop-release-preflight/SKILL.md`；
随后再做版本同步与官网清单：
`.codex/skills/desktop-release-sync-landing/SKILL.md`。
只要桌面端公开版本发生变化，就必须同步处理 `Eynzof/hermes-agent-cn-desktop-landing`，
更新官网版本与 `https://desktop.hermesagent.org.cn/latest.json` 清单；如果 release 资产尚未生成，
需要明确说明 Landing 同步被阻塞，不能把桌面端发版任务当作已经完整结束。**Landing 仓库的 commit / push / PR 由人执行**，代理只负责准备与核对内容、报告阻塞情况（见 `docs/agents/git-workflow.md` §5）。

### 启动顺序

一步起 Tauri dev（推荐）。`scripts/tauri-dev-managed.mjs` 会先把后端装进桌面 managed runtime 目录、禁用 PATH 上的全局 hermes，再启动 Tauri dev（自动加载 Vite devUrl 9545）：

```bash
pnpm tauri:dev                                 # 托管 runtime
pnpm tauri:dev -- --source ../Hermes-CN-Core   # 指定本地后端源码安装进 runtime
# pnpm tauri:dev:external 现已是 deprecated 别名：桌面端锁 managed runtime，它现在跑的就是和 tauri:dev 相同的 managed 路径
```

手动分步（调试 Rust 时用）：
```bash
pnpm runtime:install-local   # 先安装本地开发内核，已有可用运行时时可跳过
pnpm web:dev                 # 终端 2：Vite dev server（9545）
pnpm tauri:run               # 终端 3：cargo run
```

### 改完代码必做

```bash
pnpm typecheck        # license:check + version:check + 各 workspace typecheck
pnpm test:unit        # 全部 vitest 单元测试（~93 个测试文件，逐 workspace 串行 workspace-concurrency=1）
cargo check           # Rust 编译检查
```

### 打包

```bash
pnpm tauri:build           # Release：web build + cargo tauri build
pnpm tauri:build:debug     # Debug：带调试信息的 .app / .dmg

# 带内置 runtime / dashboard / skills / plugins 的发布包（先 stage 再打包）
pnpm tauri:build:bundled-windows         # NSIS
pnpm tauri:build:bundled-macos-arm64     # dmg (aarch64)
pnpm tauri:build:bundled-macos-intel     # dmg (x86_64)

# 免安装（portable）zip：在上面对应平台 bundled 构建之后追加打包（见 docs/portable-mode.md）
pnpm portable:package-windows            # Windows 上运行
pnpm portable:package-macos-arm64
pnpm portable:package-macos-intel
```

产物在 `target/release/bundle/` 或 `target/debug/bundle/`（portable zip 在 `target/portable/`）。`scripts/stage-bundled-runtime.mjs`、`stage-bundled-skills.mjs`、`stage-bundled-plugins.mjs`、`stage-dashboard-web-dist.mjs` 负责把后端 runtime、dashboard web dist、skills、plugins 拷进 `static/` 打包目录。portable 模式通过解压目录内的 `portable.marker` 把整棵数据树锚定到 `<解压目录>/data`（`src/process/runtime.rs`）。

## 架构约定

### 浏览器开发与 Tauri 桌面端

| | 浏览器开发 | Tauri 桌面端（开发和生产） |
|--|---------|---------|
| WebView 加载 | `http://localhost:9545`（Vite） | Vite 或打包的 `web/dist/` |
| REST API | Vite proxy → dashboard（同源） | Rust IPC 代理（`api_request` command） |
| 网关 WebSocket | `ws://localhost:9545/api/ws` → Vite proxy（`ws: true`） | Tauri 通过 Rust GatewayLink 连接官方 `/api/ws` |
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

唯一传输是 **JSON-RPC over WebSocket（官方 `/api/ws`）**，与官方桌面端（Core `apps/desktop`）
架构一致；SSE+POST 旧路径（P-009）已删除。`gateway-client.ts` 是协议层 + 重连编排
（1→15s 指数退避、唤醒/online/visibility 触发、重连后 `session.resume`；**对齐官方桌面端不主动发 synthetic ping**，半开连接靠 close/error + RPC 超时 + OS 唤醒兜底）。
桌面端使用 `TauriLinkSocket`。Rust 通过 `gateway-link-wake` 提示可读，前端调用 `gateway_link_poll` 按序拉取并确认处理进度。浏览器、LAN Webapp 和 Vite 浏览器开发环境使用 `BrowserWsTransport`。详见 `docs/gateway-connection-overhaul.md`。

## 不要做的事

- ❌ 不要在 `web/src/lib/transport.ts` 之外手写 fetch — auth header 注入在 transport 层
- ❌ 不要直接调 `gateway-client.ts` 的 raw socket — 走 `hooks/use-gateway.ts`
- ❌ 不要在 `web/src/routes/` 里塞业务逻辑 — 抽到 `hooks/` 或 `lib/`
- ❌ 不要在组件里写硬编码颜色 — 用 `packages/shared-ui/src/tokens/` 里的 CSS 变量
- ❌ **不要自动执行任何 Git 写操作**（commit / push / pull / checkout / worktree / 开 PR / 打 tag / 发 Release / 同步 landing）— 全部由人执行，见 `docs/agents/`

## 端口

- **9120**：浏览器开发和 E2E 可选用的外部 Dashboard 端口。托管模式按网关返回的地址连接
- **9545**：Vite dev server（`web/vite.config.ts` 写死，strictPort）

## Rust 测试约定

- **单元测试**：`#[cfg(test)] mod tests { ... }` 内嵌在源文件底部，可触及私有函数；新增 module 一定要带
- **集成测试**：跨模块或带 HTTP/FS mock 的测试放仓库根 `tests/` 目录，仅依赖 `pub` API；用 crate 名 `hermes_agent_cn` 引入
- **env 依赖测试**：必须 `#[serial_test::serial]`，否则会被并行测试污染
- **文件系统测试**：用 `tempfile::TempDir`，禁止写 `/tmp`、cwd 或固定路径
- **HTTP 测试**：用 `wiremock::MockServer`，禁止打真实网络
- **断言**：优先 `pretty_assertions::assert_eq` 拿更好的 diff
- **CI**（PR / push 到 main）：`rust-test.yml`（`cargo fmt --check`、`cargo clippy -D warnings`、`cargo test`）、`web-test.yml`（typecheck + vitest）、`web-e2e.yml`（Playwright E2E，checkout `Eynzof/Hermes-CN-Core` 真实后端 + fake model）；`release-desktop.yml` 负责发布构建
- **本地**：改完后跑 `cargo test --all-features`；运行 dashboard 相关测试不需要起 hermes 后端，全部走 mock
