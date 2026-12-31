// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "./chat-types";
import {
  HOVER_CLOSE_DELAY_MS,
  HOVER_OPEN_DELAY_MS,
  TICK_ACTIVE_PX,
  TICK_PEAK_PX,
  TurnNavigator,
  buildTurnNavigatorItems,
  computeTickBasePx,
  computeTickWaveWeight,
  computeTickWidthPx,
  createActiveTurnStore,
  filterTurnNavigatorItems,
  formatTurnDayGroup,
  formatTurnTime,
  groupTurnsByDay,
  stepTurnId,
  type TurnNavigatorItem,
} from "./turn-navigator";

beforeEach(() => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  return () => platform.mockRestore();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function makeTurn(index: number, overrides: Partial<TurnNavigatorItem> = {}): TurnNavigatorItem {
  const base = new Date(2026, 11, 27, 12, 19 + index).getTime();
  return {
    id: `turn-${index + 1}`,
    index,
    createdAt: base,
    summary: `第 ${index + 1} 轮测试消息内容`,
    searchText: `第 ${index + 1} 轮测试消息内容`,
    ...overrides,
  };
}

describe("buildTurnNavigatorItems & wave math", () => {
  it("normalizes user prompts, supports image/file fallbacks, and indexes assistant reply summaries", () => {
    const messages: ChatMessage[] = [
      { id: "u1", role: "user", createdAt: 1_700_000_000_000, text: "  第一轮\n\n  检查产物库圆角  " },
      { id: "a1", role: "assistant", createdAt: 1_700_000_005_000, text: "已完成 16:10 缩略图画廊与软圆角 Token 改造。" },
      { id: "skill", role: "user", createdAt: 1_700_000_010_000, text: "[IMPORTANT: skill]" },
      {
        id: "u2",
        role: "user",
        createdAt: 1_700_000_020_000,
        images: [{ url: "https://example.test/shot.png", mimeType: "image/png" }],
      },
      {
        id: "u3",
        role: "user",
        createdAt: 1_700_000_030_000,
        images: [{ url: "https://example.test/spec.pdf", mimeType: "application/pdf" }],
      },
      { id: "u4", role: "user", createdAt: 1_700_000_040_000, text: "   " },
    ];

    const turns = buildTurnNavigatorItems(messages, (message) => message.id === "skill");

    expect(turns).toHaveLength(4);
    expect(turns[0]?.summary).toBe("第一轮 检查产物库圆角");
    expect(turns[0]?.searchText).toContain("缩略图画廊");
    expect(turns[1]?.summary).toBe("（图片）");
    expect(turns[2]?.summary).toBe("（文件）");
    expect(turns[3]?.summary).toBe("（文件）");
    expect(turns.map((turn) => turn.index)).toEqual([0, 1, 2, 3]);
  });

  it("matches multi-token queries across prompt text, reply summary, and turn numbers", () => {
    const turns: TurnNavigatorItem[] = [
      makeTurn(0, { summary: "还有钉钉接入怎么不见了", searchText: "还有钉钉接入怎么不见了 钉钉接入向导已恢复" }),
      makeTurn(1, { summary: "（文件）", searchText: "（文件） 已解析财务报表 PDF" }),
      makeTurn(2, { summary: "满意，CI 全绿后合入 PR #846", searchText: "满意，CI 全绿后合入 PR #846" }),
    ];

    expect(filterTurnNavigatorItems(turns, "钉钉 向导").map((t) => t.id)).toEqual(["turn-1"]);
    expect(filterTurnNavigatorItems(turns, "财务报表").map((t) => t.id)).toEqual(["turn-2"]);
    expect(filterTurnNavigatorItems(turns, "pr #846").map((t) => t.id)).toEqual(["turn-3"]);
    expect(filterTurnNavigatorItems(turns, "第 2 轮").map((t) => t.id)).toEqual(["turn-2"]);
    expect(filterTurnNavigatorItems(turns, "不存在的关键词")).toEqual([]);
  });

  it("computes symmetric 7-tick Dock magnetic wave weights and smooth widths", () => {
    expect(computeTickWaveWeight(0)).toBe(1);
    expect(computeTickWaveWeight(1)).toBeCloseTo(0.62, 4);
    expect(computeTickWaveWeight(-1)).toBeCloseTo(0.62, 4);
    expect(computeTickWaveWeight(2)).toBeCloseTo(0.26, 4);
    expect(computeTickWaveWeight(3)).toBeCloseTo(0.08, 4);
    expect(computeTickWaveWeight(3.5)).toBe(0);
    expect(computeTickWaveWeight(4)).toBe(0);

    // Smooth monotonic decay at fractional distances.
    expect(computeTickWaveWeight(0.5)).toBeGreaterThan(computeTickWaveWeight(1));
    expect(computeTickWaveWeight(0.5)).toBeLessThan(1);

    const turn = makeTurn(0, { turnLength: 20 });
    expect(computeTickBasePx(turn, true)).toBe(TICK_ACTIVE_PX);
    expect(computeTickWidthPx(turn, false, 1)).toBe(TICK_PEAK_PX);
    expect(computeTickWidthPx(turn, false, 0)).toBeLessThan(TICK_ACTIVE_PX);
  });
});

describe("TurnNavigator", () => {
  it("renders nothing when fewer than 2 turns exist and timeline is following", () => {
    const { container } = render(
      <TurnNavigator
        turns={[makeTurn(0)]}
        activeTurnId="turn-1"
        onSelectTurn={vi.fn()}
        onJumpToLatest={vi.fn()}
        scrollMode="following"
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders standalone bottom-right jump-to-bottom capsule for a single detached turn", () => {
    const onJumpToLatest = vi.fn();
    render(
      <TurnNavigator
        turns={[makeTurn(0)]}
        activeTurnId="turn-1"
        onSelectTurn={vi.fn()}
        onJumpToLatest={onJumpToLatest}
        scrollMode="unread"
      />,
    );

    expect(screen.queryByRole("navigation", { name: "对话轮次定位" })).toBeNull();
    const jumpBtn = screen.getByRole("button", { name: "回到底部" });
    expect(jumpBtn.getAttribute("data-unread")).toBe("true");
    fireEvent.click(jumpBtn);
    expect(onJumpToLatest).toHaveBeenCalledTimes(1);
  });

  it("renders tick ruler, magnetic 7-tick hover wave, and click navigation", () => {
    vi.useFakeTimers();
    const onSelectTurn = vi.fn();
    const turns = Array.from({ length: 9 }, (_, index) => makeTurn(index));

    render(
      <TurnNavigator
        turns={turns}
        activeTurnId="turn-2"
        onSelectTurn={onSelectTurn}
        onJumpToLatest={vi.fn()}
        scrollMode="reading"
      />,
    );

    const nav = screen.getByRole("navigation", { name: "对话轮次定位" });
    expect(nav.getAttribute("data-density")).toBe("comfortable");

    const tick2 = within(nav).getByRole("button", { name: "定位到第 2 轮对话" });
    const tick4 = within(nav).getByRole("button", { name: "定位到第 4 轮对话" });
    const tick5 = within(nav).getByRole("button", { name: "定位到第 5 轮对话" });
    const tick6 = within(nav).getByRole("button", { name: "定位到第 6 轮对话" });
    const tick9 = within(nav).getByRole("button", { name: "定位到第 9 轮对话" });

    expect(tick2.getAttribute("data-active")).toBe("true");
    expect(tick2.getAttribute("aria-current")).toBe("step");

    // Hovering tick 5 magnifies center and neighbors (7-tick wave) via CSS wave variables.
    fireEvent.mouseEnter(tick5);
    expect(tick5.getAttribute("data-hovered")).toBe("true");
    expect(tick5.getAttribute("data-wave")).toBe("1.00");
    expect(tick4.getAttribute("data-wave")).toBe("0.62");
    expect(tick6.getAttribute("data-wave")).toBe("0.62");
    expect(tick9.getAttribute("data-wave")).toBeNull();

    // After hover delay, the searchable directory popover slides open and syncs highlighted row.
    act(() => {
      vi.advanceTimersByTime(HOVER_OPEN_DELAY_MS + 20);
    });
    const dialog = screen.getByRole("dialog", { name: "对话目录" });
    const row5 = within(dialog).getByRole("button", { name: /第 5 轮测试消息内容/ });
    expect(row5.getAttribute("data-highlighted")).toBe("true");

    // Active turn row keeps its active marker separately from the hovered highlight.
    const row2 = within(dialog).getByRole("button", { name: /第 2 轮测试消息内容/ });
    expect(row2.getAttribute("data-active")).toBe("true");
    expect(row2.getAttribute("aria-current")).toBe("true");

    // Moving to tick 6 updates synchronized row highlight in the directory list.
    fireEvent.mouseEnter(tick6);
    const row6 = within(dialog).getByRole("button", { name: /第 6 轮测试消息内容/ });
    expect(row6.getAttribute("data-highlighted")).toBe("true");
    expect(row5.getAttribute("data-highlighted")).toBeNull();

    // Clicking a tick immediately jumps and closes the hover popover.
    fireEvent.click(tick4);
    expect(onSelectTurn).toHaveBeenCalledWith("turn-4");
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();
  });

  it("keeps hover popover open when pointer moves from ruler onto popover, and closes after leave grace period", () => {
    vi.useFakeTimers();
    const turns = Array.from({ length: 5 }, (_, index) => makeTurn(index));

    render(
      <TurnNavigator turns={turns} activeTurnId="turn-1" onSelectTurn={vi.fn()} />,
    );

    const nav = screen.getByRole("navigation", { name: "对话轮次定位" });
    const tick2 = within(nav).getByRole("button", { name: "定位到第 2 轮对话" });

    fireEvent.mouseEnter(tick2);
    act(() => {
      vi.advanceTimersByTime(HOVER_OPEN_DELAY_MS + 20);
    });
    const dialog = screen.getByRole("dialog", { name: "对话目录" });

    // Leaving the ruler and immediately entering the popover keeps it open.
    fireEvent.mouseLeave(nav);
    fireEvent.mouseEnter(dialog);
    act(() => {
      vi.advanceTimersByTime(HOVER_CLOSE_DELAY_MS + 50);
    });
    expect(screen.getByRole("dialog", { name: "对话目录" })).toBeTruthy();

    // Leaving the popover closes it after grace delay.
    fireEvent.mouseLeave(dialog);
    act(() => {
      vi.advanceTimersByTime(HOVER_CLOSE_DELAY_MS + 20);
    });
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();
  });

  it("switches to compact and dense ruler modes for long conversations", () => {
    const turns30 = Array.from({ length: 30 }, (_, index) => makeTurn(index));
    const { rerender } = render(
      <TurnNavigator turns={turns30} activeTurnId="turn-15" onSelectTurn={vi.fn()} />,
    );
    expect(screen.getByRole("navigation", { name: "对话轮次定位" }).getAttribute("data-density")).toBe("compact");

    const turns60 = Array.from({ length: 60 }, (_, index) => makeTurn(index));
    rerender(
      <TurnNavigator turns={turns60} activeTurnId="turn-30" onSelectTurn={vi.fn()} />,
    );
    expect(screen.getByRole("navigation", { name: "对话轮次定位" }).getAttribute("data-density")).toBe("dense");
  });

  it("pins directory via capsule ≡ button, supports search + ArrowUp/ArrowDown/Enter/Escape, and handles ↓ button", () => {
    const onSelectTurn = vi.fn();
    const onJumpToLatest = vi.fn();
    const turns = [
      makeTurn(0, { summary: "还有钉钉接入怎么不见了", searchText: "还有钉钉接入怎么不见了" }),
      makeTurn(1, { summary: "（文件）", searchText: "（文件） 设计规范文档" }),
      makeTurn(2, { summary: "满意，CI 全绿后合入 PR #846", searchText: "满意，CI 全绿后合入 PR #846" }),
    ];

    const { rerender } = render(
      <div>
        <button type="button">外部区域</button>
        <TurnNavigator
          turns={turns}
          activeTurnId="turn-2"
          onSelectTurn={onSelectTurn}
          onJumpToLatest={onJumpToLatest}
          scrollMode="reading"
        />
      </div>,
    );

    // Bottom-right capsule has ≡ (open directory) and ↓ (aria-label="回到底部").
    const trigger = screen.getByRole("button", { name: "打开对话目录" });
    const jumpBtn = screen.getByRole("button", { name: "回到底部" });
    expect(trigger.getAttribute("title")).toBe("对话目录");
    expect(jumpBtn.getAttribute("data-at-bottom")).toBeNull();

    fireEvent.click(jumpBtn);
    expect(onJumpToLatest).toHaveBeenCalledTimes(1);

    // When following at bottom, ↓ is visually weakened via data-at-bottom="true".
    rerender(
      <div>
        <button type="button">外部区域</button>
        <TurnNavigator
          turns={turns}
          activeTurnId="turn-2"
          onSelectTurn={onSelectTurn}
          onJumpToLatest={onJumpToLatest}
          scrollMode="following"
        />
      </div>,
    );
    expect(screen.getByRole("button", { name: "回到底部" }).getAttribute("data-at-bottom")).toBe("true");

    // Clicking ≡ pins the directory popover and focuses search input.
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "对话目录" });
    expect(within(dialog).getByText("对话目录")).toBeTruthy();

    const searchInput = within(dialog).getByPlaceholderText("查找消息");
    expect(document.activeElement).toBe(searchInput);

    // Active turn row is marked active (styled bright blue) and shows HH:MM timestamp.
    const activeRow = within(dialog).getByRole("button", { name: /（文件）/ });
    expect(activeRow.getAttribute("data-active")).toBe("true");
    expect(activeRow.textContent).toContain(formatTurnTime(turns[1]!.createdAt));

    // Keyboard ArrowDown + Enter selects the next turn and closes popover.
    fireEvent.keyDown(searchInput, { key: "ArrowDown" });
    const row3 = within(dialog).getByRole("button", { name: /满意，CI 全绿后合入 PR #846/ });
    expect(row3.getAttribute("data-highlighted")).toBe("true");
    fireEvent.keyDown(searchInput, { key: "Enter" });
    expect(onSelectTurn).toHaveBeenCalledWith("turn-3");
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();

    // Reopen, filter in real time, verify empty state and clear button.
    fireEvent.click(trigger);
    const reopenedDialog = screen.getByRole("dialog", { name: "对话目录" });
    const reopenedInput = within(reopenedDialog).getByPlaceholderText("查找消息");
    fireEvent.change(reopenedInput, { target: { value: "PR #846" } });
    expect(within(reopenedDialog).getByText("1 / 3")).toBeTruthy();
    expect(within(reopenedDialog).queryByText("还有钉钉接入怎么不见了")).toBeNull();

    fireEvent.change(reopenedInput, { target: { value: "完全不匹配" } });
    expect(within(reopenedDialog).getByText("没有找到匹配的消息")).toBeTruthy();

    fireEvent.click(within(reopenedDialog).getByRole("button", { name: "清空搜索" }));
    expect(within(reopenedDialog).getByRole("button", { name: /还有钉钉接入怎么不见了/ })).toBeTruthy();

    // Escape closes and restores focus to trigger.
    fireEvent.keyDown(reopenedInput, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Outside click also closes pinned popover.
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "对话目录" })).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("button", { name: "外部区域" }));
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();
  });

  it("reacts to activeTurnStore updates without needing parent prop re-renders", () => {
    const store = createActiveTurnStore("turn-1");
    const turns = [makeTurn(0), makeTurn(1), makeTurn(2)];

    render(
      <TurnNavigator turns={turns} activeTurnStore={store} onSelectTurn={vi.fn()} />,
    );

    const nav = screen.getByRole("navigation", { name: "对话轮次定位" });
    expect(within(nav).getByRole("button", { name: "定位到第 1 轮对话" }).getAttribute("data-active")).toBe("true");

    act(() => {
      store.set("turn-3");
    });
    expect(within(nav).getByRole("button", { name: "定位到第 1 轮对话" }).getAttribute("data-active")).toBeNull();
    expect(within(nav).getByRole("button", { name: "定位到第 3 轮对话" }).getAttribute("data-active")).toBe("true");
  });

  it("supports ⌘G / Ctrl+G outline hotkey, ⌥⇧↑/↓ direct turn jump, and sticky day group headers", () => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const todayTs = new Date(currentYear, now.getMonth(), now.getDate(), 10, 0).getTime();
    const yesterdayTs = new Date(currentYear, now.getMonth(), now.getDate() - 1, 14, 0).getTime();
    // Pick a same-year date far from today/yesterday on any calendar day, plus a prior-year date.
    const sameYearDate =
      now.getMonth() < 6
        ? new Date(currentYear, 11, 20, 9, 30)
        : new Date(currentYear, 0, 15, 9, 30);
    const sameYearTs = sameYearDate.getTime();
    const sameYearLabel = `${sameYearDate.getMonth() + 1}月${sameYearDate.getDate()}日`;
    const prevYear = currentYear - 1;
    const prevYearTs = new Date(prevYear, 5, 15, 9, 30).getTime();
    const prevYearLabel = `${prevYear}年6月15日`;

    expect(formatTurnDayGroup(todayTs, now)).toBe("今天");
    expect(formatTurnDayGroup(yesterdayTs, now)).toBe("昨天");
    expect(formatTurnDayGroup(sameYearTs, now)).toBe(sameYearLabel);
    expect(formatTurnDayGroup(prevYearTs, now)).toBe(prevYearLabel);

    const turns = [
      makeTurn(0, { createdAt: prevYearTs, summary: "去年的问题" }),
      makeTurn(1, { createdAt: sameYearTs, summary: "更早的问题" }),
      makeTurn(2, { createdAt: yesterdayTs, summary: "昨天的问题" }),
      makeTurn(3, { createdAt: todayTs, summary: "今天的问题" }),
    ];
    expect(groupTurnsByDay(turns, now).map((g) => g.label)).toEqual([
      prevYearLabel,
      sameYearLabel,
      "昨天",
      "今天",
    ]);
    expect(stepTurnId(turns, "turn-2", -1)).toBe("turn-1");
    expect(stepTurnId(turns, "turn-2", 1)).toBe("turn-3");
    expect(stepTurnId(turns, "turn-1", -1)).toBe("turn-1");

    const onSelectTurn = vi.fn();
    render(
      <TurnNavigator turns={turns} activeTurnId="turn-2" onSelectTurn={onSelectTurn} active />,
    );

    // ⌥⇧↑ jumps directly to previous turn without opening popover
    fireEvent.keyDown(document, { key: "ArrowUp", altKey: true, shiftKey: true });
    expect(onSelectTurn).toHaveBeenCalledWith("turn-1");
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();

    // ⌥⇧↓ jumps directly to next turn without opening popover
    fireEvent.keyDown(document, { key: "ArrowDown", altKey: true, shiftKey: true });
    expect(onSelectTurn).toHaveBeenCalledWith("turn-3");
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();

    expect(fireEvent.keyDown(document, { key: "g", ctrlKey: true })).toBe(true);
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();

    // ⌘G opens directory dialog and focuses search input
    fireEvent.keyDown(document, { key: "g", metaKey: true });
    const dialog = screen.getByRole("dialog", { name: "对话目录" });
    expect(dialog).toBeTruthy();
    expect(within(dialog).getByText(sameYearLabel)).toBeTruthy();
    expect(within(dialog).getByText(prevYearLabel)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByPlaceholderText("查找消息"));
  });

  it("ignores global hotkeys when active={false} (hidden keep-alive pool slot)", () => {
    const onSelectTurn = vi.fn();
    render(
      <TurnNavigator turns={[makeTurn(0), makeTurn(1)]} activeTurnId="turn-2" onSelectTurn={onSelectTurn} active={false} />,
    );

    fireEvent.keyDown(document, { key: "ArrowUp", altKey: true, shiftKey: true });
    fireEvent.keyDown(document, { key: "g", metaKey: true });
    expect(onSelectTurn).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();
  });

  it("P1-1: yields ⌘G when findOpen or inside [role=search], and yields ⌥⇧↑/↓ inside editable inputs/textareas", () => {
    const onSelectTurn = vi.fn();
    const { rerender } = render(
      <div>
        <div role="search">
          <input aria-label="会话内查找" />
        </div>
        <textarea aria-label="编辑器" />
        <TurnNavigator turns={[makeTurn(0), makeTurn(1), makeTurn(2)]} activeTurnId="turn-2" onSelectTurn={onSelectTurn} active findOpen />
      </div>,
    );

    // 1. findOpen={true} -> ⌘G yields to find-in-chat
    fireEvent.keyDown(document, { key: "g", metaKey: true });
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();

    // 2. findOpen={false}, focus inside [role="search"] -> ⌘G still yields
    rerender(
      <div>
        <div role="search">
          <input aria-label="会话内查找" />
        </div>
        <textarea aria-label="编辑器" />
        <TurnNavigator turns={[makeTurn(0), makeTurn(1), makeTurn(2)]} activeTurnId="turn-2" onSelectTurn={onSelectTurn} active findOpen={false} />
      </div>,
    );
    const searchBox = screen.getByLabelText("会话内查找");
    searchBox.focus();
    fireEvent.keyDown(searchBox, { key: "g", metaKey: true });
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();

    // 3. Inside <textarea> -> ⌥⇧↑/↓ yields to macOS paragraph selection!
    const editor = screen.getByLabelText("编辑器");
    editor.focus();
    fireEvent.keyDown(editor, { key: "ArrowUp", altKey: true, shiftKey: true });
    fireEvent.keyDown(editor, { key: "ArrowDown", altKey: true, shiftKey: true });
    expect(onSelectTurn).not.toHaveBeenCalled();
  });
});
