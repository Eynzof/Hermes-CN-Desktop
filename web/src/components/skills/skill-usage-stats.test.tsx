// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import ReactDOMServer from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "@hermes/protocol";

const analyticsState = vi.hoisted(() => ({
  topSkills: [
    {
      skill: "hermes-agent",
      view_count: 9,
      manage_count: 1,
      total_count: 10,
      percentage: 71.4,
      last_used_at: 1_700_000_000,
    },
    {
      skill: "github-pr-workflow",
      view_count: 3,
      manage_count: 1,
      total_count: 4,
      percentage: 28.6,
      last_used_at: null,
    },
  ],
  totalLoads: 12,
  totalEdits: 2,
  totalActions: 14,
  useAnalyticsSpy: vi.fn(),
}));

vi.mock("@/hooks/use-analytics", () => ({
  useAnalytics: (days: number, profileOverride?: string | null) => {
    analyticsState.useAnalyticsSpy(days, profileOverride);
    return {
      data: {
        period_days: days,
        skills: {
          summary: {
            total_skill_loads: analyticsState.totalLoads,
            total_skill_edits: analyticsState.totalEdits,
            total_skill_actions: analyticsState.totalActions,
            distinct_skills_used: analyticsState.topSkills.length,
          },
          top_skills: analyticsState.topSkills,
        },
      },
      error: null,
      isError: false,
      isFetching: false,
      isLoading: false,
      refetch: vi.fn(),
    };
  },
}));

import {
  buildSkillUsageRows,
  resolveSkillForUsageEntry,
  SkillUsageStats,
} from "./skill-usage-stats";

afterEach(() => {
  cleanup();
  analyticsState.useAnalyticsSpy.mockReset();
  analyticsState.topSkills = [
    {
      skill: "hermes-agent",
      view_count: 9,
      manage_count: 1,
      total_count: 10,
      percentage: 71.4,
      last_used_at: 1_700_000_000,
    },
    {
      skill: "github-pr-workflow",
      view_count: 3,
      manage_count: 1,
      total_count: 4,
      percentage: 28.6,
      last_used_at: null,
    },
  ];
  analyticsState.totalLoads = 12;
  analyticsState.totalEdits = 2;
  analyticsState.totalActions = 14;
});

describe("resolveSkillForUsageEntry", () => {
  const catalog: SkillInfo[] = [
    {
      name: "maps",
      description: "Maps",
      category: "productivity",
      enabled: true,
      provenance: "bundled",
      source_path: "/home/u/.hermes/skills/productivity/maps",
    },
    {
      name: "axolotl",
      description: "Fine-tuning",
      category: "03-fine-tuning",
      enabled: true,
      provenance: "agent",
      skill_file: "/home/u/.hermes/skills/03-fine-tuning/axolotl/SKILL.md",
    },
    {
      name: "custom/nested-skill",
      description: "Nested",
      category: "custom",
      enabled: true,
      provenance: "agent",
    },
    {
      name: "a/ambiguous",
      description: "A",
      category: "a",
      enabled: true,
      provenance: "agent",
    },
    {
      name: "b/ambiguous",
      description: "B",
      category: "b",
      enabled: true,
      provenance: "agent",
    },
  ];

  it("matches exact name, category/name, source_path suffix, and unique path-tail cleanly", () => {
    expect(resolveSkillForUsageEntry("maps", catalog)?.name).toBe("maps");
    expect(resolveSkillForUsageEntry("productivity/maps", catalog)?.name).toBe("maps");
    expect(resolveSkillForUsageEntry("03-fine-tuning/axolotl", catalog)?.name).toBe("axolotl");
    expect(resolveSkillForUsageEntry("nested-skill", catalog)?.name).toBe("custom/nested-skill");
  });

  it("returns null for missing or ambiguous skill keys without guessing", () => {
    expect(resolveSkillForUsageEntry("deleted-skill", catalog)).toBeNull();
    expect(resolveSkillForUsageEntry("ambiguous", catalog)).toBeNull();
    expect(resolveSkillForUsageEntry("   ", catalog)).toBeNull();
  });
});

describe("SkillUsageStats", () => {
  it("renders invocation-focused summary and ranking", () => {
    const html = ReactDOMServer.renderToStaticMarkup(<SkillUsageStats />);

    expect(html).toContain("技能使用统计");
    expect(html).toContain("调用总数");
    expect(html).toContain(">12<");
    expect(html).toContain("Hermes Agent 自身");
    expect(html).toContain("75.0%");
    expect(html).toContain("编辑操作");
  });

  it("sorts by invocation count and recomputes invocation share", () => {
    const rows = buildSkillUsageRows([
      { skill: "edited", view_count: 1, manage_count: 20, total_count: 21, percentage: 70, last_used_at: null },
      { skill: "called", view_count: 3, manage_count: 0, total_count: 3, percentage: 10, last_used_at: null },
    ], 4);

    expect(rows.map((row) => row.skill)).toEqual(["called", "edited"]);
    expect(rows[0]?.invocationShare).toBe(0.75);
  });

  it("avoids falsely showing unavailable badges while skills are still loading or errored", () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <SkillUsageStats
        availableSkills={undefined}
        skillsStatus="loading"
        onSelectSkill={onSelect}
      />,
    );

    expect(screen.queryByText("当前档案未安装")).toBeNull();
    expect(screen.queryByRole("button", { name: /跳转到技能/ })).toBeNull();

    rerender(
      <SkillUsageStats
        availableSkills={undefined}
        skillsStatus="error"
        onSelectSkill={onSelect}
      />,
    );
    expect(screen.queryByText("当前档案未安装")).toBeNull();
    expect(screen.queryByRole("button", { name: /跳转到技能/ })).toBeNull();
  });

  it("renders clickable links for installed skills, leader card jump, and unavailable tag for missing skills", () => {
    const onSelect = vi.fn();
    const installed: SkillInfo[] = [
      {
        name: "hermes-agent",
        description: "Self",
        category: "autonomous-ai-agents",
        enabled: true,
        provenance: "bundled",
      },
    ];

    render(
      <SkillUsageStats
        availableSkills={installed}
        skillsStatus="ready"
        onSelectSkill={onSelect}
      />,
    );

    // Installed built-in row is jumpable and shows origin badge
    const rowJumpBtn = screen.getByRole("button", { name: "跳转到技能 Hermes Agent 自身（内置技能）" });
    fireEvent.click(rowJumpBtn);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith(installed[0]);

    // Leader KPI card is also clickable when leader is installed
    const leaderCard = screen.getByTestId("skill-usage-leader-card");
    const leaderBtn = within(leaderCard).getByRole("button", {
      name: "跳转到最常调用技能 Hermes Agent 自身（内置技能）",
    });
    fireEvent.click(leaderBtn);
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenLastCalledWith(installed[0]);

    // Uninstalled historical skill row shows restrained Chinese badge and is NOT a jump button
    expect(screen.getByText("当前档案未安装")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /github-pr-workflow/ })).toBeNull();
  });

  it("marks leader KPI card as unavailable and non-clickable when top historical skill is not installed", () => {
    const onSelect = vi.fn();
    render(
      <SkillUsageStats
        availableSkills={[]}
        skillsStatus="ready"
        onSelectSkill={onSelect}
      />,
    );

    const leaderCard = screen.getByTestId("skill-usage-leader-card");
    expect(leaderCard.textContent).toContain("9 次调用 · 当前档案未安装");
    expect(within(leaderCard).queryByRole("button")).toBeNull();
  });
});
