// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../chat-types";
import { MessageTimeline } from "../message-timeline";
import {
  TIMELINE_WINDOW_INITIAL_SIZE,
  capturePrependAnchor,
  clampWindowStart,
  computeInitialWindowStart,
  computePrependScrollTarget,
  computeSessionWindowKey,
  expandWindowByStep,
  expandWindowToIncludeIndex,
  findEarliestHiddenMatchIndex,
  shouldRetrimOnReturnToLatest,
} from "./timeline-window";

afterEach(() => {
  cleanup();
});

function makeMessages(count: number, prefix = "m"): ChatMessage[] {
  const list: ChatMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    list.push({
      id: `${prefix}-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      text: `${prefix} message number ${i}`,
      createdAt: 1_700_000_000_000 + i * 1_000,
      status: "complete",
    });
  }
  return list;
}

describe("timeline-window pure helpers", () => {
  it("computes and clamps trailing window start accurately", () => {
    expect(computeInitialWindowStart(0)).toBe(0);
    expect(computeInitialWindowStart(TIMELINE_WINDOW_INITIAL_SIZE)).toBe(0);
    expect(computeInitialWindowStart(200, 80)).toBe(120);

    expect(clampWindowStart(50, 40, 80)).toBe(0);
    expect(clampWindowStart(250, 200, 80)).toBe(120);
    expect(clampWindowStart(-5, 200, 80)).toBe(0);
    expect(clampWindowStart(64, 200, 80)).toBe(64);
  });

  it("expands window by step and to a specific target index with buffer", () => {
    expect(expandWindowByStep(120, 60)).toBe(60);
    expect(expandWindowByStep(30, 60)).toBe(0);

    expect(expandWindowToIncludeIndex(120, 130, 8)).toBe(120);
    expect(expandWindowToIncludeIndex(120, 20, 8)).toBe(12);
    expect(expandWindowToIncludeIndex(120, 3, 8)).toBe(0);
  });

  it("re-trims only on long sessions when find is closed and window is expanded", () => {
    expect(shouldRetrimOnReturnToLatest(200, 0, false, 80, 140)).toBe(true);
    expect(shouldRetrimOnReturnToLatest(200, 0, true, 80, 140)).toBe(false);
    expect(shouldRetrimOnReturnToLatest(200, 120, false, 80, 140)).toBe(false);
    expect(shouldRetrimOnReturnToLatest(100, 0, false, 80, 140)).toBe(false);
  });

  it("finds earliest hidden match across text, reasoning, and blocks", () => {
    const messages: ChatMessage[] = [
      { id: "m-0", role: "user", text: "alpha intro", createdAt: 1 },
      {
        id: "m-1",
        role: "assistant",
        createdAt: 2,
        blocks: [{ type: "reasoning", text: "secret needle inside block" }],
      },
      { id: "m-2", role: "assistant", reasoning: "another clue", createdAt: 3 },
      { id: "m-3", role: "user", text: "tail message", createdAt: 4 },
    ];
    expect(computeSessionWindowKey(messages)).toBe("m-0");
    expect(findEarliestHiddenMatchIndex(messages, 3, "NEEDLE")).toBe(1);
    expect(findEarliestHiddenMatchIndex(messages, 3, "clue")).toBe(2);
    expect(findEarliestHiddenMatchIndex(messages, 3, "tail")).toBe(-1);
    expect(findEarliestHiddenMatchIndex(messages, 0, "alpha")).toBe(-1);
  });

  it("compensates prepend drift relative to live in-flight scroll without snap-back or double-shift", () => {
    const container = document.createElement("div");
    const content = document.createElement("div");
    container.appendChild(content);

    const anchor = document.createElement("div");
    anchor.dataset.part = "timeline-item";
    anchor.dataset.messageId = "m-50";
    content.appendChild(anchor);

    let scrollHeight = 2000;
    let scrollTop = 200;
    let anchorTop = 80;
    Object.defineProperty(container, "scrollHeight", { configurable: true, get: () => scrollHeight });
    Object.defineProperty(container, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (v: number) => { scrollTop = v; },
    });
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
      top: 0, bottom: 600, left: 0, right: 600, width: 600, height: 600, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(() => ({
      top: anchorTop, bottom: anchorTop + 100, left: 0, right: 600, width: 600, height: 100, x: 0, y: anchorTop, toJSON: () => ({}),
    } as DOMRect));

    const snapshot = capturePrependAnchor(container, content, false);
    expect(snapshot.anchorId).toBe("m-50");
    expect(snapshot.anchorViewportTop).toBe(80);

    // User scrolled up from 200 -> 50 while older messages were loading (expected anchor top is now 230).
    scrollTop = 50;
    snapshot.liveScrollTop = 50;

    // 3000px of older messages prepended above without browser auto-anchoring -> anchor shifted down to 3230.
    scrollHeight = 5000;
    anchorTop = 3230;
    const plan = computePrependScrollTarget(container, content, snapshot);
    // Preserves live scroll (50 + 3000 = 3050), NOT stale 200 + 3000 = 3200.
    expect(plan).toEqual({ nextScrollTop: 3050, resolved: true });

    // If a browser already auto-anchored (scrollTop=3050, anchorTop=230), drift is 0 -> no double-shift.
    scrollTop = 3050;
    anchorTop = 230;
    const alreadyAnchored = computePrependScrollTarget(container, content, snapshot);
    expect(alreadyAnchored).toEqual({ nextScrollTop: 3050, resolved: true });
  });
});

describe("MessageTimeline progressive windowing integration", () => {
  it("mounts all rows with no load-earlier button when within initial window size", () => {
    const messages = makeMessages(10);
    const { container } = render(
      <MemoryRouter>
        <MessageTimeline messages={messages} windowInitialSize={10} windowStep={5} />
      </MemoryRouter>,
    );

    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(10);
    expect(container.querySelector('[data-part="timeline-load-earlier"]')).toBeNull();
  });

  it("mounts only the trailing window for long sessions and expands on load-earlier click", () => {
    const messages = makeMessages(24);
    const { container, getByRole } = render(
      <MemoryRouter>
        <MessageTimeline messages={messages} windowInitialSize={10} windowStep={8} />
      </MemoryRouter>,
    );

    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(10);
    const loadBtn = getByRole("button", { name: /加载更早消息（还有 14 条）/ });
    expect(loadBtn).toBeTruthy();

    fireEvent.click(loadBtn);
    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(18);
    expect(getByRole("button", { name: /加载更早消息（还有 6 条）/ })).toBeTruthy();

    fireEvent.click(getByRole("button", { name: /加载更早消息（还有 6 条）/ }));
    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(24);
    expect(container.querySelector('[data-part="timeline-load-earlier"]')).toBeNull();
  });

  it("auto-expands hidden history when in-chat Find matches an earlier unmounted message", () => {
    const messages = makeMessages(20);
    messages[1] = {
      ...messages[1]!,
      text: "Here is the UNIQUE_OLD_TOKEN in early history",
    };

    const { container, getByPlaceholderText } = render(
      <MemoryRouter>
        <MessageTimeline
          messages={messages}
          findOpen
          windowInitialSize={8}
          windowStep={6}
        />
      </MemoryRouter>,
    );

    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(8);

    const input = getByPlaceholderText(/查找/);
    fireEvent.change(input, { target: { value: "UNIQUE_OLD_TOKEN" } });

    // Window expanded synchronously down to message #1 so Find highlights it immediately.
    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(19);
    expect(container.textContent).toContain("UNIQUE_OLD_TOKEN");
    expect(container.textContent).toContain("第 1 / 共 1 处");
    expect(container.querySelectorAll("mark").length).toBe(1);
  });

  it("expands window and scrolls when clicking an unmounted earlier turn in TurnNavigator", () => {
    const messages = makeMessages(20);
    const scrollToSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      writable: true,
      value: scrollToSpy,
    });
    if (!window.matchMedia) {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }),
      });
    }

    const { container, getByLabelText } = render(
      <MemoryRouter>
        <MessageTimeline messages={messages} windowInitialSize={8} windowStep={6} />
      </MemoryRouter>,
    );

    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(8);
    // TurnNavigator renders all 10 user turns even when early turns are outside the DOM window.
    const firstTurnButton = getByLabelText("定位到第 1 轮对话");
    fireEvent.click(firstTurnButton);

    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(20);
    expect(scrollToSpy).toHaveBeenCalled();
  });

  it("resets window cleanly when switching to another long session", () => {
    const sessionA = makeMessages(20, "a");
    const sessionB = makeMessages(20, "b");
    const { container, getByRole, rerender } = render(
      <MemoryRouter>
        <MessageTimeline messages={sessionA} windowInitialSize={8} windowStep={12} />
      </MemoryRouter>,
    );

    fireEvent.click(getByRole("button", { name: /加载更早消息/ }));
    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(20);

    rerender(
      <MemoryRouter>
        <MessageTimeline messages={sessionB} windowInitialSize={8} windowStep={12} />
      </MemoryRouter>,
    );

    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(8);
    expect(container.textContent).toContain("b message number 19");
    expect(container.textContent).not.toContain("b message number 0");
  });
});
