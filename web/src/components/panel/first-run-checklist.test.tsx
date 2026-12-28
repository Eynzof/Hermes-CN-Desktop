// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getDefaultStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  __resetOnboardingStateCacheForTests,
  markOnboardingCompleted,
  readOnboardingState,
  restoreOnboardingChecklist,
} from "@/lib/onboarding-state";
import { composerPrefillAtom } from "@/stores/panel";
import { FirstRunChecklist, FIRST_RUN_PROMPT_CHIPS } from "./first-run-checklist";

const mocks = vi.hoisted(() => ({
  modelInfo: { model: "deepseek-v4-flash", provider: "deepseek" } as { model?: string; provider?: string },
  status: { gateway_platforms: {} } as Record<string, unknown>,
  profiles: [{ name: "default" }] as Array<{ name: string }>,
  provisionChief: { mutate: vi.fn(), isPending: false, error: null as Error | null },
}));

vi.mock("@/hooks/use-config", () => ({
  useModelInfo: () => ({ data: mocks.modelInfo, isLoading: false }),
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({ data: mocks.status }),
}));

vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({
    profiles: mocks.profiles,
    agents: [],
    visible: [],
    hidden: [],
    others: [],
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useProvisionChiefOfStaff: () => mocks.provisionChief,
}));

beforeEach(() => {
  mocks.modelInfo = { model: "deepseek-v4-flash", provider: "deepseek" };
  mocks.status = { gateway_platforms: {} };
  mocks.profiles = [{ name: "default" }];
  mocks.provisionChief.mutate.mockClear();
  mocks.provisionChief.isPending = false;
  mocks.provisionChief.error = null;
  window.localStorage.clear();
  __resetUiStoreForTests();
  __resetOnboardingStateCacheForTests();
  getDefaultStore().set(composerPrefillAtom, null);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function GuideLocationProbe() {
  const loc = useLocation();
  return <div data-testid="guide-page">{`${loc.pathname}${loc.search}`}</div>;
}

function renderChecklist(sessionsCount = 0) {
  const store = getDefaultStore();
  return render(
    <JotaiProvider store={store}>
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<FirstRunChecklist sessionsCount={sessionsCount} />} />
          <Route path="/guide" element={<GuideLocationProbe />} />
          <Route path="/models" element={<div data-testid="models-page">模型页</div>} />
          <Route path="/im/feishu" element={<div data-testid="im-page">飞书页</div>} />
        </Routes>
      </MemoryRouter>
    </JotaiProvider>,
  );
}

describe("FirstRunChecklist", () => {
  it("auto-checks model step, prefills composer via prompt chips, and permanently hides when dismissed", () => {
    renderChecklist(0);

    expect(screen.getByText("3 步快速上手")).toBeTruthy();
    expect(screen.getByText("已完成 1 / 3")).toBeTruthy();
    expect(screen.getByText("已自动完成")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: new RegExp(FIRST_RUN_PROMPT_CHIPS[0]) }));
    expect(getDefaultStore().get(composerPrefillAtom)?.text).toBe(FIRST_RUN_PROMPT_CHIPS[0]);

    fireEvent.click(screen.getByRole("button", { name: /我知道了，收起/ }));
    expect(screen.queryByTestId("first-run-checklist")).toBeNull();
    expect(readOnboardingState().checklistDismissed).toBe(true);

    restoreOnboardingChecklist();
    expect(readOnboardingState().checklistDismissed).toBe(false);
  });

  it("shows model CTA when unconfigured and hides automatically once all 3 items complete", () => {
    mocks.modelInfo = { model: "", provider: "" };
    renderChecklist(0);
    expect(screen.getByText("已完成 0 / 3")).toBeTruthy();
    expect(screen.getByRole("button", { name: /去接通/ })).toBeTruthy();

    cleanup();
    mocks.modelInfo = { model: "deepseek-v4-flash", provider: "deepseek" };
    mocks.status = {
      gateway_platforms: {
        feishu: { state: "connected", error_code: null, error_message: null, updated_at: null },
      },
    };
    renderChecklist(1);
    expect(screen.queryByTestId("first-run-checklist")).toBeNull();
    expect(readOnboardingState().checklistDismissed).toBe(true);
  });

  it("offers one-click default Chief of Staff enablement once a model is configured and chief-of-staff does not exist", () => {
    renderChecklist(0);
    const btn = screen.getByTestId("checklist-enable-chief-of-staff-btn");
    fireEvent.click(btn);
    expect(mocks.provisionChief.mutate).toHaveBeenCalledTimes(1);

    cleanup();
    mocks.profiles = [{ name: "default" }, { name: "chief-of-staff" }];
    renderChecklist(0);
    expect(screen.queryByTestId("checklist-chief-of-staff-promo")).toBeNull();
  });

  it("navigates to /guide?step=2 (without replay=1) before first-run completion, and uses replay=1 after completion", () => {
    mocks.modelInfo = { model: "", provider: "" };
    renderChecklist(0);
    fireEvent.click(screen.getByRole("button", { name: /去接通/ }));
    expect(screen.getByTestId("guide-page").textContent).toBe("/guide?step=2");

    cleanup();
    markOnboardingCompleted();
    renderChecklist(0);
    fireEvent.click(screen.getByRole("button", { name: /去接通/ }));
    expect(screen.getByTestId("guide-page").textContent).toBe("/guide?replay=1&step=2");
  });
});
