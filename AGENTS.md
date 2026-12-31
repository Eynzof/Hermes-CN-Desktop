# Hermes CN Desktop — 协作与工程规范

本文件是 `Eynzof/Hermes-CN-Desktop` 面向所有编码代理（Codex / Claude / Gemini 等）与开发者的**唯一规范真源**；`CLAUDE.md` 仅作薄入口指针，不再维护独立副本。

## 项目概述

Hermes Agent CN 桌面端 — 用 Tauri v2 + React 构建的独立桌面应用。
对接后端是 [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core)（生产主分支 **`release/v1.0-stable`**，已设为 Core 默认分支）的统一网关。托管发布版要求生命周期 v1 与能力探测；网关在本机动态分配端口，桌面端通过控制通道取得地址。

- **升级承重标识（永不更改）**：bundle identifier 固定为 `cn.org.hermesagent.desktop`。
- **版本号唯一真相**：根 `package.json` 的 `"version"`（勿在文档里硬编码当前版本号）。改完后运行 `pnpm version:sync` 同步至 `tauri.conf.json` / `Cargo.toml` / `Cargo.lock` / 各 workspace `package.json`，并由 `pnpm version:check` 校验。

## 项目结构

```
Hermes-CN-Desktop/
├── src/                    Rust Tauri 后端（crate lib 名 hermes_agent_cn）
│   ├── main.rs               二进制入口，传入 Tauri 上下文和默认构建器
│   ├── app.rs / app/startup.rs 共用启动流程、平台窗口、命令注册与系统托盘
│   ├── lib.rs / state.rs     库入口 + AppState（Mutex<AppStateInner>）
│   ├── gateway_link.rs       桌面端 /api/ws 连接、有界队列与轮询确认
│   ├── gateway_telemetry.rs  状态轮询、唤醒、消息平台配置同步
│   ├── commands/             #[tauri::command] 实现（api_proxy / gateway / runtime_manager / desktop_update / profiles / im_onboarding 等）
│   └── process/              managed_gateway / lifecycle / gateway_control / ws_dialer / dashboard / runtime / ui_update
├── web/                    React 前端（Vite + TanStack Query + Jotai）
│   ├── src/lib/              tauri-bridge.ts / runtime.ts / transport.ts / gateway-client.ts / gateway-transport.ts / build-info.ts
│   └── vite.config.ts
├── packages/
│   ├── gateway-client/       共享会话引擎、Core 协议、回放与持久化发件箱
│   ├── protocol/             Zod schemas、IPC 类型、会话日志解析
│   └── shared-ui/            设计 token（tokens/*.css）、components/composites/hooks
├── e2e/                    Playwright E2E（真实 web → 真实 Core 后端 → 本地 fake model）
├── tests/                  Rust 集成测试 + Node CI/发布契约测试
├── scripts/                本地验证、构建 stage、发布说明、热更控制与 CNB 镜像同步脚本
├── docs/release/notes/     正式版中文发布说明单点真源（vX.Y.Z.md）
├── static/                 打包 stage 目标（bundled-runtime / -skills / -plugins / dashboard）
└── Cargo.toml / tauri.conf.json / pnpm-workspace.yaml / package.json
```

## 后端事实来源与版本同步

托管模式通过 Core 网关访问 REST 和 WebSocket。**不要凭参数名猜后端行为**。

后端源码在同级 `../Hermes-CN-Core`（生产分支 `release/v1.0-stable`；`pnpm tauri:dev` 默认从这里安装 dev-runtime，可用 `--source` 覆盖）。查：
- REST 路由：`hermes_cli/web_server.py` 与 `hermes_cli/web_routers/`
- Gateway 事件：`tui_gateway/server.py`

**后端版本同步**：桌面端启动时通过 `GET /api/version` 校验后端版本，期望值在 `web/src/lib/build-info.ts` 的 `EXPECTED_BACKEND_VERSION`。升级 Core `pyproject.toml` 版本时，**必须在同一次发版变更里同步更新 `EXPECTED_BACKEND_VERSION`**，否则启动时会弹版本不匹配对话框并强制退出。

## 开发与 Git 协作边界

