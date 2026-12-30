# Git 工作流与双仓协作流程

> 规范总入口见根目录 [`AGENTS.md`](../../AGENTS.md)。当任务明确要求「只读评审 / 人工提交」时，代理只做只读检查、不执行本页写命令。

## 1. 开发前预检（双仓同步 + Worktree 隔离）

Hermes CN 的需求与修复常同时横跨两个仓库：
- Desktop：`Eynzof/Hermes-CN-Desktop`（默认主干 `main`）
- Core：`Eynzof/Hermes-CN-Core`（默认生产主干 **`release/v1.0-stable`**）

正式动手前先确认对应主干已与远端同步，并为每条任务开独立分支和 worktree（不要直接在主干上改，也不要在共享工作目录里来回 `git checkout`）：

```bash
# Desktop
git -C <desktop-repo> fetch origin
git -C <desktop-repo> worktree add ../wt/desktop-<topic> -b <branch> origin/main

# Core（生产主干为 release/v1.0-stable）
git -C <core-repo> fetch origin
git -C <core-repo> worktree add ../wt/core-<topic> -b <branch> origin/release/v1.0-stable
```

分支命名沿用 Conventional 风格（`feat/`、`fix/`、`docs/`、`chore/`、`ci/`）。

## 2. 收尾流程（本地优先 + 分层 CI）

1. **Push 前**：在本机运行 `pnpm verify`（typecheck + 全量单测 + 脚本测试；涉及 Rust 自动跑 fmt/clippy/nextest）。
2. **涉及高危布局 / 壳层 / E2E / `gateway-client` 改动时**：
   - 推荐先基于最新 `origin/main` rebase 并 `git push`，运行 `pnpm verify:merge`（或 `pnpm verify -- --e2e-only --record-status`）跑本机 2 分片隔离 E2E 并回写 `hermes/local-e2e`；
   - 未回写 `hermes/local-e2e` 时，`web-e2e.yml` 会在 PR 上自动触发云端 Playwright E2E（其余常规 PR 可手动加 `ci:e2e` 标签触发）。
3. **Commit → Push → 开 PR → 盯已触发的 PR 检查全绿**（`web test & typecheck` 为 `main` 分支保护必过项，高危路径或打标签 PR 须同时盯 `e2e` 全绿）。

## 3. Commit 风格

- Conventional commit：`feat` / `fix` / `style` / `docs` / `refactor` / `chore` / `ci`
- 标题用英文短句、命令式（`add ...`, `fix ...`, `align ...`）
- 正文可中英混用，优先说明「为什么」与验证证据

## 4. 双仓测试前同步（`desktop-dual-repo-test` 用）

```bash
# Desktop
cd /path/to/Hermes-CN-Desktop && git fetch origin && git rev-parse --short HEAD

# Core（生产分支 release/v1.0-stable）
cd /path/to/Hermes-CN-Core && git fetch origin && git rev-parse --short HEAD
```

## 5. 正式发版与官网同步

1. **Core 冻结 runtime**：在 `Eynzof/Hermes-CN-Core` 的 `release/v1.0-stable` 打并推送不可变 tag `runtime-vX.Y.Z-cn.N`，触发 `release-runtime.yml` 构建签名运行时；公开发布后 `sync-runtime-to-cnb.yml` 自动镜像至 CNB 公开 Release（`hermesagent-cn/Hermes-CN-Core`）。
2. **Desktop 正式发版**：先在仓库 `docs/release/notes/vX.Y.Z.md` 完成发布说明并通过 `pnpm release:notes:check -- --tag vX.Y.Z --channel stable`，随后经由 `release-desktop.yml` 的 `workflow_dispatch` 按 `build`（建草稿验收）→ `publish`（公开并自动同步 CNB 公开 Release）→ `promote`（设为 GitHub `latest`）推进。
3. **官网同步（仅限 stable 正式版）**：同步 `Hermes-Agent-CN-Community/hermes-agent-cn-desktop-landing`（更新 `latest.json`、`windows-latest.json` 及官网版本文案，直链指向 CNB 公开 Release），经独立 PR 审核部署。
4. **预发布隔离**：RC / beta / alpha / canary 等预发布或内测版本**严禁**修改官网仓库，严禁让 `https://desktop.hermesagent.org.cn/latest.json` 指向预发布版本。
