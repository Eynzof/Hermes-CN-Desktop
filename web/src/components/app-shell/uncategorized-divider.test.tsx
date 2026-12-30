// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UncategorizedDivider } from "./uncategorized-divider";

afterEach(cleanup);

describe("UncategorizedDivider: 侧栏不再暴露「整理」入口，保留未归类/排序/新建/折叠功能", () => {
  it("展开态与分析态均不渲染整理按钮和整理提示，并保留按时间排序、新建对话与折叠按钮", () => {
    const onToggleCollapsed = vi.fn();
    const onNewChat = vi.fn();
    const onResetOrder = vi.fn();
    const onTriggerOrganize = vi.fn();
    const onCancelOrganize = vi.fn();

    const { rerender } = render(
      <UncategorizedDivider
        collapsed={false}
        count={4}
        isAnalyzing={false}
        canOrganize
        hasCustomOrder
        onToggleCollapsed={onToggleCollapsed}
        onTriggerOrganize={onTriggerOrganize}
        onCancelOrganize={onCancelOrganize}
        onNewChat={onNewChat}
        onResetOrder={onResetOrder}
      />,
    );

    expect(screen.queryByTestId("uncategorized-organize-btn")).toBeNull();
    expect(screen.queryByTestId("uncategorized-organize-spinner")).toBeNull();
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(screen.queryByText("整理")).toBeNull();
    expect(screen.queryByText("一键整理")).toBeNull();

    // Sort reset, new chat, and collapse controls stay intact
    fireEvent.click(screen.getByRole("button", { name: "按时间排序" }));
    expect(onResetOrder).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("uncategorized-new-chat-btn"));
    expect(onNewChat).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("uncategorized-chevron-btn"));
    expect(onToggleCollapsed).toHaveBeenCalledTimes(1);

    // Even if legacy isAnalyzing prop is true, no organize button is exposed
    rerender(
      <UncategorizedDivider
        collapsed={false}
        count={4}
        isAnalyzing
        canOrganize
        onToggleCollapsed={onToggleCollapsed}
        onTriggerOrganize={onTriggerOrganize}
        onCancelOrganize={onCancelOrganize}
        onNewChat={onNewChat}
      />,
    );
    expect(screen.queryByTestId("uncategorized-organize-btn")).toBeNull();
    expect(screen.queryByTestId("uncategorized-organize-spinner")).toBeNull();
    expect(onTriggerOrganize).not.toHaveBeenCalled();
    expect(onCancelOrganize).not.toHaveBeenCalled();
  });

  it("折叠态正常展示未归类胶囊、计数、告警徽标与新建对话按钮", () => {
    const onToggleCollapsed = vi.fn();
    render(
      <UncategorizedDivider
        collapsed
        count={3}
        alertCount={1}
        hasErrorAlert
        isAnalyzing={false}
        canOrganize
        onToggleCollapsed={onToggleCollapsed}
        onTriggerOrganize={vi.fn()}
        onCancelOrganize={vi.fn()}
        onNewChat={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("uncategorized-organize-btn")).toBeNull();
    expect(screen.getByText("未归类")).toBeTruthy();
    expect(screen.getByTestId("uncategorized-count").textContent).toBe("3");
    expect(screen.getByTestId("uncategorized-alert-badge")).toBeTruthy();
    expect(screen.getByTestId("uncategorized-new-chat-btn")).toBeTruthy();
    fireEvent.click(screen.getByTestId("uncategorized-divider-toggle"));
    expect(onToggleCollapsed).toHaveBeenCalledTimes(1);
  });
});
