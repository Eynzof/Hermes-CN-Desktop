---
name: desktop-release-preflight
description: Use BEFORE preparing or publishing any Hermes Agent CN Desktop release (new installer, version bump, GitHub Release, or publishing a new build to users). This is the release safety gate that prevents in-place overwrite-upgrade regressions for existing users. Covers the managed-runtime reconcile traps (silent kernel downgrade via bundled_runtime_tag, schemaVersion re-bootstrap, the load-bearing stable bundle identifier), the China-mirror "artifactUrl-before-signing" rule, signing / notarization / Authenticode gates, release notes source-of-truth validation, and shipping to a canary/QA channel first. Complements desktop-release-sync-landing for stable/public releases only — run this one FIRST.
---

# Desktop Release Preflight（发版前预检）

## Overview

用户升级桌面端时，既可能走应用内自更新，也可能下载新安装包直接覆盖安装。覆盖升级**默认是安全的**——用户的内核 runtime 树和所有设置都在 app-data、不在安装目录，覆盖装不动它们；启动时 `install_bundled_runtime_if_needed` 自动 reconcile。**但有两个坑会在不经意间伤到老用户，必须每次发版主动防。** 本技能就是发版前的安全闸门；只有 stable 正式公开版本才在本技能之后执行 `desktop-release-sync-landing`。

完整设计见 `docs/hot-update.md`（§9 安全模型、§7.2 产物与签名、§5 下载源配置/渠道）。

## 为什么覆盖升级默认安全（一句话原理）

| 内容 | 位置 | 覆盖安装时 |
|---|---|---|
| 外壳二进制 + 内嵌 `web/dist` + 安装器资源 | 安装目录（Win `%LOCALAPPDATA%`、mac `/Applications`） | 被替换（预期） |
| 已装内核 runtime 树 `versions/<v>/` + `current.json` | `<data_dir>/cn.org.hermesagent.desktop/runtime/`（`src/process/runtime.rs:283-287`） | **保留**，跨升级不变 |
| 配置 / profiles / 会话 / `.env` / `HERMES_HOME` | app-data | **保留** |

前提：bundle identifier `cn.org.hermesagent.desktop` 自首个提交起稳定（`tauri.conf.json:5` 与 `runtime.rs:287` 一致，`v0.3.2` 标签同值）。**改 identifier = 全网用户 runtime 树 + 设置失联**。

启动时 reconcile（`runtime.rs:1479-1619`）：老 `current.json` 与"新安装包内置 runtime 版本"比对 —— 相等只刷新随附资源（`runtime.rs:1574`）；不等就验签 + 原子换入 + 写回滚指针。

## 发版前必过 checklist（按顺序逐条勾）

> 任何一条不满足，**停下来**，不要发 stable。
>
> **审批红线**：编码代理可准备并验证发版输入、发布说明与产物清单，但正式 `publish` / `promote`、生产热更新放量及官网 `latest.json` 切换须经人明确确认（见 `AGENTS.md` 与 `docs/agents/git-workflow.md`）。

1. ☑️ **identifier 没改**：`grep identifier tauri.conf.json` 仍是 `cn.org.hermesagent.desktop`。永不更改。
2. ☑️ **`bundled_runtime_tag` 锁到 ≥ 线上 stable 最高 runtime，且是明确版本（不是 `latest`）**。这是**防内核静默降级**的关键（见下"坑 1"）。
   - 查线上最新 runtime：`gh release list -R Eynzof/Hermes-CN-Core --limit 10`（生产内核基于 `release/v1.0-stable` 发布 `runtime-v1.0.3-cn.*`）。
   - 触发 `release-desktop.yml` 时通过 `workflow_dispatch` 显式传入 `bundled_runtime_tag=<目标标签>`，或先在 PR 中同步更新 `.github/workflows/release-desktop.yml` 与 `web-e2e.yml` 的默认 runtime 引脚。
3. ☑️ **本次不 bump `MANIFEST_SCHEMA_VERSION`**（保持 `src/process/runtime.rs` 的 `2`）。schema→3（强升门改造）单独排期（见"坑 2"）。
4. ☑️ **macOS 走完公证/装订**（`release-desktop.yml` 默认开启）。未公证会被 Gatekeeper 拦。
5. ☑️ **Windows 现状未签名**（无 Authenticode）→ 覆盖装会触发 SmartScreen。发版说明里明确告知用户点"仍要运行"，或本次补 Authenticode（见 `docs/hot-update.md` §9）。
6. ☑️ **版本号同步**：改根 `package.json` `"version"` 后 `pnpm run version:sync`，`pnpm version:check` 通过（若升级 Core `pyproject.toml` 版本，同步更新 `web/src/lib/build-info.ts` 的 `EXPECTED_BACKEND_VERSION`）。
7. ☑️ **正式版发布说明入库并过闸门**：正式版必须在仓库 `docs/release/notes/vX.Y.Z.md` 维护面向用户的中文更新说明（包含"安装前先退出正在运行的桌面端"与 Windows SmartScreen 提示）。可用 `pnpm release:notes:draft -- --tag vX.Y.Z` 基于提交历史起草并润色，提交前运行 `pnpm release:notes:check -- --tag vX.Y.Z --channel stable` 校验通过；`release-desktop.yml` 的 `preflight` 与 `publish` 阶段均会强拦缺稿或占位文案，并自动同步到 GitHub Release、CNB 公开 Release 与应用内更新弹窗。
8. ☑️ **国内加速链路核对**：桌面端 `publish` 会自动把产物镜像到 `cnb.cool/hermesagent-cn/Hermes-CN-Desktop`（`hot-update-download.hermesagent.org.cn` 对二进制大包返回 `302` 跳转 CNB 并在缺失时自动回退 GitHub）；若 `publish` 日志提示 CNB 同步失败，用 `sync-release-to-cnb.yml` 补同步后再推官网。
9. ☑️ **先发 QA / canary 验证**，确认 reconcile 与升级行为正常后再放 stable。
10. ☑️ stable 正式公开版本发完后转 `desktop-release-sync-landing`：同步 `Hermes-Agent-CN-Community/hermes-agent-cn-desktop-landing` 官网版本与 `https://desktop.hermesagent.org.cn/latest.json`。RC / beta / alpha / canary 等预发布或内测版本禁止修改官网。

