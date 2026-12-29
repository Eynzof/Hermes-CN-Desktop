// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { featureEnabled, type FeatureSpec } from "@/lib/features";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { ExperimentalSection } from "./experimental-section";

beforeEach(() => {
  __resetUiStoreForTests();
});

afterEach(() => {
  cleanup();
  __resetUiStoreForTests();
});

describe("ExperimentalSection (1.16)", () => {
  it("renders registered experimental switches, persists toggles, and resets overrides", () => {
    render(<ExperimentalSection testChannel={false} />);

    expect(screen.getByTestId("experimental-features-section")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "实验性功能" })).toBeTruthy();
    expect(screen.queryByTestId("experimental-features-reset-btn")).toBeNull();

    const freezeRow = screen.getByTestId("experimental-feature-row-sidebarHoverFreeze");
    expect(freezeRow.textContent).toContain("侧边栏悬停冻结排序");
    expect(freezeRow.textContent).toContain("关闭后立即恢复原有实时重排行为");

    fireEvent.click(within(freezeRow).getByRole("button", { name: "关闭" }));
    expect(featureEnabled("sidebarHoverFreeze", { testChannel: false })).toBe(false);

    const resetBtn = screen.getByTestId("experimental-features-reset-btn");
    fireEvent.click(resetBtn);
    expect(featureEnabled("sidebarHoverFreeze", { testChannel: false })).toBe(true);
    expect(screen.queryByTestId("experimental-features-reset-btn")).toBeNull();
  });

  it("hides completely when zero experimental items are visible for the active channel", () => {
    const betaOnlyRegistry: Record<string, FeatureSpec> = {
      previewKanban: {
        stage: "experimental",
        betaOnly: true,
        title: "会话自动看板",
        description: "按会话实时状态自动分列",
        revertNote: "关闭后立即恢复列表视图。",
      },
    };

    const { container, rerender } = render(
      <ExperimentalSection registry={betaOnlyRegistry} testChannel={false} />,
    );
    expect(container.firstChild).toBeNull();

    rerender(<ExperimentalSection registry={betaOnlyRegistry} testChannel={true} />);
    expect(screen.getByTestId("experimental-feature-row-previewKanban")).toBeTruthy();
    expect(screen.getByText("测试渠道")).toBeTruthy();
  });
});
