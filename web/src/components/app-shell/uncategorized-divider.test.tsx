// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UncategorizedDivider } from "./uncategorized-divider";

afterEach(cleanup);

describe("H261 Item 7: UncategorizedDivider analyzing spinner layout & cancel interaction", () => {
  it("renders inline spinner with '整理中' text (no close-icon overlap), preserves '取消整理' label/tooltip, and cancels on click", () => {
    const onTriggerOrganize = vi.fn();
    const onCancelOrganize = vi.fn();

    render(
      <UncategorizedDivider
        collapsed={false}
        count={4}
        isAnalyzing
        canOrganize
        onToggleCollapsed={vi.fn()}
        onTriggerOrganize={onTriggerOrganize}
        onCancelOrganize={onCancelOrganize}
        onNewChat={vi.fn()}
      />,
    );

    const btn = screen.getByTestId("uncategorized-organize-btn");
    expect(btn.getAttribute("data-analyzing")).toBe("true");
    expect(btn.getAttribute("aria-label")).toBe("取消整理");
    expect(btn.getAttribute("aria-busy")).toBe("true");
    expect(btn.textContent).toBe("整理中");
    expect(btn.querySelector('[data-testid="uncategorized-organize-spinner"]')).toBeTruthy();
    expect(btn.querySelector("svg")).toBeNull();
    expect(screen.getByRole("tooltip").textContent).toBe("取消整理");

    fireEvent.click(btn);
    expect(onCancelOrganize).toHaveBeenCalledTimes(1);
    expect(onTriggerOrganize).not.toHaveBeenCalled();
  });

  it("renders idle '整理' state and triggers organize on click", () => {
    const onTriggerOrganize = vi.fn();
    const onCancelOrganize = vi.fn();

    render(
      <UncategorizedDivider
        collapsed={false}
        count={4}
        isAnalyzing={false}
        canOrganize
        onToggleCollapsed={vi.fn()}
        onTriggerOrganize={onTriggerOrganize}
        onCancelOrganize={onCancelOrganize}
        onNewChat={vi.fn()}
      />,
    );

    const btn = screen.getByTestId("uncategorized-organize-btn");
    expect(btn.getAttribute("data-analyzing")).toBeNull();
    expect(btn.getAttribute("aria-label")).toBe("一键整理");
    expect(btn.textContent).toBe("整理");
    expect(btn.querySelector('[data-testid="uncategorized-organize-spinner"]')).toBeNull();

    fireEvent.click(btn);
    expect(onTriggerOrganize).toHaveBeenCalledTimes(1);
    expect(onCancelOrganize).not.toHaveBeenCalled();
  });
});