## 两个必须主动防的坑（深入）

### 坑 1 — 内核被静默降级（最常见、最隐蔽）

reconcile 只判**相等**（`runtime.rs:1574` 仅 `current.runtime_version == manifest.runtime_version`），**没有"当前已是更新版本则跳过"的保护**。若某 0.3.2 用户已通过热更把内核更新到**高于本次内置版本**的 runtime，覆盖新外壳后启动会把内核**降级回内置版本**（可一键回滚，但用户无感、属意外）。

- **触发条件**：`bundled_runtime_tag`（默认锁死在 release workflow 中的明确 runtime tag）落后于线上 stable 渠道已发布的 runtime。
- **规避**：checklist #2 —— 发版时把 `bundled_runtime_tag` 设为 ≥ 当前 stable 最高 runtime。
- **根因修复（排期项，非本次）**：给 bundled 安装路径加 semver 守卫"当前 ≥ 内置则不降级"，与 `docs/hot-update.md` §9 的 semver 防降级配套（注意那是自动更新路径，bundled 路径需单独加）。

### 坑 2 — bump schemaVersion = 全员重新 bootstrap

`read_current_record`（`runtime.rs:487-507`）在 `record.schema_version != MANIFEST_SCHEMA_VERSION` 时**直接返回 `None`**（`runtime.rs:494-496`，是丢弃不是迁移）。一旦把常量从 `2` 升到 `3`，**所有 0.3.2 用户的 `current.json`(schema 2) 立即失效 → 当作没装过 → 重新 bootstrap 内置 runtime**，丢失其已热更的版本与回滚历史（离线、快，但非无感）。

- **规避**：checklist #3 —— 紧急/常规发版保持 schema 2。
- **真要升 schema 时**：先给 `read_current_record` 加 v2→v3 迁移（把旧字段补齐后改写），再 bump 常量；分两个版本发，先发"能读旧 schema"的客户端。

## 国内镜像 / 自建分发相关的发版动作

若本次发版要让国内客户端从自建国内服务器下载（见 `docs/hot-update.md` §7.2、§4）：

- **内核 / UI 的 `artifactUrl` 必须在签名前定死为国内 https 地址**——它是 ed25519 签名载荷字段 #9（`runtime.rs:1098`；Core `sign_runtime_manifest.py` 的 `_PAYLOAD_FIELDS`），**签名后改 URL 必然验签失败**。注入点在 Core `release-runtime.yml:383`（构造 `URL=` 的那行，在调用 signer 之前）。**绝不可签名后用 sed 改 JSON。**
- manifest 的 base URL **不在签名内**，客户端可用 `HERMES_RUNTIME_UPDATE_BASE_URL` / `_MANIFEST_URL` 运行时覆盖，或编译期 bake `*_DEFAULT`，或改 `runtime.rs:523-524` 的 fallback（当前仍指 github.com，**未配置 env/bake 时会静默走 GitHub**）。
- 同一份签名 manifest 只能指一个 zip URL；GitHub 仅作冗余双上传，不追求自动 failover（客户端无镜像回退列表）。

## 构建位置决策（cnb.cool vs GitHub Actions）

详见 `docs/hot-update.md` §7.2。要点：**核心热更不需要写应用后端**；[cnb.cool](https://docs.cnb.cool/zh/) 公共构建节点**只有 Linux（amd64/arm64）**，没有公共 macOS/Windows runner（仅企业版接自有物理机）。因 PyInstaller/Tauri 不能跨平台编译、macOS 需公证、Windows 需 Authenticode，**默认混合**：

| 组件 | 构建位置 | 说明 |
|---|---|---|
| UI 包 / 内核 Linux 产物 | ✅ cnb.cool（Linux，自动拉代码编译） | `vite build`/PyInstaller-Linux 与 OS 无关 |
| 内核 Windows/macOS、外壳 .exe/.dmg | GitHub Actions（已有公证链） | 原生构建 + 公证/签名 |

Ed25519 私钥放执行签名的那个平台 secret，**永不上分发服务器**；推荐把"签名+发布"收敛到单一流水线避免私钥多副本。

## 灰度优先（canary）

发 stable 前，先把同一批产物发到 **canary 渠道**（独立路径 `canary-<platform>-<arch>.json`、**同一密钥**签名，stable 用户永不可见），让开发团队设备覆盖装一遍，确认：① reconcile 不误降级、② 启动正常、③（若含 UI 热更）UI 通道正常。机制见 `docs/hot-update.md` §5（`update-config.json` 的 channel）。

## 相关技能 / 文档

- stable/正式公开版本同步 landing `latest.json`：`.codex/skills/desktop-release-sync-landing/SKILL.md`（本技能之后执行）。RC / beta / alpha / canary 等预发布或内测版本不要执行该同步。
- 双仓库启动/打包态补验：`.codex/skills/desktop-dual-repo-test/SKILL.md`。
- 完整热更新方案（含使用/验证）：`docs/hot-update.md`。
