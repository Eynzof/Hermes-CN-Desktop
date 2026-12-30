---
name: desktop-release-preflight
description: Use BEFORE preparing or publishing any Hermes Agent CN Desktop release (new installer, version bump, GitHub Release, or publishing a new build to users). Safety gate preventing overwrite-upgrade regressions (stable bundle identifier, bundled_runtime_tag downgrade guard, schemaVersion preservation), enforcing macOS notarization, release notes source-of-truth validation, CNB mirror verification, and QA/canary verification before stable. Run this BEFORE desktop-release-sync-landing.
---

# Desktop Release Preflight（发版前预检）

## Overview

用户升级桌面端时，既可能走应用内自更新，也可能下载新安装包直接覆盖安装。覆盖升级**默认是安全的**——用户的内核 runtime 树和所有设置都在 app-data、不在安装目录；启动时 `install_bundled_runtime_if_needed` 自动 reconcile。**但有两个坑会在不经意间伤到老用户，必须每次发版主动防。** 本技能就是发版前的安全闸门；只有 stable 正式公开版本才在本技能之后执行 `desktop-release-sync-landing`。

完整设计见 `docs/hot-update.md`。

## 为什么覆盖升级默认安全

| 内容 | 位置 | 覆盖安装时 |
|---|---|---|
| 外壳二进制 + 内嵌 `web/dist` + 安装器资源 | 安装目录（Win `%LOCALAPPDATA%`、mac `/Applications`） | 被替换（预期） |
| 已装内核 runtime 树 `versions/<v>/` + `current.json` | `<data_dir>/cn.org.hermesagent.desktop/runtime/` | **保留**，跨升级不变 |
| 配置 / profiles / 会话 / `.env` / `HERMES_HOME` | app-data | **保留** |

前提：bundle identifier `cn.org.hermesagent.desktop` 永不更改（`tauri.conf.json` 与 `src/process/runtime.rs` 保持一致）。**改 identifier = 全网用户 runtime 树和设置失联**。

## 发版前必过 Checklist

> 任何一条不满足，**停下来**，不要发 stable。
>
> **审批红线**：编码代理可准备并验证发版输入、发布说明与产物清单，但正式 `publish` / `promote`、生产热更新放量及官网 `latest.json` 切换须经人明确确认（见 `AGENTS.md` 与 `docs/agents/git-workflow.md`）。

1. ☑️ **identifier 没改**：`tauri.conf.json` 的 `identifier` 仍是 `cn.org.hermesagent.desktop`。
2. ☑️ **`bundled_runtime_tag` 锁到 ≥ 线上最新 stable runtime，且是明确不可变 tag（禁止 `latest`）**。这是**防内核静默降级**的关键。
   - 查线上最新 runtime：`gh release list -R Eynzof/Hermes-CN-Core --limit 10`（基于 Core `release/v1.0-stable` 发布）。
   - 触发 `release-desktop.yml` 时显式传入 `bundled_runtime_tag=<目标标签>`，并按需同步更新 `.github/workflows/release-desktop.yml` 与 `web-e2e.yml` 的默认 runtime 引脚。
3. ☑️ **不 bump `MANIFEST_SCHEMA_VERSION`**（保持 `src/process/runtime.rs` 中的 `2`）。若未来升级到 schema 3，须先在 `read_current_record` 中实现 v2→v3 迁移并分两版灰度，否则老用户会被当作未安装并丢失回滚历史。
4. ☑️ **macOS 走完公证与装订**（`release-desktop.yml` 默认开启）。未公证会被 Gatekeeper 拦截。
5. ☑️ **Windows 签名状态明示**：在未接入 Authenticode 证书前，发版说明中须明确告知 Windows 用户 SmartScreen 提示及“仍要运行”步骤。
6. ☑️ **版本号与后端版本同步**：修改根 `package.json` `"version"` 后运行 `pnpm version:sync` 与 `pnpm version:check`；若同步升级了 Core `pyproject.toml` 版本号，必须在同一次变更里更新 `web/src/lib/build-info.ts` 的 `EXPECTED_BACKEND_VERSION`。
7. ☑️ **正式版发布说明入库并过闸门**：在 `docs/release/notes/vX.Y.Z.md` 维护面向用户的中文更新说明（用 `pnpm release:notes:draft -- --tag vX.Y.Z` 起草、`pnpm release:notes:check -- --tag vX.Y.Z --channel stable` 校验）；`release-desktop.yml` 在 `preflight` 和 `publish` 阶段均会强拦缺稿或占位文案，并同步到 GitHub Release、CNB 公开 Release 与应用内更新弹窗。
8. ☑️ **国内加速链路核对**：
   - 桌面端 `publish` 会自动将产物镜像至 CNB 公开 Release（`cnb.cool/hermesagent-cn/Hermes-CN-Desktop`），Core 发布后由 `sync-runtime-to-cnb.yml` 自动镜像至 `cnb.cool/hermesagent-cn/Hermes-CN-Core`。
   - `hot-update-download.hermesagent.org.cn` 对大体积二进制包自动探测 CNB 并返回 `302` 加速（`x-mirror-upstream: cnb`），缺失时自动回退 GitHub；JSON 元数据留在 Cloudflare 边缘缓存。
   - **签名边界**：Ed25519 签名载荷包含 `artifactUrl`（`sign_runtime_manifest.py` 的 `_PAYLOAD_FIELDS` / `src/process/runtime.rs`），因此签名后**绝不可用文本替换改写 manifest 里的 URL**；自有域名由 Worker 做 `302` 跳转而不破坏签名。
   - 若 `publish` 日志提示 CNB 同步失败，先通过 `sync-release-to-cnb.yml` 补同步并校验 HTTP 200/302 后再推官网。
9. ☑️ **先做 QA / canary 覆盖装验收**，确认 reconcile 不误降级、启动和基础对话正常后再放 stable。
10. ☑️ **仅限 stable 正式公开版**发完后执行 `.codex/skills/desktop-release-sync-landing/SKILL.md`；RC / beta / alpha / canary 等预发布版本严禁修改官网或让 `latest.json` 指向预发布版。

## 两个必须主动防的坑

- **坑 1 — 内核被静默降级**：`install_bundled_runtime_if_needed` 仅判断当前已装版本是否等于内置版本，若 `bundled_runtime_tag` 落后于线上已发 runtime，覆盖安装会把已升级用户的内核静默降回旧版。规避方式是严格落实 Checklist #2。
- **坑 2 — bump `MANIFEST_SCHEMA_VERSION` 触发全员重装**：`read_current_record` 遇到不匹配的 `schema_version` 会直接返回 `None` 并触发重新 bootstrap。规避方式是常规发版严禁改动 `MANIFEST_SCHEMA_VERSION`。
