import { SectionShell } from "./section-shell";
import { CodingAgentsSection } from "./settings-coding-agents";

export function CodingAgentsRoute() {
  return (
    <SectionShell
      title="编程 Agent"
      sub="检查 Claude Code 和 Codex CLI 的安装与登录状态，并设置委派过程的展示方式。"
    >
      <CodingAgentsSection showHeading={false} />
    </SectionShell>
  );
}
