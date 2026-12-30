// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BundledSkillsStatus, SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";

const state = vi.hoisted(() => ({
  skills: [] as SkillInfo[],
  bundled: null as BundledSkillsStatus | null,
  switchBundledMutate: vi.fn(),
  toggleMutateAsync: vi.fn(),
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({
    data: state.skills,
    dataUpdatedAt: 1,
    error: null,
    isError: false,
    isFetching: false,
    isLoading: false,
    refetch: vi.fn(),
  }),
  useToggleSkill: () => ({
    mutate: vi.fn(),
    mutateAsync: state.toggleMutateAsync,
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  }),
  useLockSkill: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useUpdateSkillContent: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useBundledSkills: () => ({ data: state.bundled }),
  useSwitchBundledSkills: () => ({
    mutate: state.switchBundledMutate,
    isPending: false,
    error: null,
  }),
  useCopyBuiltinSkill: () => ({
    error: null,
    isError: false,
    isPending: false,
    mutateAsync: vi.fn(),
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

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useManagementProfile: () => null,
  useProfiles: () => ({
    data: [{ name: "default", path: "/tmp/hermes-default" }],
    isSuccess: true,
  }),
  useSetManagementProfile: () => vi.fn(),
}));

import { SkillsRoute } from "./skills";

const SAMPLE_SKILLS: SkillInfo[] = [
  { name: "apple-notes", description: "Apple Notes", category: "apple", enabled: false, provenance: "bundled" },
  { name: "apple-reminders", description: "Apple Reminders", category: "apple", enabled: false, provenance: "bundled" },
  { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
  { name: "artifacts", description: "Artifacts", category: "productivity", enabled: true, provenance: "bundled" },
];

const SAMPLE_BUNDLED: BundledSkillsStatus = {
  off: false,
  total: 4,
  enabled: 2,
  restore_disabled: [],
  essential: ["artifacts"],
};

function renderSkillsRoute() {
  state.skills = SAMPLE_SKILLS.map((sk) => ({ ...sk }));
  state.bundled = { ...SAMPLE_BUNDLED };
  return render(
    <MemoryRouter initialEntries={["/skills"]}>
      <ConfirmProvider>
        <SkillsRoute />
      </ConfirmProvider>
    </MemoryRouter>,
  );
}

function getGroupToggle(label: string): HTMLButtonElement {
  return screen.getByRole("button", { name: new RegExp(`^${label}`) }) as HTMLButtonElement;
}

function installRafClock() {
  let now = 1_000;
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    callbacks.delete(id);
  });

  return {
    step(dtMs: number) {
      now += dtMs;
      const batch = Array.from(callbacks.values());
      callbacks.clear();
      for (const cb of batch) cb(now);
    },
    advanceBy(totalMs: number, frameMs = 16) {
      let remaining = totalMs;
      while (remaining > 0) {
        const dt = Math.min(frameMs, remaining);
        remaining -= dt;
        this.step(dt);
      }
    },
  };
}

function mockCollapsibleHeight(heightPx: number) {
  return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.parentElement?.hasAttribute("data-collapsible")) {
      return {
        top: 0,
        left: 0,
        bottom: heightPx,
        right: 320,
        width: 320,
        height: heightPx,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    }
    if (this.hasAttribute("data-collapsible")) {
      const parsed = Number.parseFloat(this.style.height);
      const h = Number.isFinite(parsed) ? parsed : heightPx;
      return {
        top: 0,
        left: 0,
        bottom: h,
        right: 320,
        width: 320,
        height: h,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    }
    return {
      top: 0,
      left: 0,
      bottom: 0,
      right: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  state.skills = [];
  state.bundled = null;
  state.switchBundledMutate.mockReset();
  state.toggleMutateAsync.mockReset();
});

describe("SkillsRoute collapsible category groups", () => {
  it("renders a leading lockstep chevron on each group header, defaults aria-expanded=true, and shows group skills", () => {
    renderSkillsRoute();

    const appleToggle = getGroupToggle("苹果生态");
    expect(appleToggle.tagName).toBe("BUTTON");
    expect(appleToggle.getAttribute("aria-expanded")).toBe("true");

    const panelId = appleToggle.getAttribute("aria-controls");
    expect(panelId).toBeTruthy();
    const panel = document.getElementById(panelId!);
    expect(panel).toBeTruthy();
    expect(panel?.getAttribute("data-collapsible")).toBe("true");
    expect(panel?.getAttribute("data-mode")).toBe("reveal");

    const chevron = appleToggle.querySelector('[data-collapsible-chevron="true"]');
    expect(chevron).toBeTruthy();
    expect(chevron?.getAttribute("data-lockstep")).toBe("true");
    expect(appleToggle.firstElementChild).toBe(chevron);

    expect(within(panel!).getByText("Apple Notes 备忘录")).toBeTruthy();
    expect(within(panel!).getByText("Apple 提醒事项")).toBeTruthy();

    const prodPanel = document.getElementById(getGroupToggle("效率工具").getAttribute("aria-controls")!)!;
    expect(within(prodPanel).getByText("地图")).toBeTruthy();
  });

  it("toggles only the clicked category group collapsed and expanded again without affecting sibling groups", () => {
    renderSkillsRoute();

    const appleToggle = getGroupToggle("苹果生态");
    const prodToggle = getGroupToggle("效率工具");
    const applePanelId = appleToggle.getAttribute("aria-controls")!;
    const prodPanelId = prodToggle.getAttribute("aria-controls")!;

    fireEvent.click(appleToggle);
    expect(appleToggle.getAttribute("aria-expanded")).toBe("false");
    expect(prodToggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(applePanelId)).toBeNull();
    expect(within(document.getElementById(prodPanelId)!).getByText("地图")).toBeTruthy();

    fireEvent.click(appleToggle);
    expect(appleToggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(document.getElementById(applePanelId)!).getByText("Apple 提醒事项")).toBeTruthy();
  });

  it("invokes onSwitch when clicking CategorySwitch without toggling collapse and without nesting buttons", () => {
    renderSkillsRoute();

    const appleToggle = getGroupToggle("苹果生态");
    const applePanelId = appleToggle.getAttribute("aria-controls")!;
    const appleSwitch = screen.getByRole("button", { name: "开启「苹果生态」整组" });

    // Strict sibling semantics: never nest <button> inside <button>.
    expect(appleToggle.contains(appleSwitch)).toBe(false);
    expect(appleSwitch.contains(appleToggle)).toBe(false);
    expect(appleToggle.parentElement).toBe(appleSwitch.parentElement);

    // Click while expanded: triggers onSwitch, keeps group expanded.
    fireEvent.click(appleSwitch);
    expect(state.switchBundledMutate).toHaveBeenCalledTimes(1);
    expect(state.switchBundledMutate).toHaveBeenCalledWith({
      action: "enable",
      names: ["apple-notes", "apple-reminders"],
    });
    expect(appleToggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(document.getElementById(applePanelId)!).getByText("Apple 提醒事项")).toBeTruthy();

    // Collapse group, then click CategorySwitch: triggers onSwitch, keeps group collapsed.
    fireEvent.click(appleToggle);
    expect(appleToggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(appleSwitch);
    expect(state.switchBundledMutate).toHaveBeenCalledTimes(2);
    expect(appleToggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(applePanelId)).toBeNull();
  });

  it("temporarily force-expands collapsed matching groups while searching and restores collapsed state when search clears", () => {
    renderSkillsRoute();

    const appleToggle = getGroupToggle("苹果生态");
    const applePanelId = appleToggle.getAttribute("aria-controls")!;
    fireEvent.click(appleToggle);
    expect(appleToggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(applePanelId)).toBeNull();

    const searchInput = screen.getByPlaceholderText("搜索技能名称或描述…");
    fireEvent.change(searchInput, { target: { value: "提醒事项" } });

    const matchedToggle = getGroupToggle("苹果生态");
    const matchedPanelId = matchedToggle.getAttribute("aria-controls")!;
    expect(matchedToggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(document.getElementById(matchedPanelId)!).getByText("Apple 提醒事项")).toBeTruthy();

    // Toggling during search only affects the active query and never overwrites the saved collapsed state.
    fireEvent.click(matchedToggle);
    expect(matchedToggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(matchedToggle);
    expect(matchedToggle.getAttribute("aria-expanded")).toBe("true");

    // Clearing search restores the user's prior collapsed state without overwriting it.
    fireEvent.change(searchInput, { target: { value: "" } });
    const restoredAppleToggle = getGroupToggle("苹果生态");
    expect(restoredAppleToggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(restoredAppleToggle.getAttribute("aria-controls")!)).toBeNull();
    const prodToggle = getGroupToggle("效率工具");
    expect(prodToggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(document.getElementById(prodToggle.getAttribute("aria-controls")!)!).getByText("地图")).toBeTruthy();
  });

  it("drives Monoid reveal animation frames (closing -> closed, opening -> open) with lockstep --disclosure-progress", () => {
    const clock = installRafClock();
    mockCollapsibleHeight(220);

    renderSkillsRoute();

    const appleToggle = getGroupToggle("苹果生态");
    const headEl = appleToggle.parentElement as HTMLElement;
    const panelId = appleToggle.getAttribute("aria-controls")!;
    const panel = document.getElementById(panelId)!;

    expect(headEl.style.getPropertyValue("--disclosure-progress")).toBe("1");
    expect(panel.dataset.state).toBe("open");

    // Start closing animation
    fireEvent.click(appleToggle);
    expect(panel.dataset.state).toBe("closing");
    expect(Number(panel.dataset.durationMs)).toBeGreaterThan(0);

    act(() => {
      clock.advanceBy(80, 16);
    });
    const midCloseProgress = Number.parseFloat(headEl.style.getPropertyValue("--disclosure-progress"));
    expect(midCloseProgress).toBeGreaterThan(0);
    expect(midCloseProgress).toBeLessThan(1);

    act(() => {
      clock.advanceBy(800, 16);
    });
    expect(headEl.style.getPropertyValue("--disclosure-progress")).toBe("0");
    expect(document.getElementById(panelId)).toBeNull();

    // Start opening animation
    fireEvent.click(appleToggle);
    const reopeningPanel = document.getElementById(panelId)!;
    expect(reopeningPanel).toBeTruthy();
    expect(reopeningPanel.dataset.state).toBe("opening");

    act(() => {
      clock.advanceBy(80, 16);
    });
    const midOpenProgress = Number.parseFloat(headEl.style.getPropertyValue("--disclosure-progress"));
    expect(midOpenProgress).toBeGreaterThan(0);
    expect(midOpenProgress).toBeLessThan(1);

    act(() => {
      clock.advanceBy(800, 16);
    });
    expect(reopeningPanel.dataset.state).toBe("open");
    expect(headEl.style.getPropertyValue("--disclosure-progress")).toBe("1");
  });
});