- **分支与 worktree 隔离**：所有改动在独立任务分支 / `git worktree` 内完成，详细步骤见 `docs/agents/git-workflow.md`。需求横跨 Desktop 与 Core 时，两仓分别用独立 worktree（Desktop 基于 `origin/main`，Core 基于 `origin/release/v1.0-stable`）。
- **允许的常规流程**：完成改动与本地验证后，代理可在任务分支内执行 `commit` / `push` / 开 PR 并跟进 CI 检查；**若任务明确指定「只读评审」或「由人手工提交」，则只做只读 git 检查**。
- **硬红线**：严禁直接推送或强推 `main`；严禁破坏性重置或覆盖他人改动；严禁未经人确认自行执行正式发版（`publish`/`promote`）、修改生产热更新环境或变更官网 `latest.json`。

### 仓库技能

- 双仓库联合验证：`.codex/skills/desktop-dual-repo-test/SKILL.md`
- 正式发版必须按顺序执行：**先过** `.codex/skills/desktop-release-preflight/SKILL.md`，**再做** `.codex/skills/desktop-release-sync-landing/SKILL.md`。
- 只要 **stable 正式公开版本** 变化，必须同步 `Hermes-Agent-CN-Community/hermes-agent-cn-desktop-landing` 更新官网版本与 `https://desktop.hermesagent.org.cn/latest.json`（下载链接指向 CNB 公开 Release）；**RC / beta / alpha / canary 预发布版本禁止修改官网或让公开 `latest.json` 指向预发布版**。

## 启动、验证与打包

### 启动开发态

```bash
pnpm tauri:dev                                 # 一步起托管 runtime + Vite (9545) + Tauri dev
pnpm tauri:dev -- --source ../Hermes-CN-Core   # 指定本地 Core 源码
```

手动分步（调试 Rust 时）：`pnpm runtime:install-local` → `pnpm web:dev` → `pnpm tauri:run`。

### 改完代码必做（本地优先验证）

```bash
pnpm verify                                # Push 前：typecheck + 全量 vitest + 脚本测试；涉及 Rust 自动跑 fmt/clippy/nextest
pnpm verify:e2e                            # 涉及布局/壳层/协议改动必跑：本机 2 分片隔离 Playwright E2E
pnpm verify:merge                          # rebase origin/main + push 后运行并回写 hermes/local-e2e，使云端 E2E 秒退去重
pnpm verify -- --e2e-only --record-status  # 若已跑过 pnpm verify，push 后仅补跑 2 分片 E2E 并回写状态
```

单项命令：`pnpm typecheck`（含 8 项自定义静态守卫与各 workspace `tsc`）、`pnpm test:unit`、`cargo check`。本仓未安装 ESLint，勿调用 `eslint`。

### 打包

```bash
pnpm tauri:build                         # Release：web build + cargo tauri build
pnpm tauri:build:debug                   # Debug：带调试信息
pnpm tauri:build:bundled-{windows,macos-arm64,macos-intel}   # 带内置 runtime/dashboard/skills/plugins 的发布包
pnpm portable:package-{windows,macos-arm64,macos-intel}      # 免安装 portable zip（在对应 bundled 构建后追加）
```

产物在 `target/release/bundle/`（portable zip 在 `target/portable/`）。正式版发布说明维护在 `docs/release/notes/vX.Y.Z.md`，通过 `pnpm release:notes:draft` 起草、`pnpm release:notes:check` 校验。

## 架构约定

| 维度 | 浏览器开发 | Tauri 桌面端（开发和生产） |
|---|---|---|
| WebView 加载 | `http://localhost:9545`（Vite） | Vite 或打包 `web/dist/` |
| REST API | Vite proxy → dashboard（同源） | Rust IPC 代理（`api_request`） |
| Gateway 事件流 | WebSocket → `/api/ws` | Rust `GatewayLink` 连接 `/api/ws` |
| 鉴权 | Vite `/__hermes_token` | 托管模式一次性票据；外接 Local/Remote 用令牌或 OAuth |

