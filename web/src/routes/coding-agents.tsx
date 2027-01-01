import { SectionShell } from "./section-shell";
import { CodingAgentsSection } from "./settings-coding-agents";

export function CodingAgentsRoute() {
  return (
    <SectionShell
      title="编程 Agent"
      sub="检测本机主流命令行编程 Agent 的安装与登录状态，一键管理委派技能。"
    >
      <CodingAgentsSection showHeading={false} />
    </SectionShell>
  );
}
