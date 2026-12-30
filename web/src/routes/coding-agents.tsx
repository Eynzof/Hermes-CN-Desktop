import { SectionShell } from "./section-shell";
import { CodingAgentsSection } from "./settings-coding-agents";

export function CodingAgentsRoute() {
  return (
    <SectionShell
      title="编程 Agent"
      sub="检查 DSH、Codex、Antigravity CLI (AGY)、Claude Code 的安装和登录状态，管理委派技能。"
    >
      <CodingAgentsSection showHeading={false} />
    </SectionShell>
  );
}
