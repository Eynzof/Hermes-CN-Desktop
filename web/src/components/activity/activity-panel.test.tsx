// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { codingSession, failedTurn, largeHistory, liveTurn } from "@/lib/activity/__fixtures__/sessions";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { ActivityEvent } from "@/lib/activity";
import { ActivityPanel, agentLine, historyAsText, resetActivityPanelMemory, usageView } from "./activity-panel";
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
    // 尾部只说阶段（§2.2），不重复命令原文；正在跑的那一步在时间线里。
    expect(screen.getByRole("status").textContent).toContain("正在执行工具");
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

const USAGE = {
  context_used: 48213,
  context_max: 200000,
  context_percent: 24,
  calls: 37,
  cache_read: 1203400,
  cache_write: 88210,
  cost_usd: 1.84,
  cost_status: "estimated",
};

describe("header (§2.1)", () => {
  it("shows the agent line and opens agent settings", () => {
    const calls: string[] = [];
    render(
      <ActivityPanel
        events={codingSession}
        agent={{ model: "GLM-5.4", provider: "智谱", reasoning: "推理 中", mode: "" }}
        onOpenAgentSettings={() => calls.push("settings")}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /GLM-5.4 · 智谱 · 推理 中/ }));
    expect(calls).toEqual(["settings"]);
  });

  it("falls back to the models page inside the router, and hides the row without agent info", () => {
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <Routes>
          <Route path="/chat" element={<ActivityPanel events={codingSession} agent={{ model: "GLM-5.4" }} />} />
          <Route path="/models" element={<p>模型设置页</p>} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: /GLM-5.4/ }));
    expect(screen.getByText("模型设置页")).toBeTruthy();
    cleanup();
    render(<ActivityPanel events={codingSession} />);
    expect(screen.queryByText(/GLM/)).toBeNull();
  });

  it("puts usage, export and the debug page in the details popover", () => {
    const calls: string[] = [];
    render(
      <ActivityPanel
        events={codingSession}
        sessionId="s-usage"
        usage={USAGE}
        onExport={() => calls.push("export")}
        onOpenDebug={() => calls.push("debug")}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /详情/ }));
    const dialog = screen.getByRole("dialog", { name: "执行详情" });
    expect(within(dialog).getByText("48.2K / 200K（24%）")).toBeTruthy();
    expect(within(dialog).getByRole("meter").getAttribute("aria-valuenow")).toBe("24");
    expect(within(dialog).getByText("37 次")).toBeTruthy();
    expect(within(dialog).getByText("读 1.2M · 写 88.2K")).toBeTruthy();
    expect(within(dialog).getByText("$1.84（估算）")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "导出对话" }));
    expect(calls).toEqual(["export"]);
    fireEvent.click(screen.getByRole("button", { name: /详情/ }));
    fireEvent.click(screen.getByRole("button", { name: "在调试页打开" }));
    expect(calls).toEqual(["export", "debug"]);
  });

  it("says when there is no usage yet and offers no debug link outside the router", () => {
    render(<ActivityPanel events={codingSession} />);
    fireEvent.click(screen.getByRole("button", { name: /详情/ }));
    expect(screen.getByText("还没有数据")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "在调试页打开" })).toBeNull();
    expect(screen.queryByRole("button", { name: "导出对话" })).toBeNull();
  });

  it("formats the agent line and usage", () => {
    expect(agentLine({ model: " GLM-5.4 ", provider: null, reasoning: "推理 高", mode: "计划" })).toBe("GLM-5.4 · 推理 高 · 计划");
    expect(agentLine(undefined)).toBe("");
    expect(usageView({ context_used: 190000, context_max: 200000 })?.context).toEqual({
      text: "190K / 200K（95%）",
      percent: 95,
      tone: "error",
    });
    expect(usageView({ cost_usd: 0.5, cost_status: "stale_pricing" })).toBeNull();
    expect(usageView(null)).toBeNull();
  });
});

describe("state lines (§2.4)", () => {
  const rateLimited: ActivityEvent[] = [
    { kind: "user", id: "u", at: 1, text: "再部署一次" },
    {
      kind: "state",
      id: "err",
      at: 2,
      state: "error",
      detail: "Error code: 429 - {'error': {'message': 'Rate limit reached'}}",
    },
  ];

  it("explains the error, folds the raw text and offers retry on the last item", () => {
    const retried: string[] = [];
    render(<ActivityPanel events={rateLimited} onRetry={(id) => retried.push(id)} />);
    expect(screen.getByText("· 模型服务限流（429）", { exact: false })).toBeTruthy();
    expect(screen.queryByText(/Rate limit reached/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /原文/ }));
    expect(screen.getByText(/Rate limit reached/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(retried).toEqual(["err"]);
  });

  it("hides retry while running or when the error is not the last item", () => {
    const { rerender } = render(<ActivityPanel events={rateLimited} running onRetry={() => undefined} />);
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    rerender(
      <ActivityPanel
        events={[...rateLimited, { kind: "user", id: "u2", at: 3, text: "算了" }]}
        onRetry={() => undefined}
      />,
    );
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("keeps a short Chinese error as its own reason", () => {
    render(<ActivityPanel events={failedTurn} onRetry={() => undefined} />);
    expect(screen.getByText("· 部署命令失败：缺少部署凭据", { exact: false })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /原文/ })).toBeNull();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("puts the expand toggle of a long message on its title row", () => {
    const long = Array.from({ length: 9 }, (_, i) => `第 ${i + 1} 行`).join("\n");
    render(
      <ActivityPanel
        events={[
          { kind: "user", id: "u", at: 1, text: "写个长回复" },
          { kind: "assistant_text", id: "a", at: 2, text: long, final: true },
        ]}
      />,
    );
    const toggle = screen.getByRole("button", { name: /展开 · 还有 5 行/ });
    expect(toggle.parentElement?.textContent).toContain("发送到对话");
    fireEvent.click(toggle);
    expect(screen.getByText(/第 9 行/)).toBeTruthy();
  });
});
