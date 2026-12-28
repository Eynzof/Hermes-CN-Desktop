// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestWheelFrame } from "@/lib/scroll-frame";
import { DEFAULT_MESSAGE_ACTION_CAPABILITIES } from "@/lib/message-actions";
import { MessageTimeline } from "../message-timeline";
import type { ChatMessage } from "../chat-types";
import { MessageStatsFooter, computeStatsPopoverPlacement, sessionUsageFallbackStats } from "./message-stats";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("computeStatsPopoverPlacement", () => {
  it("opens above the trigger by default when viewport top space is sufficient", () => {
    const placement = computeStatsPopoverPlacement(
      { top: 400, bottom: 424, left: 160, right: 184 },
      { width: 240, height: 160 },
      { width: 1280, height: 800 },
    );
    expect(placement).toEqual({ top: 232, left: 160, side: "top" });
  });

  it("flips below the trigger when top space would clip the popover", () => {
    const placement = computeStatsPopoverPlacement(
      { top: 72, bottom: 96, left: 120, right: 144 },
      { width: 240, height: 180 },
      { width: 1280, height: 800 },
    );
    expect(placement).toEqual({ top: 104, left: 120, side: "bottom" });
  });

  it("clamps horizontal position inside narrow viewports", () => {
    const placement = computeStatsPopoverPlacement(
      { top: 320, bottom: 344, left: 360, right: 384 },
      { width: 260, height: 120 },
      { width: 420, height: 700 },
    );
    expect(placement.left).toBe(152);
    expect(placement.side).toBe("top");
  });
});

