# CLAUDE.md

本仓库所有编码代理（Claude Code / Codex / Gemini 等）共用唯一的工程与协作规范真源：**[`AGENTS.md`](./AGENTS.md)**。

动手前请先完整阅读 `AGENTS.md`，此处仅强调三条高频边界：

1. **不要维护双份规范**：架构约定、验证命令、发版技能和 CI 门禁一律以 `AGENTS.md` 为准。
2. **Git 写操作边界**：日常在独立分支 / worktree 内执行常规 `commit` / `push` / 开 PR 流程，严禁直接推送或强推 `main`、严禁覆盖他人工作区；当任务明确要求只读评审或交由人手工提交时，只做只读 git 检查。
3. **验证与发布红线**：提交前跑 `pnpm verify`（改动核心布局/壳层/E2E 时同步跑 `pnpm verify:e2e`）；未经人确认不执行正式 `publish`/`promote`，预发布版本严禁改动官网 `Hermes-Agent-CN-Community/hermes-agent-cn-desktop-landing`。
