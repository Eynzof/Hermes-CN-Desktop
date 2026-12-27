// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getDefaultStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  __resetOnboardingStateCacheForTests,
  readOnboardingState,
  restoreOnboardingChecklist,
} from "@/lib/onboarding-state";
import { composerPrefillAtom } from "@/stores/panel";
import { FirstRunChecklist, FIRST_RUN_PROMPT_CHIPS } from "./first-run-checklist";

const mocks = vi.hoisted(() => ({
  modelInfo: { model: "deepseek-v4-flash", provider: "deepseek" } as { model?: string; provider?: string },
  status: { gateway_platforms: {} } as Record<string, unknown>,
}));

vi.mock("@/hooks/use-config", () => ({
  useModelInfo: () => ({ data: mocks.modelInfo, isLoading: false }),
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({ data: mocks.status }),
}));

beforeEach(() => {
  mocks.modelInfo = { model: "deepseek-v4-flash", provider: "deepseek" };
  mocks.status = { gateway_platforms: {} };
  window.localStorage.clear();
  __resetUiStoreForTests();
  __resetOnboardingStateCacheForTests();
  getDefaultStore().set(composerPrefillAtom, null);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderChecklist(sessionsCount = 0) {
  const store = getDefaultStore();
  return render(
    <JotaiProvider store={store}>
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<FirstRunChecklist sessionsCount={sessionsCount} />} />
          <Route path="/guide" element={<div data-testid="guide-page">引导页</div>} />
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
});
