import ReactDOMServer from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CodingAgentStatus, SkillInfo } from "@hermes/protocol";
import { skillTranslations } from "@/lib/skill-translations";
import { CodingAgentToolbar, DelegationSkillControl } from "./settings-coding-agents";

const agent: CodingAgentStatus = {
  id: "codex",
  label: "Codex",
  installed: true,
  version: "codex-cli 0.145.0",
  path: "/Users/example/.local/bin/codex",
  loginState: "logged_in",
  loginDetail: "已通过 ChatGPT 账号登录",
  configDir: "/Users/example/.codex",
  skillName: "codex",
  installHint: "npm install -g @openai/codex",
  loginHint: "codex login",
};

function skill(overrides: Partial<SkillInfo> = {}): SkillInfo {
  return {
    name: "codex",
    description: "Delegate coding tasks to Codex",
    category: "coding",
    enabled: true,
    ...overrides,
  };
}

describe("DelegationSkillControl", () => {
  it("将技能名称、状态、说明和操作渲染为独立的委派设置区", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <DelegationSkillControl
        agent={agent}
        skill={skill()}
        onToggle={() => undefined}
        pending={false}
      />,
    );

    expect(html).toContain('data-delegation-skill="true"');
    expect(html).toContain('data-state="enabled"');
    expect(html).toContain('aria-label="Codex 委派技能"');
    expect(html).toContain("委派技能");
    expect(html).toContain("codex");
    expect(html).toContain("已启用");
    expect(html).toContain("停用技能");
    expect(html).toContain("Hermes 会通过这个技能把编程任务交给 Codex");
    expect(html).not.toContain("hermes 委派技能「");
  });

  it("技能缺失时使用完整的告警区域而不是裸提示文字", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <DelegationSkillControl
        agent={agent}
        skill={undefined}
        onToggle={() => undefined}
        pending={false}
      />,
    );

    expect(html).toContain('data-state="missing"');
    expect(html).toContain('role="status"');
    expect(html).toContain("未找到");
    expect(html).toContain("请更新内核或重新同步内置技能后再试");
    expect(html).not.toContain("<button");
  });
});

describe("CodingAgentToolbar", () => {
  it("为两个顶部操作使用同一按钮规格", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <CodingAgentToolbar
        isFetching={false}
        hasBridge
        onRefresh={() => undefined}
        diagnostics={() => "{}"}
      />,
    );

    expect(html).toContain('role="toolbar"');
    expect(html.match(/data-coding-agent-action="true"/g)).toHaveLength(2);
    expect(html).toContain("刷新检测");
    expect(html).toContain("复制诊断信息");
  });
});

describe("dsh 与 gemini-cli 委派技能映射", () => {
  it("在 skillTranslations 中为 dsh 和 gemini-cli 提供中文展示名与描述", () => {
    expect(skillTranslations.dsh?.displayName).toContain("DeepSeek Harness");
    expect(skillTranslations.dsh?.description).toContain("dsh");
    expect(skillTranslations["gemini-cli"]?.displayName).toContain("Gemini CLI");
    expect(skillTranslations["gemini-cli"]?.description).toContain("Gemini CLI");
  });

  it.each([
    { id: "dsh", label: "DeepSeek Harness (DSH)", skillName: "dsh" },
    { id: "gemini", label: "Gemini CLI", skillName: "gemini-cli" },
  ])("内核已内置 $skillName 时展示为已启用委派技能", ({ id, label, skillName }) => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <DelegationSkillControl
        agent={{ ...agent, id, label, skillName }}
        skill={skill({ name: skillName, enabled: true })}
        onToggle={() => undefined}
        pending={false}
      />,
    );

    expect(html).toContain('data-state="enabled"');
    expect(html).toContain(`aria-label="${label} 委派技能"`);
    expect(html).toContain(skillName);
    expect(html).toContain("已启用");
    expect(html).toContain("停用技能");
  });
});
