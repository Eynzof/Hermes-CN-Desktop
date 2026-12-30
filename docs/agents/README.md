# docs/agents/ — 编码代理协作文档

本目录存放与编码代理（Codex / Claude / Gemini 等）协作流程相关的操作说明。仓库的完整架构、验证与红线以根目录 [`AGENTS.md`](../../AGENTS.md) 为唯一真源。

## Git 协作安全边界

- **允许（常规开发任务）**：在当前任务专用的独立分支 / `git worktree` 内执行 `git fetch`、`worktree add`、`commit`、`push` 与开 PR，并跟进已触发的 CI 检查。
- **只读模式（显式要求时）**：若任务明确指定「只读评审」或「由人手工提交」，仅使用 `git status` / `git diff` / `git log` / `git show` / `git rev-parse`。
- **绝对禁止（硬红线）**：
  - 严禁直接推送或强推 `main`（或受保护发布分支）；
  - 严禁破坏性 `reset --hard` / `clean -fd` 覆盖他人或未确认的改动；
  - 严禁未经人确认自行执行正式发版（`release-desktop.yml` `publish`/`promote`）、修改生产热更新控制面或更新官网公开 `latest.json`。

## 目录

- [git-workflow.md](./git-workflow.md) — 双仓同步 / worktree 隔离 / 本地验证 / PR 收尾与发版同步流程
