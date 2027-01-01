// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalyticsResponse, SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";

type TopSkillEntry = AnalyticsResponse["skills"]["top_skills"][number];

const state = vi.hoisted(() => ({
  activeProfile: "default",
  mgmtProfile: null as string | null,
  skillsByProfile: {} as Record<string, SkillInfo[]>,
  skillsLoadingByProfile: {} as Record<string, boolean>,
  topSkillsByProfile: {} as Record<string, TopSkillEntry[]>,
  analyticsCalls: [] as Array<{ days: number; profile: string }>,
  skillsCalls: [] as string[],
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: (profileOverride?: string | null) => {
    const eff = profileOverride || state.activeProfile;
    state.skillsCalls.push(eff);
    const loading = Boolean(state.skillsLoadingByProfile[eff]);
    return {
      data: loading ? undefined : (state.skillsByProfile[eff] ?? []),
      dataUpdatedAt: 1,
      error: null,
      isError: false,
      isFetching: loading,
      isLoading: loading,
      refetch: vi.fn(),
    };
  },
  useToggleSkill: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  }),
  useLockSkill: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useUpdateSkillContent: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useBundledSkills: () => ({ data: null }),
  useSwitchBundledSkills: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useCopyBuiltinSkill: () => ({
    error: null,
    isError: false,
    isPending: false,
    mutateAsync: vi.fn(),
    reset: vi.fn(),
  }),
  useDeleteSkill: () => ({ mutateAsync: vi.fn(), isPending: false }),
  fetchSkillsFresh: vi.fn(async () => []),
  fetchSkillContentFresh: vi.fn(async () => ({ name: "", content: "", path: "" })),
  useOfficialOfflineSkills: () => ({
    data: { supported: true, skills: [] },
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useInstallOfficialSkill: () => ({ mutateAsync: vi.fn() }),
  useSkillMarkdown: () => ({ data: null, isLoading: false, isError: false, isFetching: false }),
}));

vi.mock("@/hooks/use-analytics", () => ({
  useAnalytics: (days: number, profileOverride?: string | null) => {
    const eff = profileOverride?.trim() || state.activeProfile;
    state.analyticsCalls.push({ days, profile: eff });
    const topSkills = state.topSkillsByProfile[eff] ?? [];
    const totalLoads = topSkills.reduce((sum, item) => sum + item.view_count, 0);
    const totalEdits = topSkills.reduce((sum, item) => sum + item.manage_count, 0);
    return {
      data: {
        period_days: days,
        skills: {
          summary: {
            total_skill_loads: totalLoads,
            total_skill_edits: totalEdits,
            total_skill_actions: totalLoads + totalEdits,
            distinct_skills_used: topSkills.length,
          },
          top_skills: topSkills,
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

let triggerRerender: (() => void) | null = null;

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => state.activeProfile,
  useManagementProfile: () => state.mgmtProfile,
  useProfiles: () => ({
    data: [
      { name: "default", path: "/tmp/hermes-default" },
      { name: "researcher", path: "/tmp/hermes-researcher" },
      { name: "chief", path: "/tmp/hermes-chief" },
    ],
    isSuccess: true,
  }),
  useSetManagementProfile: () => (next: string | null) => {
    state.mgmtProfile = next;
    triggerRerender?.();
  },
}));

vi.mock("@/hooks/use-profile-display", () => ({
  useProfileDisplayResolver: () => ({
    format: (name: string) => name,
  }),
}));

import { SkillsRoute } from "./skills";

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-search">{loc.search}</div>;
}

function renderSkills(initialUrl = "/skills") {
  function Harness() {
    const [, setTick] = useState(0);
    triggerRerender = () => setTick((n) => n + 1);
    return (
      <MemoryRouter initialEntries={[initialUrl]}>
        <LocationProbe />
        <ConfirmProvider>
          <SkillsRoute />
        </ConfirmProvider>
      </MemoryRouter>
    );
  }
  return render(<Harness />);
}

let scrollIntoViewSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  scrollIntoViewSpy = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoViewSpy,
  });
});

afterEach(() => {
  cleanup();
  triggerRerender = null;
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  state.activeProfile = "default";
  state.mgmtProfile = null;
  state.skillsByProfile = {};
  state.skillsLoadingByProfile = {};
  state.topSkillsByProfile = {};
  state.analyticsCalls = [];
  state.skillsCalls = [];
});

