// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "./chat-types";
import {
  TurnNavigator,
  buildTurnNavigatorItems,
  filterTurnNavigatorItems,
  formatTurnTime,
  type TurnNavigatorItem,
} from "./turn-navigator";

afterEach(cleanup);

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

describe("buildTurnNavigatorItems", () => {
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
});

describe("TurnNavigator", () => {
  it("renders nothing when fewer than 2 turns exist", () => {
    const { container } = render(
      <TurnNavigator turns={[makeTurn(0)]} activeTurnId="turn-1" onSelectTurn={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders tick ruler with accessibility attributes, proximity hierarchy, and click navigation", () => {
    const onSelectTurn = vi.fn();
    const turns = [
      makeTurn(0, { summary: "第一轮提问" }),
      makeTurn(1, { summary: "第二轮提问" }),
      makeTurn(2, { summary: "第三轮提问" }),
      makeTurn(3, { summary: "第四轮提问" }),
    ];

    render(
      <TurnNavigator turns={turns} activeTurnId="turn-2" onSelectTurn={onSelectTurn} />,
    );

    const nav = screen.getByRole("navigation", { name: "对话轮次定位" });
    expect(nav.getAttribute("data-density")).toBe("comfortable");

    const tick1 = within(nav).getByRole("button", { name: "定位到第 1 轮对话" });
    const tick2 = within(nav).getByRole("button", { name: "定位到第 2 轮对话" });
    const tick3 = within(nav).getByRole("button", { name: "定位到第 3 轮对话" });
    const tick4 = within(nav).getByRole("button", { name: "定位到第 4 轮对话" });

    expect(tick2.getAttribute("data-active")).toBe("true");
    expect(tick2.getAttribute("aria-current")).toBe("step");
    expect(tick1.getAttribute("data-proximity")).toBe("near");
    expect(tick3.getAttribute("data-proximity")).toBe("near");
    expect(tick4.getAttribute("data-proximity")).toBe("mid");

    fireEvent.click(tick4);
    expect(onSelectTurn).toHaveBeenCalledWith("turn-4");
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

  it("shows hover/focus preview card and suppresses it while the directory popover is open", () => {
    const turns = [
      makeTurn(0, { summary: "检查顶部导航栏长标题截断行为" }),
      makeTurn(1, { summary: "把右侧定位条改为纤细横线刻度尺" }),
      makeTurn(2, { summary: "（文件）" }),
    ];

    render(
      <TurnNavigator turns={turns} activeTurnId="turn-1" onSelectTurn={vi.fn()} />,
    );

    const nav = screen.getByRole("navigation", { name: "对话轮次定位" });
    const tick2 = within(nav).getByRole("button", { name: "定位到第 2 轮对话" });

    fireEvent.mouseEnter(tick2);
    const preview = screen.getByRole("tooltip");
    expect(preview.textContent).toContain("第 2 轮");
    expect(preview.textContent).toContain(formatTurnTime(turns[1]!.createdAt));
    expect(preview.textContent).toContain("把右侧定位条改为纤细横线刻度尺");

    fireEvent.mouseLeave(nav);
    expect(screen.queryByRole("tooltip")).toBeNull();

    // Keyboard focus also displays preview card.
    fireEvent.focus(tick2);
    expect(screen.getByRole("tooltip").textContent).toContain("第 2 轮");

    // Opening the directory hides any hover preview and suppresses new hover previews.
    fireEvent.click(screen.getByRole("button", { name: "打开对话目录" }));
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(tick2);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("opens searchable directory popover, filters turns, jumps on click, and closes on Escape or outside click", () => {
    const onSelectTurn = vi.fn();
    const turns = [
      makeTurn(0, { summary: "还有钉钉接入怎么不见了", searchText: "还有钉钉接入怎么不见了" }),
      makeTurn(1, { summary: "（文件）", searchText: "（文件） 设计规范文档" }),
      makeTurn(2, { summary: "满意，CI 全绿后合入 PR #846", searchText: "满意，CI 全绿后合入 PR #846" }),
    ];

    render(
      <div>
        <button type="button">外部区域</button>
        <TurnNavigator turns={turns} activeTurnId="turn-2" onSelectTurn={onSelectTurn} />
      </div>,
    );

    const trigger = screen.getByRole("button", { name: "打开对话目录" });
    expect(trigger.getAttribute("title")).toBe("对话目录");

    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "对话目录" });
    expect(within(dialog).getByText("对话目录")).toBeTruthy();
    expect(within(dialog).getByText("3 轮")).toBeTruthy();

    // Active turn row is highlighted in the directory list.
    const activeRow = within(dialog).getByRole("button", { name: /（文件）/ });
    expect(activeRow.getAttribute("data-active")).toBe("true");

    // Search filters turns in real time.
    const searchInput = within(dialog).getByPlaceholderText("查找消息");
    fireEvent.change(searchInput, { target: { value: "PR #846" } });
    expect(within(dialog).getByText("1 / 3 轮")).toBeTruthy();
    expect(within(dialog).queryByText("还有钉钉接入怎么不见了")).toBeNull();
    expect(within(dialog).getByRole("button", { name: /满意，CI 全绿后合入 PR #846/ })).toBeTruthy();

    // Empty search result shows friendly hint.
    fireEvent.change(searchInput, { target: { value: "完全不匹配" } });
    expect(within(dialog).getByText("没有找到匹配的消息")).toBeTruthy();

    // Clear restores list, clicking an item jumps and closes the dialog.
    fireEvent.click(within(dialog).getByRole("button", { name: "清空搜索" }));
    expect(within(dialog).getByText("3 轮")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: /满意，CI 全绿后合入 PR #846/ }));
    expect(onSelectTurn).toHaveBeenCalledWith("turn-3");
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();

    // Reopen and dismiss via Escape.
    fireEvent.click(trigger);
    const reopenedInput = screen.getByPlaceholderText("查找消息");
    fireEvent.keyDown(reopenedInput, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();

    // Reopen and dismiss via outside mousedown.
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "对话目录" })).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("button", { name: "外部区域" }));
    expect(screen.queryByRole("dialog", { name: "对话目录" })).toBeNull();
  });
});
