import { describe, expect, it } from "vitest";
import type { GroupCandidateRow } from "@/components/group-chat/create-group-dialog";
import { GROUP_TEMPLATES, matchTemplateMembers } from "./templates";

function candidate(
  profile: string,
  label: string,
  summary = "",
  model = "test-model",
): GroupCandidateRow {
  return {
    profile,
    label,
    displayName: label,
    secondarySlug: label !== profile ? profile : null,
    model,
    summary,
    meta: [model, summary].filter(Boolean).join(" · "),
  };
}

describe("group-chat templates auto-matching", () => {
  const candidates: GroupCandidateRow[] = [
    candidate("chief", "幕僚长", "统筹拆解与终审拍板"),
    candidate("research", "调研专家", "行业证据与竞品核验"),
    candidate("cfo", "财务官", "毛利与成本测算"),
    candidate("archivist", "档案官", "评审纪要与归档"),
    candidate("architect", "架构师", "系统设计与并发审查"),
    candidate("dev", "全栈工程", "代码实现与最小改动"),
    candidate("sec", "安全审计", "权限边界与安全风控"),
  ];

  it("matches all 4 slots for product-review and assigns chief as lead", () => {
    const tpl = GROUP_TEMPLATES.find((t) => t.id === "product-review")!;
    const result = matchTemplateMembers(tpl, candidates);
    expect(result.matchedProfiles).toEqual(["chief", "research", "cfo", "archivist"]);
    expect(result.leadProfile).toBe("chief");
    expect(result.matchedCount).toBe(4);
    expect(result.totalSlots).toBe(4);
  });

  it("matches all 3 slots for code-review without duplicates", () => {
    const tpl = GROUP_TEMPLATES.find((t) => t.id === "code-review")!;
    const result = matchTemplateMembers(tpl, candidates);
    expect(result.matchedProfiles).toEqual(["architect", "dev", "sec"]);
    expect(result.matchedCount).toBe(3);
    expect(result.totalSlots).toBe(3);
  });

  it("falls back to at least 2 local candidates when keywords only partially match", () => {
    const tpl = GROUP_TEMPLATES.find((t) => t.id === "code-review")!;
    const minimal = [candidate("alpha", "助手甲", "通用对话"), candidate("beta", "助手乙", "文档润色")];
    const result = matchTemplateMembers(tpl, minimal);
    expect(result.matchedCount).toBe(0);
    expect(result.matchedProfiles).toEqual(["alpha", "beta"]);
    expect(result.leadProfile).toBe("alpha");
  });

  it("returns empty roster for custom template", () => {
    const tpl = GROUP_TEMPLATES.find((t) => t.id === "custom")!;
    const result = matchTemplateMembers(tpl, candidates);
    expect(result).toEqual({
      matchedProfiles: [],
      leadProfile: "",
      matchedCount: 0,
      totalSlots: 0,
    });
  });
});
