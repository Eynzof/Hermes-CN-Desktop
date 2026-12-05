// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { codingSession, failedTurn, largeHistory, liveTurn } from "@/lib/activity/__fixtures__/sessions";
import { ActivityPanel, historyAsText, resetActivityPanelMemory } from "./activity-panel";
import { plainPreview } from "./history-item";
import { groupHistory } from "@/lib/activity";

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => {
  cleanup();
  resetActivityPanelMemory();
});

const GROUP_1 = "运行 1 条命令、搜索 1 次、读取 3 个文件（index.ts、colors.legacy.ts 等） · 共 7 项";

function groupHead(summary: string): HTMLElement {
  const button = screen.getByText(summary).closest("button");
  if (!button) throw new Error(`no group head for ${summary}`);
  return button;
}

describe("ActivityPanel", () => {
  it("renders the header, filters and one timeline item per history item", () => {
    const { container } = render(<ActivityPanel events={codingSession} />);
    expect(screen.getByRole("heading", { name: "执行历史" })).toBeTruthy();
    expect(screen.getByText("2 轮 · 14 次调用")).toBeTruthy();
    for (const label of ["全部", "只看收发", "改动", "出错"]) {
      expect(screen.getByRole("button", { name: new RegExp(`^${label}`) })).toBeTruthy();
    }
    const items = container.querySelectorAll("ul > li[data-item-id]");
    expect(items.length).toBe(groupHistory(codingSession).length);
    expect(screen.getByText(GROUP_1)).toBeTruthy();
    // 回合结束那一项接上本回合总结。
    expect(screen.getAllByText(/用时 .* · 运行 \d 条命令/).length).toBeGreaterThan(0);
  });

  it("expands a group, then a step, down to the command and its output", () => {
    render(<ActivityPanel events={codingSession} />);
    const head = groupHead(GROUP_1);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("true");

    const item = head.closest("li[data-item-id]") as HTMLElement;
    const rows = within(item).getAllByRole("button", { expanded: false });
    expect(rows.length).toBeGreaterThanOrEqual(7);
    const commandRow = rows.find((row) => row.textContent?.startsWith("命令"));
    expect(commandRow).toBeTruthy();
    fireEvent.click(commandRow!);
    expect(commandRow!.getAttribute("aria-expanded")).toBe("true");
    expect(within(item).getByText("命令", { selector: 'span[class*="blockLabel"]' })).toBeTruthy();
    expect(within(item).getByText(/Cannot find module/)).toBeTruthy();
  });

  it("「只看收发」 keeps messages and states, hides tool groups", () => {
    render(<ActivityPanel events={codingSession} />);
    fireEvent.click(screen.getByRole("button", { name: "只看收发" }));
    expect(screen.getByRole("button", { name: "只看收发" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText(GROUP_1)).toBeNull();
    expect(screen.getAllByText("收到你的消息").length).toBe(2);
    expect(screen.getAllByText("发送到对话").length).toBeGreaterThan(0);
    expect(screen.getByText("已暂停，等待你的决定", { exact: false })).toBeTruthy();
  });

  it("counts failures on the 出错 chip and filters down to them", () => {
    render(<ActivityPanel events={failedTurn} />);
    const chip = screen.getByRole("button", { name: /^出错/ });
    expect(chip.textContent).toBe("出错2");
    fireEvent.click(chip);
    expect(screen.getByText("出错了", { exact: false })).toBeTruthy();
    expect(screen.queryByText("收到你的消息")).toBeNull();
  });

  it("moves focus between expandable entries with the arrow keys", () => {
    render(<ActivityPanel events={codingSession} />);
    const heads = Array.from(document.querySelectorAll<HTMLElement>("[data-activity-nav]"));
    expect(heads.length).toBeGreaterThan(2);
    heads[0].focus();
    fireEvent.keyDown(heads[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(heads[1]);
    fireEvent.keyDown(heads[1], { key: "End" });
    expect(document.activeElement).toBe(heads[heads.length - 1]);
    fireEvent.keyDown(heads[heads.length - 1], { key: "Home" });
    expect(document.activeElement).toBe(heads[0]);
  });

  it("focusId inside a group expands that group", () => {
    render(<ActivityPanel events={codingSession} focusId="t5" />);
    const row = document.querySelector('[data-event-id="t5"]');
    expect(row).not.toBeNull();
    expect(row!.closest("li[data-item-id]")?.getAttribute("data-focus")).toBe("true");
  });

  it("shows the steady live tail while running", () => {
    render(<ActivityPanel events={liveTurn} running />);
    expect(screen.getByRole("status").textContent).toContain("正在运行 pnpm check");
    expect(screen.getByText(/1 轮 · 2 次调用 · 进行中/)).toBeTruthy();
  });

  it("renders only the latest window of a very long history", () => {
    const events = largeHistory(300, 4);
    const total = groupHistory(events).length;
    expect(total).toBeGreaterThan(400);
    const { container } = render(<ActivityPanel events={events} />);
    expect(container.querySelectorAll("ul > li[data-item-id]").length).toBe(200);
    const more = screen.getByRole("button", { name: /显示更早的 200 项/ });
    fireEvent.click(more);
    expect(container.querySelectorAll("ul > li[data-item-id]").length).toBe(Math.min(400, total));
  });

  it("remembers filter and expanded groups per session", () => {
    const first = render(<ActivityPanel events={codingSession} sessionId="s-1" />);
    fireEvent.click(groupHead(GROUP_1));
    fireEvent.click(screen.getByRole("button", { name: "改动" }));
    first.unmount();

    render(<ActivityPanel events={codingSession} sessionId="s-1" />);
    expect(screen.getByRole("button", { name: "改动" }).getAttribute("aria-pressed")).toBe("true");
    cleanup();

    render(<ActivityPanel events={codingSession} sessionId="s-2" />);
    expect(screen.getByRole("button", { name: "全部" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps the agent's own words to one plain line until expanded", () => {
    render(<ActivityPanel events={codingSession} />);
    const head = screen.getByText(/^colors 模块被改名成了/).closest("button")!;
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(head.textContent).not.toContain("\n");
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("true");
  });

  it("embedded in the shell right slot: a section that fills its host", () => {
    render(<ActivityPanel events={codingSession} embedded />);
    expect(screen.queryByRole("complementary")).toBeNull();
    const region = screen.getByRole("region", { name: "执行历史" });
    expect(region.getAttribute("data-embedded")).toBe("true");
    expect(screen.queryByRole("button", { name: "关闭执行历史" })).toBeNull();
  });

  it("empty states", () => {
    const { rerender } = render(<ActivityPanel events={[]} />);
    expect(screen.getByText("这个会话还没有执行记录")).toBeTruthy();
    rerender(<ActivityPanel events={[]} running />);
    expect(screen.getByText("已发送请求，等待模型响应…")).toBeTruthy();
  });

  it("details popover shows stats and closes on Escape", () => {
    render(<ActivityPanel events={codingSession} sessionId="20261114_000000_demo" />);
    fireEvent.click(screen.getByRole("button", { name: "详情" }));
    const dialog = screen.getByRole("dialog", { name: "执行详情" });
    expect(within(dialog).getByText("20261114_000000_demo")).toBeTruthy();
    expect(within(dialog).getAllByText("14", { selector: "dd" })).toHaveLength(1);
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("calls onClose and onJumpToMessage", () => {
    const calls: string[] = [];
    render(
      <ActivityPanel events={codingSession} onClose={() => calls.push("close")} onJumpToMessage={(id) => calls.push(id)} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "关闭执行历史" }));
    fireEvent.click(screen.getAllByRole("button", { name: "在对话中定位" })[0]);
    expect(calls).toEqual(["close", "u1"]);
  });
});

describe("historyAsText", () => {
  it("exports one line per item", () => {
    const text = historyAsText(groupHistory(failedTurn));
    expect(text.split("\n")).toHaveLength(groupHistory(failedTurn).length);
    expect(text).toContain("收到：部署到预发环境。");
  });
});

describe("plainPreview", () => {
  it("strips markdown marks from collapsed previews", () => {
    const text = "## 结论\n- **原因**：`colors.ts` 改名了\n> 引用\n| 变更 | 影响 |\n|---|---|\n| a | b |";
    expect(plainPreview(text)).toBe("结论\n· 原因：colors.ts 改名了\n引用\n变更 · 影响\na · b");
    expect(plainPreview("看 [文档](https://x.y/z) 和 *重点*，2 * 3 不动\n```ts\nconst a = 1;\n```")).toBe(
      "看 文档 和 重点，2 * 3 不动\nconst a = 1;",
    );
  });

  it("handles tables without outer pipes, truncated rows and escaped pipes", () => {
    expect(plainPreview("做法 | 首帧耗时\n--- | ---\n预取 | 120ms<br>冷启动\n\n结论")).toBe(
      "做法 · 首帧耗时\n预取 · 120ms 冷启动\n\n结论",
    );
    expect(plainPreview("| 做法 | 首帧耗时 | …")).toBe("做法 · 首帧耗时 · …");
    expect(plainPreview("| `a \\| b` | c |")).toBe("a | b · c");
  });

  it("strips underscores and strikethrough but keeps identifiers and code", () => {
    expect(plainPreview("_斜体_ 和 ~~旧方案~~，snake_case_name 不动，`*args*` 保留")).toBe(
      "斜体 和 旧方案，snake_case_name 不动，*args* 保留",
    );
  });
});