- **前端兼容 shim**：`web/src/lib/tauri-bridge.ts` 挂载 `window.hermesDesktop`。
- **状态管理**：服务端数据用 TanStack Query，本地/实时流用 Jotai atom，Rust 用 `AppState`（`Mutex<AppStateInner>`）。
- **样式**：CSS Modules + `packages/shared-ui/src/tokens/*.css` 变量，不用 Tailwind，禁止硬编码颜色/圆角/字号。
- **托管网关与传输**：唯一传输是 JSON-RPC over WebSocket（`/api/ws`），详见 `docs/managed-runtime.md` 与 `docs/gateway-connection-overhaul.md`。

## 不要做的事

- ❌ 不要在 `web/src/lib/transport.ts` 之外手写 `fetch`（鉴权头注入统一在 transport 层）
- ❌ 不要直接调 `gateway-client.ts` 的 raw socket（走 `hooks/use-gateway.ts`）
- ❌ 不要在 `web/src/routes/` 里塞业务逻辑（抽到 `hooks/` 或 `lib/`）
- ❌ 不要在组件里写硬编码颜色（用 `packages/shared-ui/src/tokens/` CSS 变量）

## 文案与本地化红线

- **唯一术语与文案真源**：[`docs/copy/glossary.yaml`](docs/copy/glossary.yaml) 与 [`docs/copywriting-guide.md`](docs/copywriting-guide.md)。
- **面向终端用户**：禁止在用户可见文案中暴露研发黑话与内部实现（如 `PE 模式`、`受管内核`、`首版`、`壳更新`、`ui_store`、`分诊`、`执行进程`、`词元`、RPC 方法名或 `H2xx/P-xxx` 编号），也不要堆砌重复防御性免责长文。
- **报错必须分域且失败封闭为中文**：界面禁止直接渲染裸 `err.message` / `String(err)` 或后端 JSON 原文，系统原生通知永远不输出未翻译英文；技术原文统一收入折叠详情与调试日志。
- **跨平台快捷键与导航名**：禁止在界面硬编码 `⌘`（统一用 `web/src/lib/shortcut-keys.ts` 的 `modKey` / `formatShortcut`）；跨页引导路径与导航标题对齐 `web/src/lib/nav-labels.ts`（`NAV_LABELS` / `NAV_GUIDE`）。
- **静态门禁**：`pnpm run copy:check`（已并入 `pnpm typecheck`）强制校验禁用词、硬编码 `⌘`、原始报错直出、`HTTP` 状态正则与纯英文界面字面量棘轮；确有正当技术例外可加 `// copy-allow: <原因>`。

## 端口

- **9120**：外部 Dashboard 可选端口；托管模式按控制通道动态返回端口连接。
- **9545**：Vite dev server 默认端口（Windows 被系统保留时 `run.py` 与 Vite 配置会自动回退空闲端口）。

## Rust 测试与 CI 门禁

- **Rust 测试约定**：单元测试放模块底部 `#[cfg(test)]`；集成测试放根 `tests/`；env 依赖测试必须 `#[serial_test::serial]`；临时文件用 `tempfile::TempDir`；HTTP 用 `wiremock::MockServer`；断言优先 `pretty_assertions::assert_eq`；真后端测试 `tests/real_backend.rs` 为 opt-in。本地运行 `cargo test --all-features`。
- **GitHub Actions 分层门禁**：
  - `web-test.yml`（`main` 分支保护必过项 `web test & typecheck`）：3 个 Linux 并行分片跑 typecheck + 全量单测 + 脚本契约测试，`push: main` 同树秒退。
  - `web-e2e.yml`：面向 `main` 的 PR 在改动高危布局/壳层/E2E/gateway-client 路径或打 `ci:e2e` 标签时自动运行轻量核心冒烟（协议冒烟 + 5 条核心主链路，若精确 PR head 树已通过 `hermes/local-e2e` 则跳过）；`push: main` 同树去重后跑核心冒烟；`release/**` PR、打 `ci:e2e:full` 标签或手动触发默认跑全量 E2E。
  - `rust-test.yml` / `rust-test-windows.yml`：按 Rust/Tauri 路径触发（关闭测试调试符号 `DEBUG=0`，仅 `main` 写缓存）。
  - `qa-desktop-candidate.yml` / `release-desktop.yml` / `release-ui-update.yml` / `sync-release-to-cnb.yml`：QA 单平台出包、正式发版（含 CNB 公开 Release 自动同步与发布说明强门禁）与签名 UI 热更新。
