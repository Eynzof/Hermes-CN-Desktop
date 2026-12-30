// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetDemoFlagForTests,
  emitDemoNotice,
  hasDemoUrlParam,
  normalizeDemoExitPath,
  setDemoModeSnapshotInternal,
} from "@/demo/flag";
import { DemoModeRouterHost } from "@/demo/demo-mode-root";
import { DemoModeBanner } from "@/demo/components/demo-mode-banner";
import { DemoTourChip } from "@/demo/components/demo-tour-chip";
import { StepWelcome } from "@/components/onboarding/step-welcome";
import { OfflineShell } from "@/routes/offline-shell";
import { __resetUiStoreForTests } from "@/lib/ui-store";

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

describe("Demo Mode UI chrome & entry points", () => {
  beforeEach(() => {
    __resetDemoFlagForTests();
    __resetUiStoreForTests();
    mockNavigate.mockReset();
  });

  afterEach(() => {
    cleanup();
    __resetDemoFlagForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("detects ?demo=1 in both search and hash URLs and normalizes exit targets safely", () => {
    expect(hasDemoUrlParam({ search: "?demo=1", hash: "" })).toBe(true);
    expect(hasDemoUrlParam({ search: "?foo=bar&demo=true", hash: "" })).toBe(true);
    expect(hasDemoUrlParam({ search: "", hash: "#/tasks/x?demo=1" })).toBe(true);
    expect(hasDemoUrlParam({ search: "?demo=0", hash: "#/guide" })).toBe(false);
    expect(hasDemoUrlParam({ search: "", hash: "" })).toBe(false);

    expect(normalizeDemoExitPath("/models#moa")).toBe("/models#moa");
    expect(normalizeDemoExitPath("/guide?step=2#top")).toBe("/guide?step=2#top");
    expect(normalizeDemoExitPath("")).toBe("/");
    expect(normalizeDemoExitPath("?demo=1#moa")).toBe("/#moa");
    expect(normalizeDemoExitPath("/guide?")).toBe("/guide");
    expect(normalizeDemoExitPath("/guide#")).toBe("/guide");
    expect(normalizeDemoExitPath("models#moa")).toBe("/models#moa");
    expect(normalizeDemoExitPath("//evil.com/phish")).toBe("/");
    expect(normalizeDemoExitPath("https://evil.com/phish")).toBe("/");
    expect(normalizeDemoExitPath("/tasks/demo-dev-feature?panel=artifacts#top")).toBe("/");
  });

  it("renders DemoModeBanner with clear offline label, notice strip, and configure-model CTA when unconfigured", () => {
    setDemoModeSnapshotInternal({
      active: true,
      tourOpen: true,
      entryContext: {
        returnPath: "/guide",
        enteredFromGuide: true,
        hadConfiguredModel: false,
      },
    });

    const { rerender } = render(
      <MemoryRouter initialEntries={["/tasks/demo-dev-feature"]}>
        <DemoModeBanner />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("demo-mode-banner")).toBeTruthy();
    expect(screen.getByText("演示模式")).toBeTruthy();
    expect(screen.getByText(/数据仅在内存中模拟/)).toBeTruthy();
    const tourBtn = screen.getByTestId("demo-banner-tour-btn");
    expect(tourBtn.textContent).toContain("收起导览");
    fireEvent.click(tourBtn);
    expect(tourBtn.textContent).toContain("导览");
    expect(tourBtn.textContent).not.toContain("收起");
    expect(screen.getByRole("button", { name: "重置演示" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "去配置模型" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "退出演示" })).toBeTruthy();

    emitDemoNotice("演示模式不写入真实密钥");
    rerender(
      <MemoryRouter initialEntries={["/tasks/demo-dev-feature"]}>
        <DemoModeBanner />
      </MemoryRouter>,
    );
    expect(screen.getByText("演示模式不写入真实密钥")).toBeTruthy();
  });

  it("hides the unreachable model route when the real backend is offline", async () => {
    vi.stubGlobal("__HERMES_RUNTIME__", { backendReady: false });
    setDemoModeSnapshotInternal({
      active: true,
      entryContext: { returnPath: "/", enteredFromGuide: false, hadConfiguredModel: false },
    });
    render(<MemoryRouter><DemoModeBanner /></MemoryRouter>);
    expect(screen.queryByRole("button", { name: "去配置模型" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "退出演示" }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith("/", { replace: true }));
    expect(mockNavigate).not.toHaveBeenCalledWith("/models", expect.anything());
  });

  it.each([[false, "正在返回 PE 模式…"], [true, "正在返回工作台…"]] as const)(
    "uses the live destination when leaving a demo (backendReady=%s)",
    (backendReady, expected) => {
      vi.stubGlobal("__HERMES_RUNTIME__", { backendReady });
      setDemoModeSnapshotInternal({ active: false, exiting: true, exitingTargetPath: "/" });
      render(<MemoryRouter><DemoModeRouterHost renderApp={() => null} /></MemoryRouter>);
      expect(screen.getByRole("status").textContent).toBe(expected);
    },
  );

  it("renders 5-stop collapsible DemoTourChip and navigates across scenario stops", () => {
    setDemoModeSnapshotInternal({
      active: true,
      tourOpen: true,
      entryContext: { returnPath: "/", enteredFromGuide: false, hadConfiguredModel: true },
    });

    render(
      <MemoryRouter initialEntries={["/tasks/demo-dev-feature"]}>
        <DemoTourChip />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("demo-tour-chip")).toBeTruthy();
    expect(screen.getAllByRole("tab")).toHaveLength(5);
    expect(screen.getByText("研发与产物")).toBeTruthy();
    expect(screen.getByText("办公与配图")).toBeTruthy();
    expect(screen.getByText("群聊与智能体")).toBeTruthy();
    expect(screen.getByText("看板与定时")).toBeTruthy();
    expect(screen.getByText("能力与记忆")).toBeTruthy();

    fireEvent.click(screen.getByTestId("demo-tour-next-btn"));
    expect(mockNavigate).toHaveBeenCalledWith("/tasks/demo-visual-cover");

    // LOW-02: /plugins maps to stop 5 (能力与记忆), never falling back to stop 1 (研发与产物)
    cleanup();
    render(
      <MemoryRouter initialEntries={["/plugins"]}>
        <DemoTourChip />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("demo-tour-stop-capabilities").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("demo-tour-stop-dev").getAttribute("aria-selected")).toBe("false");
  });

  it("exposes 「先逛逛演示模式」 entry button on onboarding StepWelcome", () => {
    const onEnterDemo = vi.fn();
    render(
      <StepWelcome
        backendReady={true}
        replay={false}
        onStart={vi.fn()}
        onEnterDemo={onEnterDemo}
        onOpenExternalConnection={vi.fn()}
        onOpenCommunity={vi.fn()}
      />,
    );

    const demoBtn = screen.getByRole("button", { name: /先逛逛演示模式/ });
    expect(demoBtn).toBeTruthy();
    fireEvent.click(demoBtn);
    expect(onEnterDemo).toHaveBeenCalledTimes(1);
  });

  it("P0-3, P0-4 & P1-5: tour chip is in-flow (no position:fixed), banner aligns toolbar clearance, and buttons lock font-weight:500", () => {
    const tourCss = readFileSync(
      resolve(__dirname, "../components/demo-tour-chip.module.css"),
      "utf8",
    );
    const bannerCss = readFileSync(
      resolve(__dirname, "../components/demo-mode-banner.module.css"),
      "utf8",
    );

    // P0-3: never fixed bottom overlay
    expect(tourCss).not.toMatch(/position\s*:\s*fixed/);
    // P0-4: aligns ConnectionTargetNotice geometry & toolbar clearance
    expect(bannerCss).toContain("min-height: 48px");
    expect(bannerCss).toContain("calc(var(--h-floating-toolbar-w, 220px) + 24px)");
    expect(bannerCss).toContain("overflow-x: hidden");
    // P1-5: no 500 -> 600 font-weight jump on interactive buttons
    expect(tourCss).not.toMatch(/font-weight\s*:\s*(600|700)/);
    expect(bannerCss).not.toMatch(/font-weight\s*:\s*(600|700)/);
  });

  it("P2: OfflineShell renders demo mode entry button on managed-unreachable and external-backend recovery screens", () => {
    const reasons = [
      "managed-backend-unreachable",
      "external-backend-auth-required",
      "external-backend-unreachable",
      "external-backend-incompatible",
    ] as const;

    for (const reason of reasons) {
      (window as unknown as { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
        platform: "tauri",
        managed: true,
        backendReady: false,
        backendRecoveryReason: reason,
        dashboardApiBaseUrl: "http://127.0.0.1:9120",
      };
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/"]}>
            <OfflineShell />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      expect(screen.getByTestId("offline-enter-demo-btn")).toBeTruthy();
      cleanup();
    }
    delete (window as unknown as { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  });
});
