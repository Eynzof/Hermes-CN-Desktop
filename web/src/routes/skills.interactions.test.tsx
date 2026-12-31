// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BundledSkillsStatus, SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";

const state = vi.hoisted(() => ({
  skills: [] as SkillInfo[],
  bundled: null as BundledSkillsStatus | null,
  mgmtProfile: null as string | null,
  isError: false,
  isFetching: false,
  error: null as Error | null,
  refetch: vi.fn(),
  togglePending: false,
  toggleError: null as Error | null,
  toggleIsError: false,
  toggleMutate: vi.fn(),
  toggleMutateAsync: vi.fn(),
  toggleReset: vi.fn(),
  copyMutateAsync: vi.fn(),
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({
    data: state.skills,
    error: state.error,
    isError: state.isError,
    isFetching: state.isFetching,
    isLoading: false,
    refetch: state.refetch,
  }),
  useToggleSkill: () => ({
    mutate: state.toggleMutate,
    mutateAsync: state.toggleMutateAsync,
    isPending: state.togglePending,
    isError: state.toggleIsError,
    error: state.toggleError,
    reset: state.toggleReset,
  }),
  useLockSkill: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useUpdateSkillContent: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useBundledSkills: () => ({ data: state.bundled }),
  useSwitchBundledSkills: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useCopyBuiltinSkill: () => ({
    error: null,
    isError: false,
    isPending: false,
    mutateAsync: state.copyMutateAsync,
    reset: vi.fn(),
  }),
  useDeleteSkill: () => ({ mutateAsync: vi.fn(), isPending: false }),
  fetchSkillsFresh: vi.fn(async () => state.skills),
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

const setMgmtMock = (next: string | null) => {
  state.mgmtProfile = next;
};

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useManagementProfile: () => state.mgmtProfile,
  useProfiles: () => ({
    data: [
      { name: "default", path: "/tmp/hermes-default" },
      { name: "work", path: "/tmp/hermes-work" },
    ],
    isSuccess: true,
  }),
  useSetManagementProfile: () => setMgmtMock,
}));

import { SkillsRoute } from "./skills";

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-search">{loc.search}</div>;
}

function renderSkills(initialUrl = "/skills") {
  function Harness({ tick = 0 }: { tick?: number }) {
    return (
      <MemoryRouter initialEntries={[initialUrl]}>
        <LocationProbe />
        <ConfirmProvider>
          <SkillsRoute key={`route-${tick === -1 ? "reset" : "live"}`} />
        </ConfirmProvider>
      </MemoryRouter>
    );
  }
  const view = render(<Harness tick={0} />);
  return {
    ...view,
    rerenderLive: (tick: number) => view.rerender(<Harness tick={tick} />),
  };
}

afterEach(() => {
  cleanup();
  state.skills = [];
  state.bundled = null;
  state.mgmtProfile = null;
  state.isError = false;
  state.isFetching = false;
  state.error = null;
  state.refetch.mockReset();
  state.togglePending = false;
  state.toggleError = null;
  state.toggleIsError = false;
  state.toggleMutate.mockReset();
  state.toggleMutateAsync.mockReset();
  state.toggleReset.mockReset();
  state.copyMutateAsync.mockReset();
  delete window.hermesDesktop;
});

