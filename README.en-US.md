# Hermes Agent CN Desktop

[简体中文](./README.md) · English

[![web-test](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/web-test.yml/badge.svg)](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/web-test.yml)
[![rust-test](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/rust-test.yml/badge.svg)](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/rust-test.yml)
[![release-desktop](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/release-desktop.yml/badge.svg?event=push)](https://github.com/Eynzof/Hermes-CN-Desktop/actions/workflows/release-desktop.yml)
[![License: PolyForm NC 1.0.0](https://img.shields.io/badge/License-PolyForm%20NC%201.0.0-orange.svg)](./LICENSE)
[![Hermes Agent 中文社区](https://img.shields.io/badge/Hermes%20Agent-%E4%B8%AD%E6%96%87%E7%A4%BE%E5%8C%BA-7c3aed)](https://hermesagent.org.cn)

Hermes Agent CN Desktop is a desktop client from the Hermes Agent Chinese community with native support for Windows, macOS, and Linux x64. Built with [Tauri v2](https://v2.tauri.app/), Rust, React, and TypeScript, it bundles the Chinese community core [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core) and the local long-term memory engine [WanderMemory](https://github.com/Eynzof/Wander-Memory).

Official site and downloads: [desktop.hermesagent.org.cn](https://desktop.hermesagent.org.cn). The desktop app is part of the [Hermes Agent Chinese Community](https://hermesagent.org.cn) ecosystem, where the main site links to Chinese docs, practice guides, community entry points, and more ecosystem projects.

> Current release: `v1.1.1` (bundling `runtime-v1.0.3-cn.19` and built-in `WanderMemory v0.2.1`). See [v1.1.1 release notes](./docs/release/notes/v1.1.1.md).

## ❤️ Sponsor

<table>
<tr>
<td width="180"><a href="https://www.packyapi.com/register?aff=3lj3"><img src="./docs/assets/packyapi.svg" alt="PackyAPI" width="150"></a></td>
<td>Thanks to PackyAPI for sponsoring this project! Strong models such as Claude, GPT and Gemini at up to 96% off, directly reachable from mainland China with no proxy or overseas card needed. One key connects Hermes Agent and other popular agents. The desktop app ships a built-in PackyCode preset: paste your API key and go. Sign up via <a href="https://www.packyapi.com/register?aff=3lj3">this link</a>.</td>
</tr>
</table>

## Hermes Agent Chinese Community

Hermes Agent CN Desktop is maintained by the Hermes Agent Chinese Community. Visit the [community homepage](https://hermesagent.org.cn) for project updates, read the [Chinese docs](https://hermesagent.org.cn/docs), explore [practice guides](https://hermesagent.org.cn/practice-guides), or use the [community hub](https://hermesagent.org.cn/community) to find more discussion channels.

Scan the QR code below to join the Hermes Agent Chinese Community WeChat group. If the QR code expires, open the [latest WeChat group entry](https://hermesagent.org.cn/qr-entrance).

[<img src="./docs/assets/community/wechat-qr.png" alt="Hermes Agent Chinese Community WeChat group QR code" width="260">](https://hermesagent.org.cn/qr-entrance)

## Demo

### Prototype preview

Browse the high-fidelity UI prototype gallery at [hermes-cn-ui-prototypes-sans.vercel.app](https://hermes-cn-ui-prototypes-sans.vercel.app/).

### Demo video

Click the preview image below, or open the [MP4 demo](./docs/assets/demo/hermes-agent-cn-desktop-demo.mp4) directly. README renderers do not consistently support local video embeds, so the preview links to the video file instead.

[<img src="./docs/assets/demo/screenshots/workbench-light.png" alt="Hermes Agent CN Desktop demo video preview" width="100%">](./docs/assets/demo/hermes-agent-cn-desktop-demo.mp4)

### Screenshots

Captured from Desktop `v1.1.1` (bundling `runtime-v1.0.3-cn.19` and `WanderMemory v0.2.1`), showcasing the three-zone navigation rail in light and dark themes, Personal Memory Observatory (`WanderMemory`), unified artifact previewer, lightweight Git diff & delivery panel, embedded CLI terminal, cross-profile artifacts gallery, Computer Use, Feishu & Telegram onboarding, multi-agent group chat, native Kanban, agent roster, capability overview, unified desktop+core software updates, LaTeX/Markdown rendering, usage analytics, system health, and background gateway services.

| Workbench, dark theme | Workbench, light theme |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/workbench-dark.png" alt="Hermes Agent CN Desktop workspace in dark theme" width="100%"> | <img src="./docs/assets/demo/screenshots/workbench-light.png" alt="Hermes Agent CN Desktop workspace in light theme" width="100%"> |

| Personal Memory Observatory (WanderMemory) | Chat & Unified Artifact Previewer |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/wander-memory.png" alt="Personal Memory Observatory WanderMemory interactive star map" width="100%"> | <img src="./docs/assets/demo/screenshots/chat-response.png" alt="Chat workflow with unified artifact previewer" width="100%"> |

| Lightweight Git Changes & Safe Delivery | Embedded CLI Terminal |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/git-changes.png" alt="Lightweight Git diff review and commit panel" width="100%"> | <img src="./docs/assets/demo/screenshots/console.png" alt="Embedded CLI terminal and command drawer" width="100%"> |

| Artifacts Gallery | Computer Use |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/artifacts.png" alt="Cross-profile artifacts thumbnail gallery" width="100%"> | <img src="./docs/assets/demo/screenshots/computer-use.png" alt="Computer Use driver and permissions setup" width="100%"> |

| Multi-Agent Group Chat | Native Kanban Board |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/group-chat.png" alt="Multi-Agent Group Chat" width="100%"> | <img src="./docs/assets/demo/screenshots/kanban.png" alt="Native Kanban Board" width="100%"> |

| Bot Mode & Agent Roster | Unified Software Updates |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/bots.png" alt="Bot Mode and multi-agent roster" width="100%"> | <img src="./docs/assets/demo/screenshots/software-updates.png" alt="Unified Desktop and Core Software Updates panel" width="100%"> |

| Feishu Integration | Telegram Integration |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/feishu.png" alt="Feishu platform integration setup" width="100%"> | <img src="./docs/assets/demo/screenshots/telegram.png" alt="Telegram platform integration setup" width="100%"> |

| LaTeX and Markdown rendering | Conversation history |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/latex.png" alt="LaTeX and Markdown rendering" width="100%"> | <img src="./docs/assets/demo/screenshots/chat-history.png" alt="Conversation history page" width="100%"> |

| Capability Overview | Model Provider Setup |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/config.png" alt="Capability overview page" width="100%"> | <img src="./docs/assets/demo/screenshots/model-provider-setup.png" alt="Model provider setup page" width="100%"> |

| Memory Management | Built-in Skills |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/memory-panel.png" alt="Memory management page" width="100%"> | <img src="./docs/assets/demo/screenshots/skills-library.png" alt="Built-in Skills management page" width="100%"> |

| Usage Analytics | System Health Check |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/stats.png" alt="Usage statistics and charts" width="100%"> | <img src="./docs/assets/demo/screenshots/health.png" alt="System health check panel" width="100%"> |

| Background Services & Gateway | Runtime Logs |
| --- | --- |
| <img src="./docs/assets/demo/screenshots/runtime.png" alt="Background services and persistent gateway" width="100%"> | <img src="./docs/assets/demo/screenshots/log.png" alt="Runtime log viewer page" width="100%"> |

## Why this project exists

Hermes Agent already provides a local Dashboard. This repository focuses on the desktop experience around that Dashboard: native windows, local process management, file dialogs, managed runtime installation, runtime diagnostics, and a safer production transport layer for REST traffic plus a WS relay fallback.

This repository is the desktop shell. The agent runtime and Dashboard source live in [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core).

## Highlights

- **One-click setup across 4 platforms**: native installers and portable builds for Windows x64, macOS 14+ (Apple Silicon & Intel, Apple notarized), and Linux x64 (`.deb` / `.AppImage`), powered by Tauri v2 system WebView without bundling Chromium.
- **Built-in Personal Memory Observatory (`WanderMemory v0.2.1`)**: ships with the local zero-VRAM structured memory engine [WanderMemory](https://github.com/Eynzof/Wander-Memory) ([overview](https://hermesagent.org.cn/wander-memory)), featuring an interactive star-map canvas, fact evolution & conflict resolution, timeline playback, offline privacy-safe memory plates, and in-chat recall pills.
- **Bot Mode, Multi-Profile Isolation & Messaging Platforms**: isolated multi-profile agents with per-profile session drilldown, customizable avatars, persistent background gateway, and guided setup for Feishu, WeChat, WeCom, DingTalk, QQ Bot, and Telegram.
- **Multi-Agent Group Chat, Swarm/Zerg & Native Kanban**: multi-role group chats with `@` handoffs, Swarm/Zerg orchestration and subagent continuation, `/goal` & `/loop` automation, and a native Kanban board with automatic agent claiming.
- **Computer Use, Global Proxy, Embedded Terminal & Unified Previewer**: one-click `cua-driver` computer use via domestic mirrors, stack-aware global network proxy, unified CLI & right-rail terminal, lightweight workspace Git diff/commit panel, unified image/artifact previewer, automatic HEIC/HEIF conversion, cold-start progress & offline PE rescue mode, and mobile LAN web drawer layout.
- **Bundled `1.0.3-cn.19` community core**: ships `Hermes-CN-Core` (`runtime-v1.0.3-cn.19`) with prompt-cache tool-surface freezing, convergence gates, signed Chinese community skills registry, single-step desktop+core updates with Ed25519 verification, and CNB mirror acceleration.
- **Agent-first UI**: turn-merged streaming chat, attachments, MCP tools, skills, memory, profiles, scheduled tasks with result notifications, favorite models, LaTeX/Mermaid rendering, `/analytics` usage views, and runtime health panels.
- **Chinese model and platform ecosystem**: support for major cloud model providers (including Volcengine Ark) plus local deployments such as Ollama, vLLM, LM Studio, and llama.cpp; see the [Hermes Agent Chinese Community](https://hermesagent.org.cn) for more Chinese ecosystem content.
- **Gateway connections and background operation**. Rust proxies REST and uploads and connects to `/api/ws`. Switching profiles keeps the connection open. Quitting the desktop or changing connection mode leaves the managed gateway running. Stop, restart and update actions coordinate a controlled shutdown.

## Download

Installers are available from the [desktop website](https://desktop.hermesagent.org.cn) and are also published on the [GitHub Releases](https://github.com/Eynzof/Hermes-CN-Desktop/releases) page.

The current release (`v1.1.1`) includes all 4 platforms:

- macOS Apple Silicon (notarized): `Hermes_Agent_CN_Desktop_1.1.1_aarch64.dmg` / `Hermes.Agent.CN.Desktop_1.1.1_aarch64-macos-portable.zip`
- macOS Intel (notarized): `Hermes_Agent_CN_Desktop_1.1.1_x64.dmg` / `Hermes.Agent.CN.Desktop_1.1.1_x64-macos-portable.zip`
- Windows x64: `Hermes_Agent_CN_Desktop_1.1.1_x64-setup.exe` / `Hermes.Agent.CN.Desktop_1.1.1_x64-windows-portable.zip`
- Linux x64: `Hermes_Agent_CN_Desktop_1.1.1_amd64.deb` / `Hermes_Agent_CN_Desktop_1.1.1_amd64.AppImage`

All four platform packages ship with `Hermes-CN-Core` (`runtime-v1.0.3-cn.19`) and `WanderMemory v0.2.1` pre-bundled for out-of-the-box setup.

## Requirements for development

- [Rust](https://rustup.rs/) stable
- [Node.js](https://nodejs.org/) 20+
- [pnpm](https://pnpm.io/) 9+
- [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core) or an installed Hermes CLI for local Dashboard development

macOS also needs Xcode Command Line Tools:

```bash
xcode-select --install
```

## Quick start

Install dependencies:

```bash
pnpm install
```

Place [Hermes-CN-Core](https://github.com/Eynzof/Hermes-CN-Core) next to this checkout. The development command installs the local Core and starts Vite. Managed releases require `runtime-v1.0.3-cn.15` or later. Source builds must also support managed lifecycle v1.

```bash
pnpm tauri:dev
```

## Build

```bash
# Production build for the current platform
pnpm tauri:build

# Debug build with debug symbols
pnpm tauri:build:debug
```

Build artifacts are written under `target/release/bundle/` or `target/debug/bundle/`.

## Repository layout

```text
├── src/                    Rust backend: Tauri commands, process management, runtime management
├── web/                    React frontend: Vite, TanStack Query, Jotai
├── packages/
│   ├── gateway-client/     WebSocket and gateway client transport
│   ├── icons/              Unified dual-tone SVG icon library
│   ├── protocol/           Zod schemas, API contracts, IPC types
│   ├── shared-ui/          Design tokens and shared UI components
│   └── wiki-ui/            WanderMemory star-map observatory UI
├── static/                 Staged dashboard, runtime, and bundled skills for packaging
├── scripts/                Local development, runtime staging, and release staging scripts
├── .github/workflows/      CI and desktop release workflows
├── Cargo.toml              Rust crate configuration
├── tauri.conf.json         Tauri window, security, and bundle configuration
└── package.json            pnpm workspace root
```

## Common commands

| Command | Description |
| --- | --- |
| `pnpm web:dev` | Start the Vite dev server on port `9545` |
| `cargo run` | Compile and launch the Tauri desktop window |
| `pnpm typecheck` | Run TypeScript checks across the workspace |
| `pnpm test:unit` | Run Vitest unit tests |
| `cargo check` | Run Rust compile checks |
| `cargo test --all-features` | Run Rust tests |
| `pnpm tauri:build` | Build production desktop bundles |

## Quality gates

Before opening a pull request, please run the relevant checks:

```bash
pnpm typecheck
pnpm test:unit
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo test --all-features --no-fail-fast
```

CI runs separate frontend and Rust workflows on `main` and pull requests targeting `main`.

## Release process

Releases use SemVer tags:

```text
v0.1.0-alpha.1
v0.1.0-beta.1
v0.1.0
v0.1.1
```

Pushing a `v*` tag triggers `.github/workflows/release-desktop.yml`, which builds and uploads desktop installers to GitHub Releases. Alpha, beta, and release-candidate tags are marked as GitHub pre-releases.

## Roadmap

The short-term roadmap is focused on:

- hardening the managed runtime installation and update path;
- improving first-run onboarding and provider setup;
- expanding diagnostics for Dashboard, gateway, MCP, skills, and model configuration;
- polishing macOS and Windows packaging behavior;
- documenting the desktop/runtime boundary for contributors.

## Star History

<a href="https://www.star-history.com/?type=date&repos=Eynzof%2FHermes-CN-Desktop">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=Eynzof/Hermes-CN-Desktop&type=date&theme=dark&legend=top-left&sealed_token=1yWT1YhOm_nQRCzqz4de_7wD5ywAiitmzgl3f_7gbSrJ0IMKbRxWPWKm1b5tColqNfKlW-bbWgi_ie7K7W9Q5XkQZm-qZBxDh5PykgvrQMP1Fx9wQYhSBKEyDwxGbi_DsogupN-z_1_Hwt2tZJC8dkq1l4fEH_U8onywopylj5X6qGAwwVBXnT9MTBHP" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=Eynzof/Hermes-CN-Desktop&type=date&legend=top-left&sealed_token=1yWT1YhOm_nQRCzqz4de_7wD5ywAiitmzgl3f_7gbSrJ0IMKbRxWPWKm1b5tColqNfKlW-bbWgi_ie7K7W9Q5XkQZm-qZBxDh5PykgvrQMP1Fx9wQYhSBKEyDwxGbi_DsogupN-z_1_Hwt2tZJC8dkq1l4fEH_U8onywopylj5X6qGAwwVBXnT9MTBHP" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=Eynzof/Hermes-CN-Desktop&type=date&legend=top-left&sealed_token=1yWT1YhOm_nQRCzqz4de_7wD5ywAiitmzgl3f_7gbSrJ0IMKbRxWPWKm1b5tColqNfKlW-bbWgi_ie7K7W9Q5XkQZm-qZBxDh5PykgvrQMP1Fx9wQYhSBKEyDwxGbi_DsogupN-z_1_Hwt2tZJC8dkq1l4fEH_U8onywopylj5X6qGAwwVBXnT9MTBHP" />
 </picture>
</a>

## Contributing

Issues and pull requests are welcome. Please read [CONTRIBUTING.md](./CONTRIBUTING.md) before contributing. To learn more about the Chinese community, docs, and practice guides first, visit the [Hermes Agent Chinese Community](https://hermesagent.org.cn), [Chinese docs](https://hermesagent.org.cn/docs), and [practice guides](https://hermesagent.org.cn/practice-guides).

For security-sensitive reports, please follow [SECURITY.md](./SECURITY.md) instead of opening a public issue.

## License

Noncommercial use of this project is licensed under the [PolyForm Noncommercial License 1.0.0](./LICENSE). Commercial use, commercial distribution, commercial integration, hosted resale, or use as part of a commercial product or service requires a separate commercial license from Qingdao Wanderminds Network Technology Co., Ltd.; contact lijiale@wanderminds.cn for authorization.
