// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import type { SessionVisualState } from "@/lib/session-activity";
import { sidebarCollapsedAtom, sidebarPeekingAtom } from "@/stores/sidebar-collapse";
import { ARCHIVE_COUNTDOWN_MS } from "./use-pending-archive-queue";
import { WorkbenchSessionRow } from "./workbench-session-row";

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id: "sess-row-1",
    title: "排查会话归档交互",
    model: "claude-opus-5-6",
    started_at: nowSec - 3600,
    ended_at: nowSec - 2580,
    last_active: nowSec - 2580, // 43 minutes ago
    message_count: 6,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    ...overrides,
  };
}

const completedVisual: SessionVisualState = {
  status: "completed",
  pendingHumanCount: 0,
  pendingApprovalCount: 0,
  waitingTaskCount: 0,
  interrupted: false,
};

afterEach(() => {
  cleanup();
});

describe("WorkbenchSessionRow", () => {
  it("never renders relative time text in standard or compact modes and keeps model icon clean", () => {
    const sess = makeSession();

    const { container, rerender } = render(
      <WorkbenchSessionRow
        session={sess}
        visualState={completedVisual}
        active={false}
        summary="已汇总 12 项高优反馈"
        displayMode="standard"
        pinned={false}
        allowQuickArchive
        onClick={vi.fn()}
        onQuickArchive={vi.fn()}
      />,
    );

    expect(container.querySelector("[data-hover-time]")).toBeNull();
    expect(container.textContent).not.toMatch(/分钟前|小时前|刚刚/);
    const standardBrand = container.querySelector('[data-model-badge="true"]');
    expect(standardBrand).not.toBeNull();
    expect(standardBrand?.getAttribute("data-brand-kind")).toBe("icon");

    rerender(
      <WorkbenchSessionRow
        session={sess}
        visualState={completedVisual}
        active={false}
        summary="已汇总 12 项高优反馈"
        displayMode="compact"
        pinned={false}
        allowQuickArchive
        onClick={vi.fn()}
        onQuickArchive={vi.fn()}
      />,
    );

    expect(container.querySelector("[data-hover-time]")).toBeNull();
    expect(container.textContent).not.toMatch(/分钟前|小时前|刚刚/);
    const compactBrand = container.querySelector('[data-model-badge="true"]');
    expect(compactBrand).not.toBeNull();
    expect(compactBrand?.getAttribute("data-brand-kind")).toBe("icon");

    // Text fallback & MoA badges keep data-brand-kind="badge" so pill layout stays untouched.
    rerender(
      <WorkbenchSessionRow
        session={makeSession({ model: "custom-internal-model" })}
        visualState={completedVisual}
        active={false}
        summary="未知品牌模型"
        displayMode="standard"
        pinned={false}
        onClick={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-model-badge="true"]')?.getAttribute("data-brand-kind")).toBe("badge");
  });

  it("renders in-place archive countdown tray in standard and compact modes and invokes onCancelArchive", () => {
    const sess = makeSession();
    const onClick = vi.fn();
    const onCancelArchive = vi.fn();

    const { container, rerender } = render(
      <WorkbenchSessionRow
        session={sess}
        visualState={completedVisual}
        active={false}
        summary="已汇总 12 项高优反馈"
        displayMode="standard"
        pinned={false}
        allowQuickArchive
        pendingArchive={{
          sessionId: sess.id,
          startedAt: Date.now(),
          durationMs: ARCHIVE_COUNTDOWN_MS,
          phase: "countdown",
          remainingSec: 4,
        }}
        onClick={onClick}
        onCancelArchive={onCancelArchive}
      />,
    );

    const tray = container.querySelector('[data-archive-undo-tray="true"]') as HTMLElement;
    expect(tray).not.toBeNull();
    expect(tray.getAttribute("data-archive-phase")).toBe("countdown");
    expect(tray.textContent).toContain("即将归档");
    expect(tray.textContent).toContain("4s");
    expect(tray.textContent).toContain("排查会话归档交互");

    const slide = container.querySelector('[data-archived-slide="true"]');
    expect(slide).not.toBeNull();

    const undoBtn = screen.getByRole("button", { name: "撤销归档「排查会话归档交互」" });
    fireEvent.click(undoBtn);
    expect(onCancelArchive).toHaveBeenCalledWith(sess);
    expect(onClick).not.toHaveBeenCalled();

    // Compact mode renders compact tray and collapsing phase disables undo button
    rerender(
      <WorkbenchSessionRow
        session={sess}
        visualState={completedVisual}
        active={false}
        summary="已汇总 12 项高优反馈"
        displayMode="compact"
        pinned={false}
        allowQuickArchive
        pendingArchive={{
          sessionId: sess.id,
          startedAt: Date.now(),
          durationMs: ARCHIVE_COUNTDOWN_MS,
          phase: "collapsing",
          remainingSec: 0,
        }}
        onClick={onClick}
        onCancelArchive={onCancelArchive}
      />,
    );

    const compactTray = container.querySelector('[data-archive-undo-tray="true"]') as HTMLElement;
    expect(compactTray.getAttribute("data-display-mode")).toBe("compact");
    expect(compactTray.getAttribute("data-archive-phase")).toBe("collapsing");
    const disabledUndoBtn = container.querySelector(
      'button[data-archive-undo-btn="true"]',
    ) as HTMLButtonElement;
    expect(disabledUndoBtn.disabled).toBe(true);
  });

  it("renders MoA · <preset> badge instead of bare default for MoA sessions in standard and compact modes", () => {
    const defaultMoaSession = makeSession({
      id: "sess-moa-default",
      title: "联合评审测试",
      model: "default",
    });

    const { container, rerender } = render(
      <WorkbenchSessionRow
        session={defaultMoaSession}
        visualState={completedVisual}
        active={false}
        summary="已完成评审"
        displayMode="standard"
        pinned={false}
        onClick={vi.fn()}
      />,
    );

    const badge = container.querySelector('[data-moa-badge="true"]') as HTMLElement;
    expect(badge).not.toBeNull();
    expect(badge.textContent).toBe("MoA · default");
    expect(badge.getAttribute("title")).toBe("MoA · default");

    const customMoaSession = makeSession({
      id: "sess-moa-custom",
      title: "Neon + Astra 架构复核",
      model: "Neon x Astra",
      provider: "moa",
    });
    rerender(
      <WorkbenchSessionRow
        session={customMoaSession}
        visualState={completedVisual}
        active={false}
        summary="正在综合参考意见…"
        displayMode="compact"
        pinned={false}
        moaPresetNames={new Set(["default", "Neon x Astra"])}
        onClick={vi.fn()}
      />,
    );

    const customBadge = container.querySelector('[data-moa-badge="true"]') as HTMLElement;
    expect(customBadge).not.toBeNull();
    expect(customBadge.textContent).toBe("MoA · Neon x Astra");
    expect(customBadge.getAttribute("title")).toBe("MoA · Neon x Astra");
  });

  it("renders status icon without native title attributes and portals custom tooltip to document.body", () => {
    const sess = makeSession();

    const { container } = render(
      <WorkbenchSessionRow
        session={sess}
        visualState={completedVisual}
        active={false}
        summary="报告已生成并同步登记"
        displayMode="standard"
        pinned={false}
        allowQuickArchive
        onClick={vi.fn()}
        onQuickArchive={vi.fn()}
      />,
    );

    const statusIcon = container.querySelector(
      '[data-session-status="recommended_archive"]',
    ) as HTMLElement;
    expect(statusIcon).not.toBeNull();
    expect(statusIcon.getAttribute("role")).toBe("img");
    expect(statusIcon.getAttribute("aria-label")).toBe("推荐归档");
    // No native HTML title attribute on the icon or any of its ancestors (prevents macOS WebKit tooltip conflict)
    expect(statusIcon.hasAttribute("title")).toBe(false);
    let ancestor: HTMLElement | null = statusIcon.parentElement;
    while (ancestor) {
      expect(ancestor.hasAttribute("title")).toBe(false);
      ancestor = ancestor.parentElement;
    }

    // Closed by default
    expect(document.body.querySelector('[data-status-tooltip="true"]')).toBeNull();

    // Hover opens tooltip portaled directly under document.body (outside .rowSlot)
    fireEvent.mouseEnter(statusIcon);
    const hoveredTooltip = screen.getByRole("tooltip");
    expect(hoveredTooltip.parentElement).toBe(document.body);
    expect(container.contains(hoveredTooltip)).toBe(false);
    expect(hoveredTooltip.textContent).toBe("推荐归档");
    expect(statusIcon.getAttribute("aria-describedby")).toBe(hoveredTooltip.id);

    // Mouse leave dismisses tooltip immediately
    fireEvent.mouseLeave(statusIcon);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(statusIcon.getAttribute("aria-describedby")).toBeNull();

    // Focus opens tooltip and scroll dismisses it immediately (capture phase)
    fireEvent.focus(statusIcon);
    expect(screen.getByRole("tooltip").textContent).toBe("推荐归档");
    fireEvent.scroll(container);
    expect(screen.queryByRole("tooltip")).toBeNull();

    // Focus + blur dismisses tooltip
    fireEvent.focus(statusIcon);
    expect(screen.getByRole("tooltip").textContent).toBe("推荐归档");
    fireEvent.blur(statusIcon);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("flips portaled status tooltip above the trigger when near the bottom viewport edge", () => {
    const sess = makeSession();
    const origInnerHeight = window.innerHeight;
    const origInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 400 });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 });

    try {
      const { container } = render(
        <WorkbenchSessionRow
          session={sess}
          visualState={completedVisual}
          active={false}
          summary="贴底边界测试"
          displayMode="standard"
          pinned={false}
          onClick={vi.fn()}
        />,
      );

      const statusIcon = container.querySelector(
        '[data-session-status="recommended_archive"]',
      ) as HTMLElement;
      vi.spyOn(statusIcon, "getBoundingClientRect").mockReturnValue({
        x: 24,
        y: 372,
        left: 24,
        top: 372,
        right: 40,
        bottom: 388,
        width: 16,
        height: 16,
        toJSON: () => ({}),
      });

      fireEvent.mouseEnter(statusIcon);
      const tooltipEl = screen.getByRole("tooltip");
      expect(tooltipEl.getAttribute("data-placement")).toBe("top");
      expect(Number.parseInt(tooltipEl.style.top, 10)).toBeLessThan(372);
      expect(Number.parseInt(tooltipEl.style.left, 10)).toBeGreaterThanOrEqual(8);
    } finally {
      Object.defineProperty(window, "innerHeight", { configurable: true, value: origInnerHeight });
      Object.defineProperty(window, "innerWidth", { configurable: true, value: origInnerWidth });
    }
  });

  it("P0-3: reveals portaled title chip only on truncated title hover, anchors clear of quick-archive actions, clamps to viewport, and hides on sidebar collapse", () => {
    const longTitle = "超长会话标题用于验证侧边栏截断后悬停原位向右展开芯片功能";
    const sess = makeSession({ title: longTitle });
    const store = createStore();
    const origInnerWidth = window.innerWidth;
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 240 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 320 });

    try {
      const { container, rerender } = render(
        <JotaiProvider store={store}>
          <WorkbenchSessionRow
            session={sess}
            visualState={completedVisual}
            active={false}
            summary="正文摘要"
            displayMode="standard"
            pinned={false}
            allowQuickArchive
            onClick={vi.fn()}
            onQuickArchive={vi.fn()}
          />
        </JotaiProvider>,
      );

      const row = container.querySelector('[data-session-id="sess-row-1"]') as HTMLElement;
      const titleEl = Array.from(row.querySelectorAll("span")).find(
        (el) => el.textContent === longTitle,
      ) as HTMLElement;
      const archiveBtn = container.querySelector('[data-archive-action="true"]') as HTMLElement;
      expect(titleEl).toBeTruthy();
      expect(archiveBtn).toBeTruthy();

      // 1. Not truncated (scrollWidth <= clientWidth) -> no chip
      Object.defineProperty(titleEl, "clientWidth", { configurable: true, value: 240 });
      Object.defineProperty(titleEl, "scrollWidth", { configurable: true, value: 200 });
      fireEvent.mouseEnter(titleEl);
      expect(document.body.querySelector('[data-testid="session-title-expand-chip"]')).toBeNull();
      fireEvent.mouseLeave(titleEl);

      // 2. Truncated -> hovering row outside titleEl or archiveBtn does NOT open chip
      Object.defineProperty(titleEl, "clientWidth", { configurable: true, value: 140 });
      Object.defineProperty(titleEl, "scrollWidth", { configurable: true, value: 360 });
      vi.spyOn(titleEl, "getBoundingClientRect").mockReturnValue({
        x: 96,
        y: 120,
        left: 96,
        top: 120,
        right: 236,
        bottom: 140,
        width: 140,
        height: 20,
        toJSON: () => ({}),
      });

      fireEvent.mouseEnter(row);
      expect(document.body.querySelector('[data-testid="session-title-expand-chip"]')).toBeNull();

      // Hovering titleEl opens portaled chip strictly above the row (never covering archiveBtn) & clamped to viewport
      fireEvent.mouseEnter(titleEl);
      const chip = document.body.querySelector('[data-testid="session-title-expand-chip"]') as HTMLElement;
      expect(chip).not.toBeNull();
      expect(chip.parentElement).toBe(document.body);
      expect(chip.textContent).toBe(longTitle);
      expect(titleEl.hasAttribute("title")).toBe(false);

      const chipTop = Number.parseInt(chip.style.top, 10);
      const chipLeft = Number.parseInt(chip.style.left, 10);
      const chipMaxWidth = Number.parseInt(chip.style.maxWidth, 10);
      expect(chipTop + 30).toBeLessThanOrEqual(120); // strictly above titleEl / topActions row
      expect(chipLeft).toBeGreaterThanOrEqual(4);
      expect(chipLeft + chipMaxWidth).toBeLessThanOrEqual(240 - 8);

      // Moving pointer onto quick-archive action container immediately hides chip
      fireEvent.mouseEnter(archiveBtn.parentElement!);
      expect(document.body.querySelector('[data-testid="session-title-expand-chip"]')).toBeNull();

      // Dismisses immediately on capture-phase scroll
      fireEvent.mouseEnter(titleEl);
      expect(document.body.querySelector('[data-testid="session-title-expand-chip"]')).not.toBeNull();
      fireEvent.scroll(container);
      expect(document.body.querySelector('[data-testid="session-title-expand-chip"]')).toBeNull();

      // Dismisses immediately when sidebar collapses out of view
      fireEvent.mouseEnter(titleEl);
      expect(document.body.querySelector('[data-testid="session-title-expand-chip"]')).not.toBeNull();
      act(() => {
        store.set(sidebarPeekingAtom, false);
        store.set(sidebarCollapsedAtom, true);
      });
      expect(document.body.querySelector('[data-testid="session-title-expand-chip"]')).toBeNull();

      // Re-expand and verify contextMenuOpen dismisses chip
      act(() => {
        store.set(sidebarCollapsedAtom, false);
      });
      fireEvent.mouseEnter(titleEl);
      expect(document.body.querySelector('[data-testid="session-title-expand-chip"]')).not.toBeNull();
      rerender(
        <JotaiProvider store={store}>
          <WorkbenchSessionRow
            session={sess}
            visualState={completedVisual}
            active={false}
            summary="正文摘要"
            displayMode="standard"
            pinned={false}
            allowQuickArchive
            contextMenuOpen
            onClick={vi.fn()}
            onQuickArchive={vi.fn()}
          />
        </JotaiProvider>,
      );
      expect(document.body.querySelector('[data-testid="session-title-expand-chip"]')).toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: origInnerWidth });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: origInnerHeight });
    }
  });

  it("H270d RC3-BLK-01: clicking the more-actions button passes anchorTop (rect.top) to onOpenMenu", () => {
    const sess = makeSession();
    const onOpenMenu = vi.fn();
    const { container } = render(
      <WorkbenchSessionRow
        session={sess}
        visualState={completedVisual}
        active={false}
        summary="底部行菜单测试"
        displayMode="standard"
        pinned={false}
        onClick={vi.fn()}
        onOpenMenu={onOpenMenu}
      />,
    );

    const moreBtn = container.querySelector('button[data-more-action="true"]') as HTMLElement;
    expect(moreBtn).not.toBeNull();
    vi.spyOn(moreBtn, "getBoundingClientRect").mockReturnValue({
      x: 224,
      y: 604,
      left: 224,
      top: 604,
      right: 248,
      bottom: 628,
      width: 24,
      height: 24,
      toJSON: () => ({}),
    });

    fireEvent.click(moreBtn);
    expect(onOpenMenu).toHaveBeenCalledWith(sess, 224, 632, 604);
  });
});
