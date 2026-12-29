// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetDemoFlagForTests,
  emitDemoNotice,
  hasDemoUrlParam,
  setDemoModeSnapshotInternal,
} from "@/demo/flag";
import { DemoModeBanner } from "@/demo/components/demo-mode-banner";
import { DemoTourChip } from "@/demo/components/demo-tour-chip";
import { StepWelcome } from "@/components/onboarding/step-welcome";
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
  });

  it("detects ?demo=1 in both search and hash URLs", () => {
    expect(hasDemoUrlParam({ search: "?demo=1", hash: "" })).toBe(true);
    expect(hasDemoUrlParam({ search: "?foo=bar&demo=true", hash: "" })).toBe(true);
    expect(hasDemoUrlParam({ search: "", hash: "#/tasks/x?demo=1" })).toBe(true);
    expect(hasDemoUrlParam({ search: "?demo=0", hash: "#/guide" })).toBe(false);
    expect(hasDemoUrlParam({ search: "", hash: "" })).toBe(false);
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
});