describe("MessageStatsFooter Portal & footer layout order", () => {
  it("renders the stats dialog via document.body portal outside the message row and closes on Escape / outside click", () => {
    const { container } = render(
      <div data-testid="row-host">
        <MessageStatsFooter
          stats={{
            model: "gemini-4-neon",
            durationMs: 897,
            tokensInput: 120,
            tokensOutput: 45,
            tokensTotal: 165,
            apiCalls: 1,
            finishReason: "stop",
          }}
        />
      </div>,
    );

    const toggle = screen.getByRole("button", { name: "查看详细统计" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    const dialog = screen.getByRole("dialog", { name: "回复详细统计" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(dialog.parentElement).toBe(document.body);
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.textContent).toContain("gemini-4-neon");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    // Re-open and close via outside mousedown
    fireEvent.click(toggle);
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("places ⓘ immediately after always-visible assistant footer controls and before hover actions", () => {
    const messages: ChatMessage[] = [
      { id: "u1", rowId: 1, role: "user", createdAt: 1_700_000_000_000, text: "问一个问题" },
      {
        id: "a1",
        rowId: 2,
        role: "assistant",
        createdAt: 1_700_000_005_000,
        status: "complete",
        text: "这是回答正文",
        stats: { model: "gemini-4-neon", durationMs: 520, tokensTotal: 420 },
      },
    ];

    render(
      <MemoryRouter>
        <MessageTimeline
          messages={messages}
          messageActions={{
            capabilities: DEFAULT_MESSAGE_ACTION_CAPABILITIES,
            onEditResend: vi.fn().mockResolvedValue(true),
            onRegenerate: vi.fn().mockResolvedValue(true),
            onFork: vi.fn().mockResolvedValue("fork-1"),
            onRewind: vi.fn().mockResolvedValue(true),
          }}
        />
      </MemoryRouter>,
    );

    const infoBtn = screen.getByRole("button", { name: "查看详细统计" });
    const regenBtn = screen.getByRole("button", { name: "重新生成" });
    const readBtn = screen.getByRole("button", { name: "朗读" });

    // DOM order: 朗读 -> ⓘ -> 重新生成 (hover actions come AFTER ⓘ so resting state has zero gap)
    expect(readBtn.compareDocumentPosition(infoBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(infoBtn.compareDocumentPosition(regenBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("registers passive capture scroll listener with rAF throttling and exposes full long model name title", () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const longModel = "custom-proxy/qwen4-35b-a3b-instruct-ud-q6-k-xl-long-variant";
    render(
      <MessageStatsFooter
        stats={{
          model: longModel,
          durationMs: 1200,
          tokensTotal: 2048,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "查看详细统计" }));
    const dialog = screen.getByRole("dialog", { name: "回复详细统计" });
    const modelCell = dialog.querySelector(`[title="${longModel}"]`);
    expect(modelCell?.textContent).toBe(longModel);

    const scrollCall = addSpy.mock.calls.find(([type]) => type === "scroll");
    expect(scrollCall?.[2]).toEqual({ passive: true, capture: true });

    // Multiple burst scroll events coalesce into a single rAF callback
    fireEvent.scroll(window);
    fireEvent.scroll(window);
    fireEvent.scroll(window);
    expect(rafSpy).toHaveBeenCalledTimes(1);

    // Closing the dialog cancels any pending rAF
    fireEvent.keyDown(window, { key: "Escape" });
    expect(cancelSpy).toHaveBeenCalledWith(1);
  });

  it("ignores unrelated panes, tracks its own timeline and closes when the anchor scrolls out", () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    render(
      <>
        <div data-part="timeline-scroll" data-testid="timeline">
          <MessageStatsFooter stats={{ tokensTotal: 128 }} />
        </div>
        <aside data-testid="sibling" />
      </>,
    );
    const timeline = screen.getByTestId("timeline");
    const toggle = screen.getByRole("button", { name: "查看详细统计" });
    vi.spyOn(timeline, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 50, 600, 500));
    const anchor = vi.spyOn(toggle, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 360, 16, 16));
    fireEvent.click(toggle);
    const dialog = screen.getByRole("dialog");
    expect(dialog.style.transform).toBe("translate3d(100px, 192px, 0px)");
    anchor.mockClear();
    for (let i = 0; i < 60; i++) fireEvent.scroll(screen.getByTestId("sibling"));
    expect(frames).toHaveLength(0);
    expect(anchor).not.toHaveBeenCalled();

    // Coalesce the scroll notification and the next wheel write. At read
    // time the button is still at y=360, but this frame moves it to y=80.
    const apply = vi.fn(() => { timeline.scrollTop = 280; });
    requestWheelFrame(() => ({ el: timeline, top: 280, apply }));
    fireEvent.scroll(timeline);
    expect(frames).toHaveLength(1);
    act(() => frames.shift()!(16));
    expect(anchor).toHaveBeenCalledBefore(apply);
    expect(dialog.dataset.side).toBe("bottom");
    expect(dialog.style.transform).toBe("translate3d(100px, 104px, 0px)");

    anchor.mockReturnValue(new DOMRect(100, 20, 16, 16));
    fireEvent.scroll(timeline);
    act(() => frames.shift()!(32));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([true, false])("tracks the wheel target even when it is not the timeline (nested: %s)", (nested) => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    render(
      <div data-part={nested ? "timeline-scroll" : undefined} data-testid="wrapper">
        <div data-testid="scroller">
          <MessageStatsFooter stats={{ tokensTotal: 128 }} />
        </div>
      </div>,
    );
    const scroller = screen.getByTestId("scroller");
    scroller.scrollTop = 25;
    const toggle = screen.getByRole("button", { name: "查看详细统计" });
    vi.spyOn(screen.getByTestId("wrapper"), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 30, 600, 500));
    vi.spyOn(toggle, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 360, 16, 16));
    fireEvent.click(toggle);
    const dialog = screen.getByRole("dialog");
    expect(dialog.style.transform).toBe("translate3d(100px, 192px, 0px)");
    requestWheelFrame(() => ({ el: scroller, top: 105, apply: () => { scroller.scrollTop = 105; } }));
    act(() => frames.shift()!(16));
    expect(dialog.style.transform).toBe("translate3d(100px, 112px, 0px)");
  });

  it("moves the clipping bounds with the anchor when an outer pane scrolls", () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    render(
      <div data-testid="outer">
        <div data-part="timeline-scroll" data-testid="timeline">
          <MessageStatsFooter stats={{ tokensTotal: 128 }} />
        </div>
      </div>,
    );
    const outer = screen.getByTestId("outer");
    const toggle = screen.getByRole("button", { name: "查看详细统计" });
    vi.spyOn(screen.getByTestId("timeline"), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 200, 600, 400));
    vi.spyOn(toggle, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 240, 16, 16));
    fireEvent.click(toggle);
    requestWheelFrame(() => ({ el: outer, top: 120, apply: () => { outer.scrollTop = 120; } }));
    act(() => frames.shift()!(16));
    expect(screen.getByRole("dialog").style.transform).toBe("translate3d(100px, 144px, 0px)");
  });

  it("displays positive reasoningTokens separately in popover and inline risk row without adding to output", () => {
    render(
      <MessageStatsFooter
        stats={{
          model: "gemini-4-neon",
          durationMs: 2400,
          tokensInput: 900,
          tokensOutput: 450,
          tokensTotal: 1350,
          reasoningTokens: 1200,
          finishReason: "length",
        }}
      />,
    );

    // Inline risk summary shows reasoning tokens distinctly and preserves tokensTotal.
    expect(document.body.textContent).toContain("思考 1.2k");
    expect(document.body.textContent).toContain("1.4k");

    fireEvent.click(screen.getByRole("button", { name: "查看详细统计" }));
    const dialog = screen.getByRole("dialog", { name: "回复详细统计" });
    expect(dialog.textContent).toContain("输出450");
    expect(dialog.textContent).toContain("思考1.2k");
  });

  it("hides reasoningTokens row when value is 0 or undefined and handles sessionUsage fallback", () => {
    const { rerender } = render(
      <MessageStatsFooter
        stats={{
          model: "gemini-4-neon",
          durationMs: 800,
          tokensInput: 100,
          tokensOutput: 80,
          tokensTotal: 180,
          reasoningTokens: 0,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "查看详细统计" }));
    let dialog = screen.getByRole("dialog", { name: "回复详细统计" });
    expect(dialog.textContent).not.toContain("思考");
    expect(dialog.textContent).toContain("输出80");

    rerender(
      <MessageStatsFooter
        stats={{
          model: "gemini-4-neon",
          durationMs: 800,
          tokensInput: 100,
          tokensOutput: 80,
          tokensTotal: 180,
        }}
      />,
    );
    dialog = screen.getByRole("dialog", { name: "回复详细统计" });
    expect(dialog.textContent).not.toContain("思考");

    const assistantMsg: ChatMessage = {
      id: "a1",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      text: "done",
    };
    expect(
      sessionUsageFallbackStats(assistantMsg, { input: 100, output: 80, total: 180, reasoning: 500 }),
    ).toMatchObject({ tokensOutput: 80, tokensTotal: 180, reasoningTokens: 500 });
    expect(
      sessionUsageFallbackStats(assistantMsg, { input: 100, output: 80, total: 180, reasoning: 0 })?.reasoningTokens,
    ).toBeUndefined();
  });
});