describe("H358 SkillUsageStats jump links & multi-profile scoping", () => {
  it("jumps from stats to a built-in skill, expands its collapsed category, clears blocking search/filter, selects it, and scrolls left list", async () => {
    state.skillsByProfile.default = [
      { name: "apple-notes", description: "Apple Notes", category: "apple", enabled: false, provenance: "bundled" },
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
    ];
    state.topSkillsByProfile.default = [
      { skill: "maps", view_count: 8, manage_count: 0, total_count: 8, percentage: 100, last_used_at: 1_700_000_000 },
    ];

    renderSkills("/skills");

    // Collapse 效率工具, set blocking search ("apple") and blocking filter (已停用)
    const prodToggle = screen.getByRole("button", { name: /^效率工具/ });
    fireEvent.click(prodToggle);
    expect(prodToggle.getAttribute("aria-expanded")).toBe("false");

    const searchInput = screen.getByPlaceholderText("搜索技能名称或描述…");
    fireEvent.change(searchInput, { target: { value: "apple" } });
    fireEvent.click(screen.getByRole("button", { name: /已停用/ }));

    // Switch to 统计 tab and click 地图 in 调用排行
    fireEvent.click(screen.getByRole("tab", { name: /统计/ }));
    expect(screen.getByTestId("location-search").textContent).toBe("?tab=stats");

    const jumpBtn = screen.getByRole("button", { name: "跳转到技能 地图（内置技能）" });
    fireEvent.click(jumpBtn);

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /内置技能/ }).getAttribute("aria-selected")).toBe("true");
    });

    // URL updated cleanly without wedging
    expect(screen.getByTestId("location-search").textContent).toBe("");
    // Blocking search & filter cleared, collapsed category auto-expanded
    expect((screen.getByPlaceholderText("搜索技能名称或描述…") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: /^效率工具/ }).getAttribute("aria-expanded")).toBe("true");
    // Right detail pane shows 地图
    expect(screen.getByRole("heading", { level: 1, name: "地图" })).toBeTruthy();

    // Left list row is selected, highlighted, and scrolled into view
    const mapsRow = document.querySelector<HTMLElement>('[data-skill-name="maps"]');
    expect(mapsRow).toBeTruthy();
    expect(mapsRow?.getAttribute("data-active")).toBe("true");
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewSpy.mock.instances[0]).toBe(mapsRow);
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
  });

  it("jumps from stats to a user skill in 我的技能, selects it, and scrolls the left list", async () => {
    state.skillsByProfile.default = [
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "daily-brief", description: "Daily brief", category: "productivity", enabled: true, provenance: "agent" },
    ];
    state.topSkillsByProfile.default = [
      { skill: "daily-brief", view_count: 5, manage_count: 2, total_count: 7, percentage: 100, last_used_at: 1_700_000_000 },
    ];

    renderSkills("/skills?tab=stats");

    const jumpBtn = screen.getByRole("button", { name: "跳转到技能 daily-brief（我的技能）" });
    fireEvent.click(jumpBtn);

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /我的技能/ }).getAttribute("aria-selected")).toBe("true");
    });

    expect(screen.getByTestId("location-search").textContent).toBe("?tab=user");
    expect(screen.getByRole("heading", { level: 1, name: "daily-brief" })).toBeTruthy();

    const userRow = document.querySelector<HTMLElement>('[data-skill-name="daily-brief"]');
    expect(userRow).toBeTruthy();
    expect(userRow?.getAttribute("data-active")).toBe("true");
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewSpy.mock.instances[0]).toBe(userRow);
  });

  it("preserves ?profile=researcher on jump, resolves strictly against researcher's skills, and re-evaluates when switching management profile", async () => {
    state.skillsByProfile.default = [
      { name: "default-only-skill", description: "Default only", category: "general", enabled: true, provenance: "agent" },
    ];
    state.skillsByProfile.researcher = [
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "research-notes", description: "Research notes", category: "research", enabled: true, provenance: "agent" },
    ];
    state.skillsByProfile.chief = [
      { name: "chief-brief", description: "Chief brief", category: "general", enabled: true, provenance: "agent" },
    ];
    state.topSkillsByProfile.researcher = [
      { skill: "research-notes", view_count: 6, manage_count: 1, total_count: 7, percentage: 70, last_used_at: 1_700_000_000 },
      { skill: "default-only-skill", view_count: 3, manage_count: 0, total_count: 3, percentage: 30, last_used_at: null },
    ];
    state.topSkillsByProfile.chief = [
      { skill: "research-notes", view_count: 4, manage_count: 0, total_count: 4, percentage: 50, last_used_at: null },
      { skill: "chief-brief", view_count: 4, manage_count: 0, total_count: 4, percentage: 50, last_used_at: null },
    ];

    renderSkills("/skills?tab=stats&profile=researcher");

    await waitFor(() => {
      expect(state.mgmtProfile).toBe("researcher");
    });

    // default-only-skill is NOT installed in researcher -> marked unavailable
    expect(screen.getByText("当前档案未安装")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /default-only-skill/ })).toBeNull();

    // Switch management profile dropdown to chief while on stats -> availability updates immediately!
    const profileSelect = screen.getByLabelText("切换管理范围");
    fireEvent.change(profileSelect, { target: { value: "chief" } });

    await waitFor(() => {
      expect(state.mgmtProfile).toBe("chief");
      expect(screen.getByRole("button", { name: "跳转到技能 chief-brief（我的技能）" })).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: /research-notes/ })).toBeNull();
    expect(screen.getByText("当前档案未安装")).toBeTruthy();

    // Switch back to researcher and click research-notes -> preserves ?profile=researcher
    fireEvent.change(screen.getByLabelText("切换管理范围"), { target: { value: "researcher" } });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "跳转到技能 research-notes（我的技能）" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "跳转到技能 research-notes（我的技能）" }));

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /我的技能/ }).getAttribute("aria-selected")).toBe("true");
    });
    const params = new URLSearchParams(screen.getByTestId("location-search").textContent ?? "");
    expect(params.get("profile")).toBe("researcher");
    expect(params.get("tab")).toBe("user");
    expect(params.get("skill")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "research-notes" })).toBeTruthy();

    const targetRow = document.querySelector<HTMLElement>('[data-skill-name="research-notes"]');
    expect(targetRow?.getAttribute("data-active")).toBe("true");
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewSpy.mock.instances[0]).toBe(targetRow);
  });

  it("renders historical uninstalled skill cleanly as unavailable and does not corrupt tab or selection on click", () => {
    state.skillsByProfile.default = [
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
    ];
    state.topSkillsByProfile.default = [
      { skill: "removed-legacy-skill", view_count: 10, manage_count: 1, total_count: 11, percentage: 100, last_used_at: 1_700_000_000 },
    ];

    renderSkills("/skills?tab=stats");

    const badge = screen.getByText("当前档案未安装");
    expect(badge).toBeTruthy();
    expect(screen.queryByRole("button", { name: /removed-legacy-skill/ })).toBeNull();

    // Clicking the unavailable row text must keep tab on 统计 and never scroll or corrupt state
    fireEvent.click(badge);
    expect(screen.getByRole("tab", { name: /统计/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("location-search").textContent).toBe("?tab=stats");
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();
  });

  it("jumps cleanly when clicking the 最常调用 KPI card for an installed skill", async () => {
    state.skillsByProfile.default = [
      { name: "apple-notes", description: "Apple Notes", category: "apple", enabled: true, provenance: "bundled" },
      { name: "hermes-agent", description: "Self", category: "autonomous-ai-agents", enabled: true, provenance: "bundled" },
    ];
    state.topSkillsByProfile.default = [
      { skill: "hermes-agent", view_count: 15, manage_count: 0, total_count: 15, percentage: 100, last_used_at: 1_700_000_000 },
    ];

    renderSkills("/skills?tab=stats");

    const leaderCard = screen.getByTestId("skill-usage-leader-card");
    const leaderBtn = within(leaderCard).getByRole("button", {
      name: "跳转到最常调用技能 Hermes Agent 自身（内置技能）",
    });
    fireEvent.click(leaderBtn);

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /内置技能/ }).getAttribute("aria-selected")).toBe("true");
    });

    expect(screen.getByRole("heading", { level: 1, name: "Hermes Agent 自身" })).toBeTruthy();
    const row = document.querySelector<HTMLElement>('[data-skill-name="hermes-agent"]');
    expect(row?.getAttribute("data-active")).toBe("true");
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewSpy.mock.instances[0]).toBe(row);
  });
});