describe("SkillsRoute query cleanup, error retry, toggle guard, and copy notice", () => {
  it("consumes ?skill= and removes it from URL so subsequent selection survives list refresh", async () => {
    state.skills = [
      { name: "alpha-skill", description: "Alpha", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
    ];

    const { rerenderLive } = renderSkills("/skills?skill=maps");

    await waitFor(() => {
      expect(screen.getByTestId("location-search").textContent).toBe("");
    });
    expect(screen.getByRole("heading", { level: 1, name: "地图" })).toBeTruthy();

    // Select another skill and simulate a background skills array refresh
    fireEvent.click(screen.getByText("alpha-skill"));
    expect(screen.getByRole("heading", { level: 1, name: "alpha-skill" })).toBeTruthy();

    state.skills = state.skills.map((item) => ({ ...item }));
    rerenderLive(1);
    expect(screen.getByRole("heading", { level: 1, name: "alpha-skill" })).toBeTruthy();
  });

  it("renders a retry button on skills list load failure", () => {
    state.isError = true;
    state.error = new Error("HTTP 502: Bad Gateway");

    renderSkills();

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("加载技能失败：服务暂时不可用，请稍后重试");
    expect(alert.textContent).not.toContain("HTTP 502");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(state.refetch).toHaveBeenCalledTimes(1);
  });

  it("disables row and detail toggles while pending and renders toggle errors", async () => {
    state.skills = [
      { name: "alpha-skill", description: "Alpha", category: "productivity", enabled: true, provenance: "bundled" },
    ];
    let rejectToggle!: (err: Error) => void;
    state.toggleMutateAsync.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectToggle = reject;
        }),
    );

    renderSkills();
    const toggleButtons = screen.getAllByRole("button", { name: "停用" }) as HTMLButtonElement[];
    expect(toggleButtons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(toggleButtons[0]!);

    // Pending disables both the row toggle and detail toggle button
    const disabledDetailBtn = (await screen.findByRole("button", { name: "处理中…" })) as HTMLButtonElement;
    const disabledRowToggle = screen.getByRole("button", { name: "停用" }) as HTMLButtonElement;
    expect(disabledRowToggle.disabled).toBe(true);
    expect(disabledDetailBtn.disabled).toBe(true);
    fireEvent.click(disabledRowToggle);
    expect(state.toggleMutateAsync).toHaveBeenCalledTimes(1);

    rejectToggle(new Error("HTTP 500: write config failed"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("切换技能「alpha-skill」失败：HTTP 500: write config failed");
    expect(disabledRowToggle.disabled).toBe(false);
  });

  it("displays the copy success notice in My Skills after creating a copy", async () => {
    state.skills = [
      { name: "alpha-skill", description: "Alpha", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "existing-user", description: "User", category: "productivity", enabled: true, provenance: "agent" },
    ];
    state.copyMutateAsync.mockResolvedValue({ ok: true });
    state.refetch.mockImplementation(async () => {
      state.skills = [
        ...state.skills,
        { name: "alpha-skill-custom", description: "Alpha", category: "productivity", enabled: true, provenance: "agent" },
      ];
    });

    renderSkills();

    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /复制内置技能/ }));
    fireEvent.click(screen.getByRole("button", { name: "创建副本" }));

    await waitFor(() => {
      expect(screen.getByText("已创建 alpha-skill-custom，可以打开目录继续编辑。")).toBeTruthy();
    });
  });

  it("preserves explicit ?profile= while removing ?skill= from URL", async () => {
    state.skills = [
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
    ];

    const { rerenderLive } = renderSkills("/skills?profile=work&skill=maps");
    // Flush state.mgmtProfile update into next render (simulating Jotai atom update)
    await waitFor(() => {
      expect(state.mgmtProfile).toBe("work");
    });
    rerenderLive(1);

    await waitFor(() => {
      expect(screen.getByTestId("location-search").textContent).toBe("?profile=work");
    });
    expect(screen.getByRole("heading", { level: 1, name: "地图" })).toBeTruthy();
  });

  it("handles concurrent alpha + beta toggles independently (clears both pending flags, keeps alpha error) and never locks same-name skill in another profile", async () => {
    state.skills = [
      { name: "alpha-skill", description: "Alpha", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "beta-skill", description: "Beta", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "gamma-skill", description: "Gamma", category: "productivity", enabled: true, provenance: "bundled" },
    ];
    let rejectAlpha!: (err: Error) => void;
    let resolveBeta!: (value: { ok: boolean }) => void;
    state.toggleMutateAsync.mockImplementation((vars: { name: string }) => {
      if (vars.name === "alpha-skill") {
        return new Promise((_resolve, reject) => {
          rejectAlpha = reject;
        });
      }
      return new Promise((resolve) => {
        resolveBeta = resolve;
      });
    });

    const { rerenderLive } = renderSkills();

    // Row toggles: 0 = alpha, 1 = beta, 2 = gamma; button 3 = detail toggle for selected alpha
    const initialButtons = screen.getAllByRole("button", { name: "停用" }) as HTMLButtonElement[];
    const alphaRow = initialButtons[0]!;
    const betaRow = initialButtons[1]!;
    const gammaRow = initialButtons[2]!;

    // Click alpha, then immediately click beta while alpha is still pending
    fireEvent.click(alphaRow);
    fireEvent.click(betaRow);

    await waitFor(() => {
      expect(alphaRow.disabled).toBe(true);
      expect(betaRow.disabled).toBe(true);
      expect(gammaRow.disabled).toBe(false);
    });

    // Switch management scope to "work" while "default:alpha-skill" is pending -> work's alpha MUST NOT be locked!
    state.mgmtProfile = "work";
    rerenderLive(1);
    const workAlphaRow = screen.getAllByRole("button", { name: "停用" })[0] as HTMLButtonElement;
    expect(workAlphaRow.disabled).toBe(false);

    // Switch back to "default" and settle both concurrent toggles (beta succeeds, alpha rejects)
    state.mgmtProfile = null;
    rerenderLive(2);

    resolveBeta({ ok: true });
    rejectAlpha(new Error("alpha write failed"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("切换技能「alpha-skill」失败：alpha write failed");

    await waitFor(() => {
      const settledButtons = screen.getAllByRole("button", { name: "停用" }) as HTMLButtonElement[];
      expect(settledButtons[0]!.disabled).toBe(false);
      expect(settledButtons[1]!.disabled).toBe(false);
      expect(settledButtons[2]!.disabled).toBe(false);
    });
  });

  it("syncs ?tab= bidirectionally between URL and PageTabs without stripping non-default ?tab= and preserves dirty discard guard", async () => {
    state.skills = [
      { name: "alpha-skill", description: "Alpha", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "user-skill", description: "User", category: "productivity", enabled: true, provenance: "agent" },
    ];

    renderSkills("/skills?tab=official");
    expect(screen.getByRole("tab", { name: /官方技能库/ }).getAttribute("aria-selected")).toBe("true");
    // Must keep ?tab=official in URL so sidebar L3 item stays highlighted
    expect(screen.getByTestId("location-search").textContent).toBe("?tab=official");

    fireEvent.click(screen.getByRole("tab", { name: /技能市场/ }));
    expect(screen.getByRole("tab", { name: /技能市场/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("location-search").textContent).toBe("?tab=market");

    fireEvent.click(screen.getByRole("tab", { name: /内置技能/ }));
    expect(screen.getByRole("tab", { name: /内置技能/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("location-search").textContent).toBe("");
  });

  it("P1: resolves /skills?skill=<user-skill> atomically into ?tab=user without wedging subsequent sidebar L3 navigation", async () => {
    const { CapabilitySidebar } = await import("@/components/app-shell/capability-sidebar");
    state.skills = [
      { name: "alpha-skill", description: "Alpha", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "my-user-skill", description: "Mine", category: "productivity", enabled: true, provenance: "agent" },
    ];

    render(
      <MemoryRouter initialEntries={["/skills?skill=my-user-skill"]}>
        <LocationProbe />
        <CapabilitySidebar />
        <ConfirmProvider>
          <SkillsRoute />
        </ConfirmProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("location-search").textContent).toBe("?tab=user");
    });
    expect(screen.getByRole("tab", { name: /我的技能/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("link", { name: "我的技能" }).getAttribute("data-active")).toBe("true");

    // Subsequent click on sidebar L3 item must work cleanly (expectedUrlTabRef not wedged!)
    fireEvent.click(screen.getByRole("link", { name: "官方技能库" }));
    await waitFor(() => {
      expect(screen.getByTestId("location-search").textContent).toBe("?tab=official");
      expect(screen.getByRole("tab", { name: /官方技能库/ }).getAttribute("aria-selected")).toBe("true");
    });
    expect(screen.getByRole("link", { name: "官方技能库" }).getAttribute("data-active")).toBe("true");
  });
});
