// @vitest-environment jsdom
import { createRef, useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageTimeline } from "./message-timeline";
import {
  CAP_AT_TOP_MARGIN_PX,
  resolveFollowRole,
  useTimelineScroll,
} from "./use-timeline-scroll";
import type { ChatMessage } from "./chat-types";

class RecordingResizeObserver {
  static instances: RecordingResizeObserver[] = [];
  callback: ResizeObserverCallback;
  observed: Array<{ target: Element; options?: ResizeObserverOptions }> = [];

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    RecordingResizeObserver.instances.push(this);
  }

  observe(target: Element, options?: ResizeObserverOptions) {
    this.observed.push({ target, options });
  }

  unobserve() {}
  disconnect() {}

  trigger() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

const originalResizeObserver = globalThis.ResizeObserver;

afterEach(() => {
  cleanup();
  RecordingResizeObserver.instances = [];
  globalThis.ResizeObserver = originalResizeObserver;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function ScrollHarness({
  latest,
  onHandle,
}: {
  latest?: ChatMessage;
  onHandle: (handle: {
    pinToBottom: () => void;
    jumpToLatest: (opts?: { explicitUserJump?: boolean }) => void;
  }) => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const { mode, pinToBottom, jumpToLatest, onScroll, onWheel } = useTimelineScroll(
    viewportRef,
    contentRef,
    latest,
  );
  onHandle({ pinToBottom, jumpToLatest });

  return (
    <div data-mode={mode}>
      <div
        ref={viewportRef}
        data-testid="viewport"
        onScroll={onScroll}
        onWheel={onWheel}
      >
        <div ref={contentRef} data-testid="content" />
      </div>
    </div>
  );
}

function setupViewportMetrics(
  viewport: HTMLElement,
  initial: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  let scrollHeight = initial.scrollHeight;
  const clientHeight = initial.clientHeight;
  let scrollTop = initial.scrollTop;

  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    get: () => clientHeight,
  });
  Object.defineProperty(viewport, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.min(Math.max(0, value), Math.max(0, scrollHeight - clientHeight));
    },
  });

  return {
    getScrollTop: () => scrollTop,
    setScrollTop: (value: number) => {
      scrollTop = Math.min(Math.max(0, value), Math.max(0, scrollHeight - clientHeight));
    },
    setScrollHeight: (value: number) => {
      scrollHeight = value;
    },
  };
}

function installManualRaf() {
  let now = 1000;
  let nextId = 1;
  const rafCallbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((cb: FrameRequestCallback) => {
      const id = nextId++;
      rafCallbacks.set(id, cb);
      return id;
    }),
  );
  vi.stubGlobal(
    "cancelAnimationFrame",
    vi.fn((id: number) => {
      rafCallbacks.delete(id);
    }),
  );

  return {
    step(dtMs = 16.67) {
      now += dtMs;
      const batch = Array.from(rafCallbacks.values());
      rafCallbacks.clear();
      batch.forEach((cb) => cb(now));
    },
    pendingCount() {
      return rafCallbacks.size;
    },
  };
}

describe("useTimelineScroll bottom inset resilience", () => {
  it("observes timeline content border-box and re-pins only while following", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    let handle: {
      pinToBottom: () => void;
      jumpToLatest: (opts?: { explicitUserJump?: boolean }) => void;
    } | null = null;

    const { getByTestId, container } = render(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, text: "hello" }}
        onHandle={(next) => { handle = next; }}
      />,
    );

    const viewport = getByTestId("viewport");
    const content = getByTestId("content");
    const metrics = setupViewportMetrics(viewport, {
      scrollHeight: 1200,
      clientHeight: 600,
      scrollTop: 0,
    });

    const observer = RecordingResizeObserver.instances[0]!;
    const contentObservation = observer.observed.find((item) => item.target === content);
    expect(contentObservation?.options).toEqual({ box: "border-box" });

    metrics.setScrollHeight(1296);
    act(() => {
      handle!.pinToBottom();
    });
    expect(metrics.getScrollTop()).toBe(696);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("following");

    metrics.setScrollTop(260);
    act(() => {
      fireEvent.scroll(viewport);
    });
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");

    metrics.setScrollHeight(1420);
    act(() => {
      handle!.pinToBottom();
      observer.trigger();
    });
    expect(metrics.getScrollTop()).toBe(260);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");

    act(() => {
      handle!.jumpToLatest({ explicitUserJump: false });
    });
    expect(metrics.getScrollTop()).toBe(820);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("following");
  });

  it("glides smoothly via damped rAF while streaming and cancels immediately on user upward scroll", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    const raf = installManualRaf();
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockReturnValue({
        matches: false,
        media: "",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    );

    let handle: {
      pinToBottom: () => void;
      jumpToLatest: (opts?: { explicitUserJump?: boolean }) => void;
    } | null = null;
    const { getByTestId, container, rerender } = render(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "streaming", text: "hello" }}
        onHandle={(next) => { handle = next; }}
      />,
    );

    const viewport = getByTestId("viewport");
    const metrics = setupViewportMetrics(viewport, {
      scrollHeight: 1200,
      clientHeight: 600,
      scrollTop: 600,
    });

    const observer = RecordingResizeObserver.instances[0]!;

    metrics.setScrollHeight(1320);
    act(() => {
      observer.trigger();
    });
    expect(metrics.getScrollTop()).toBe(600);
    expect(raf.pendingCount()).toBe(1);

    act(() => {
      raf.step(16.67);
    });
    expect(metrics.getScrollTop()).toBeGreaterThan(600);
    expect(metrics.getScrollTop()).toBeLessThan(720);

    let guard = 0;
    while (raf.pendingCount() > 0 && guard < 60) {
      guard += 1;
      act(() => {
        raf.step(16.67);
      });
    }
    expect(metrics.getScrollTop()).toBe(720);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("following");

    // User wheels upward mid-glide -> cancels immediately.
    metrics.setScrollHeight(1440);
    act(() => {
      observer.trigger();
    });
    expect(raf.pendingCount()).toBe(1);
    act(() => {
      raf.step(16.67);
    });
    const beforeUpwardWheel = metrics.getScrollTop();
    expect(beforeUpwardWheel).toBeLessThan(840);

    act(() => {
      fireEvent.wheel(viewport, { deltaY: -80 });
    });
    expect(raf.pendingCount()).toBe(0);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");

    metrics.setScrollHeight(1600);
    act(() => {
      observer.trigger();
    });
    expect(raf.pendingCount()).toBe(0);
    expect(metrics.getScrollTop()).toBe(beforeUpwardWheel);

    // Re-enter following -> large jump > 400px snaps directly.
    act(() => {
      handle!.jumpToLatest({ explicitUserJump: false });
    });
    expect(metrics.getScrollTop()).toBe(1000);
    metrics.setScrollHeight(2100);
    act(() => {
      observer.trigger();
    });
    expect(raf.pendingCount()).toBe(0);
    expect(metrics.getScrollTop()).toBe(1500);

    // Streaming completion snaps cleanly to bottom.
    metrics.setScrollHeight(2200);
    act(() => {
      observer.trigger();
    });
    expect(raf.pendingCount()).toBe(1);
    rerender(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "complete", text: "done" }}
        onHandle={(next) => { handle = next; }}
      />,
    );
    expect(raf.pendingCount()).toBe(0);
    expect(metrics.getScrollTop()).toBe(1600);
  });

  it("cancels damped follow immediately on a 1px upward scrollbar drag without yanking back to bottom (P1-7)", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    const raf = installManualRaf();
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockReturnValue({
        matches: false,
        media: "",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    );

    let handle: {
      pinToBottom: () => void;
      jumpToLatest: (opts?: { explicitUserJump?: boolean }) => void;
    } | null = null;
    const { getByTestId, container } = render(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "streaming", text: "hello" }}
        onHandle={(next) => { handle = next; }}
      />,
    );

    const viewport = getByTestId("viewport");
    const metrics = setupViewportMetrics(viewport, {
      scrollHeight: 1200,
      clientHeight: 600,
      scrollTop: 600,
    });
    const observer = RecordingResizeObserver.instances[0]!;

    // Start damped glide toward target=720; advance 1 frame partway (~637).
    metrics.setScrollHeight(1320);
    act(() => {
      observer.trigger();
    });
    act(() => {
      raf.step(16.67);
    });
    const midTop = metrics.getScrollTop();
    expect(midTop).toBeGreaterThan(600);
    expect(midTop).toBeLessThan(710);
    expect(raf.pendingCount()).toBe(1);

    // Case A: User drags scrollbar UP by exactly 1px and scroll event fires.
    const draggedTop = midTop - 1;
    metrics.setScrollTop(draggedTop);
    act(() => {
      fireEvent.scroll(viewport);
    });
    expect(raf.pendingCount()).toBe(0);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");
    expect(metrics.getScrollTop()).toBe(draggedTop);

    // Further ResizeObserver updates must NOT pull back to 720.
    metrics.setScrollHeight(1400);
    act(() => {
      observer.trigger();
    });
    expect(metrics.getScrollTop()).toBe(draggedTop);
    expect(raf.pendingCount()).toBe(0);

    // Case B: User drags scrollbar UP by 1px and rAF tick fires BEFORE onScroll.
    act(() => {
      handle!.jumpToLatest({ explicitUserJump: false });
    });
    expect(metrics.getScrollTop()).toBe(800);
    metrics.setScrollHeight(920 + 600); // target = 920
    act(() => {
      observer.trigger();
    });
    act(() => {
      raf.step(16.67);
    });
    const midTop2 = metrics.getScrollTop();
    expect(midTop2).toBeGreaterThan(800);
    expect(midTop2).toBeLessThan(910);
    expect(raf.pendingCount()).toBe(1);

    // Move scrollTop up by 1px without firing scroll event, then run pending rAF.
    const draggedTop2 = midTop2 - 1;
    metrics.setScrollTop(draggedTop2);
    act(() => {
      raf.step(16.67);
    });
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");
    expect(metrics.getScrollTop()).toBe(draggedTop2);
    expect(raf.pendingCount()).toBe(0);
  });

  it("snaps cleanly to bottom with 0px gap when prefers-reduced-motion activates mid-glide or when streaming ends without pending rAF (P1-7)", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    const raf = installManualRaf();
    let reducedMotion = false;
    const mediaListeners = new Set<() => void>();

    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
        media: query,
        addEventListener: (_event: string, cb: () => void) => {
          if (query === "(prefers-reduced-motion: reduce)") mediaListeners.add(cb);
        },
        removeEventListener: (_event: string, cb: () => void) => {
          mediaListeners.delete(cb);
        },
      })),
    );

    const { getByTestId, rerender } = render(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "streaming", text: "hello" }}
        onHandle={() => {}}
      />,
    );
    const viewport = getByTestId("viewport");
    const metrics = setupViewportMetrics(viewport, {
      scrollHeight: 1200,
      clientHeight: 600,
      scrollTop: 600,
    });
    const observer = RecordingResizeObserver.instances[0]!;

    // Start damped glide (+120px) and advance 1 frame, leaving ~83px gap.
    metrics.setScrollHeight(1320);
    act(() => {
      observer.trigger();
    });
    act(() => {
      raf.step(16.67);
    });
    expect(metrics.getScrollTop()).toBeLessThan(720);
    expect(raf.pendingCount()).toBe(1);

    // Mid-glide reduced-motion flips ON without firing change event -> next rAF must snap to exact bottom (720), NOT strand an 83px gap.
    reducedMotion = true;
    act(() => {
      raf.step(16.67);
    });
    expect(metrics.getScrollTop()).toBe(720);
    expect(raf.pendingCount()).toBe(0);

    // Turn reduced-motion back off, start another glide, then trigger media query `change` event -> snaps immediately.
    reducedMotion = false;
    metrics.setScrollHeight(1440);
    act(() => {
      observer.trigger();
    });
    act(() => {
      raf.step(16.67);
    });
    expect(metrics.getScrollTop()).toBeLessThan(840);
    reducedMotion = true;
    act(() => {
      mediaListeners.forEach((cb) => cb());
    });
    expect(metrics.getScrollTop()).toBe(840);
    expect(raf.pendingCount()).toBe(0);

    // Even if streaming ends while following with NO pending rAF and a residual gap, completion unconditionally pins to bottom.
    reducedMotion = false;
    metrics.setScrollHeight(1540); // target = 940, no ResizeObserver fired -> no pending rAF
    expect(raf.pendingCount()).toBe(0);
    rerender(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "complete", text: "done" }}
        onHandle={() => {}}
      />,
    );
    expect(metrics.getScrollTop()).toBe(940);
  });

  it("snaps directly during streaming when prefers-reduced-motion is enabled from mount", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    const rafSpy = vi.fn();
    vi.stubGlobal("requestAnimationFrame", rafSpy);
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );

    const { getByTestId } = render(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "streaming", text: "hello" }}
        onHandle={() => {}}
      />,
    );
    const viewport = getByTestId("viewport");
    const metrics = setupViewportMetrics(viewport, {
      scrollHeight: 1200,
      clientHeight: 600,
      scrollTop: 600,
    });

    metrics.setScrollHeight(1320);
    act(() => {
      RecordingResizeObserver.instances[0]!.trigger();
    });
    expect(rafSpy).not.toHaveBeenCalled();
    expect(metrics.getScrollTop()).toBe(720);
  });

  it("skips pinToBottom on ResizeObserver while data-disclosure-animating is active in a finished chat", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;

    const { getByTestId, rerender } = render(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "complete", text: "done" }}
        onHandle={() => {}}
      />,
    );
    const viewport = getByTestId("viewport");
    const metrics = setupViewportMetrics(viewport, {
      scrollHeight: 1200,
      clientHeight: 600,
      scrollTop: 600,
    });
    const observer = RecordingResizeObserver.instances[0]!;

    // User expands a tool block near the bottom: disclosure sets data-disclosure-animating.
    viewport.dataset.disclosureAnimating = "1";
    metrics.setScrollHeight(1540);
    act(() => {
      observer.trigger();
    });
    // scrollTop must stay put so the clicked tool header never catapults upward.
    expect(metrics.getScrollTop()).toBe(600);

    // While actively streaming, new content still follows bottom even if a disclosure is animating.
    rerender(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "streaming", text: "live" }}
        onHandle={() => {}}
      />,
    );
    metrics.setScrollHeight(1700);
    act(() => {
      observer.trigger();
    });
    expect(metrics.getScrollTop()).toBeGreaterThanOrEqual(600);

    // Once disclosure finishes and attribute is cleared, normal non-streaming resizes resume pinning.
    delete viewport.dataset.disclosureAnimating;
    rerender(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "complete", text: "done" }}
        onHandle={() => {}}
      />,
    );
    metrics.setScrollHeight(1750);
    act(() => {
      observer.trigger();
    });
    expect(metrics.getScrollTop()).toBe(1150);
  });

  it("mirrors streaming state onto data-timeline-streaming and cleans up on completion or unmount", () => {
    const { getByTestId, rerender, unmount } = render(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "streaming", text: "live" }}
        onHandle={() => {}}
      />,
    );
    const viewport = getByTestId("viewport");
    expect(viewport.dataset.timelineStreaming).toBe("true");

    rerender(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "complete", text: "done" }}
        onHandle={() => {}}
      />,
    );
    expect(viewport.dataset.timelineStreaming).toBeUndefined();

    rerender(
      <ScrollHarness
        latest={{ id: "m2", role: "assistant", createdAt: 2, status: "streaming", text: "again" }}
        onHandle={() => {}}
      />,
    );
    expect(viewport.dataset.timelineStreaming).toBe("true");

    unmount();
    expect(viewport.dataset.timelineStreaming).toBeUndefined();
  });
});

function CapAtTopHarness({
  latest,
  onHandle,
}: {
  latest?: ChatMessage;
  onHandle: (handle: { pinToBottom: () => void; jumpToLatest: () => void }) => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const { mode, followRole, streamingCapped, pinToBottom, jumpToLatest, onScroll, onWheel } =
    useTimelineScroll(viewportRef, contentRef, latest);
  onHandle({ pinToBottom, jumpToLatest });

  return (
    <div
      data-mode={mode}
      data-follow-role={followRole}
      data-streaming-capped={streamingCapped ? "true" : "false"}
    >
      <div ref={viewportRef} data-testid="viewport" onScroll={onScroll} onWheel={onWheel}>
        <div ref={contentRef} data-testid="content">
          {latest ? (
            <div
              data-testid="latest-item"
              data-part="timeline-item"
              data-message-id={latest.id}
              data-streaming={latest.status === "streaming" ? "true" : undefined}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

describe("useTimelineScroll CapAtTop vs ToFoot (H250 1.1)", () => {
  it("classifies user messages as ToFoot and streaming assistant replies as CapAtTop", () => {
    expect(resolveFollowRole({ id: "u1", role: "user", createdAt: 1, text: "hi" })).toBe("ToFoot");
    expect(
      resolveFollowRole({ id: "a1", role: "assistant", createdAt: 2, status: "streaming", text: "..." }),
    ).toBe("CapAtTop");
    expect(
      resolveFollowRole({ id: "a1", role: "assistant", createdAt: 2, status: "complete", text: "done" }),
    ).toBe("ToFoot");
  });

  it("stops scrolling once a long streaming assistant reply reaches top margin, exposes streamingCapped, keeps position on finish, and uncappped jumps on demand", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );

    let handle: {
      pinToBottom: () => void;
      jumpToLatest: (opts?: { explicitUserJump?: boolean }) => void;
    } | null = null;
    const { getByTestId, container, rerender } = render(
      <CapAtTopHarness
        latest={{ id: "a-long", role: "assistant", createdAt: 2, status: "streaming", text: "intro" }}
        onHandle={(next) => { handle = next; }}
      />,
    );

    const viewport = getByTestId("viewport");
    const bubbleItem = getByTestId("latest-item");
    const metrics = setupViewportMetrics(viewport, {
      scrollHeight: 1100,
      clientHeight: 600,
      scrollTop: 500,
    });
    // Assistant reply begins at scroll offset 900 -> CapAtTop ceiling is 900 - 24 = 876.
    Object.defineProperty(bubbleItem, "offsetTop", { configurable: true, get: () => 900 });
    const observer = RecordingResizeObserver.instances[0]!;

    // Short growth (maxScrollTop = 800 <= 876): follows bottom normally without capping.
    metrics.setScrollHeight(1400);
    act(() => {
      observer.trigger();
    });
    expect(metrics.getScrollTop()).toBe(800);
    expect(container.firstElementChild?.getAttribute("data-streaming-capped")).toBe("false");

    // Long growth (maxScrollTop = 1500 > 876): stops at cap (876) so opening lines stay in view!
    metrics.setScrollHeight(2100);
    act(() => {
      observer.trigger();
    });
    expect(metrics.getScrollTop()).toBe(900 - CAP_AT_TOP_MARGIN_PX);
    expect(container.firstElementChild?.getAttribute("data-streaming-capped")).toBe("true");

    // Further growth to 3000px MUST NOT push opening lines off-screen.
    metrics.setScrollHeight(3000);
    act(() => {
      observer.trigger();
    });
    expect(metrics.getScrollTop()).toBe(900 - CAP_AT_TOP_MARGIN_PX);
    expect(container.firstElementChild?.getAttribute("data-streaming-capped")).toBe("true");

    // When streaming completes while capped, viewport stays anchored at opening lines (never catapulted to 2400).
    rerender(
      <CapAtTopHarness
        latest={{ id: "a-long", role: "assistant", createdAt: 2, status: "complete", text: "full reply" }}
        onHandle={(next) => { handle = next; }}
      />,
    );
    expect(metrics.getScrollTop()).toBe(900 - CAP_AT_TOP_MARGIN_PX);
    expect(container.firstElementChild?.getAttribute("data-streaming-capped")).toBe("false");
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");

    // Clicking jumpToLatest explicitly jumps to the actual bottom.
    act(() => {
      handle!.jumpToLatest();
    });
    expect(metrics.getScrollTop()).toBe(2400);

    // Sending a new user message (`ToFoot`) always pins to bottom.
    metrics.setScrollHeight(3200);
    rerender(
      <CapAtTopHarness
        latest={{ id: "u-next", role: "user", createdAt: 3, status: "complete", text: "follow up" }}
        onHandle={(next) => { handle = next; }}
      />,
    );
    expect(metrics.getScrollTop()).toBe(2600);
    expect(container.firstElementChild?.getAttribute("data-follow-role")).toBe("ToFoot");
  });

  it("animates smoothly via fast ease-out rAF on explicit jumpToLatest, tracks dynamic height, and cancels on mid-flight upward scroll (H265)", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    const raf = installManualRaf();
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockReturnValue({
        matches: false,
        media: "",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    );

    let handle: {
      pinToBottom: () => void;
      jumpToLatest: (opts?: { explicitUserJump?: boolean }) => void;
    } | null = null;
    const { getByTestId, container } = render(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "complete", text: "long chat" }}
        onHandle={(next) => { handle = next; }}
      />,
    );

    const viewport = getByTestId("viewport");
    const metrics = setupViewportMetrics(viewport, {
      scrollHeight: 3600,
      clientHeight: 600,
      scrollTop: 200,
    });
    act(() => {
      fireEvent.scroll(viewport);
    });

    // 1. Clicking "回到底部" (default explicitUserJump=true) schedules rAF instead of snapping at 0ms.
    act(() => {
      handle!.jumpToLatest();
    });
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("following");
    expect(raf.pendingCount()).toBe(1);
    expect(metrics.getScrollTop()).toBe(200);

    // Intermediate frame progresses smoothly partway toward target (3000) without snapping immediately.
    act(() => {
      raf.step(16.67);
    });
    const afterFrame1 = metrics.getScrollTop();
    expect(afterFrame1).toBeGreaterThan(200);
    expect(afterFrame1).toBeLessThan(3000);
    expect(raf.pendingCount()).toBe(1);

    // Dynamic height grows mid-animation (e.g. new content arrives) -> smoothly lands on updated bottom (3200).
    metrics.setScrollHeight(3800);
    let frames = 1;
    while (raf.pendingCount() > 0 && frames < 30) {
      frames += 1;
      act(() => {
        raf.step(16.67);
      });
    }
    expect(frames).toBeGreaterThan(2);
    expect(frames).toBeLessThanOrEqual(16);
    expect(metrics.getScrollTop()).toBe(3200);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("following");

    // 2. User wheels upward mid-flight -> immediately cancels rAF and enters reading mode.
    metrics.setScrollTop(400);
    act(() => {
      fireEvent.scroll(viewport);
    });
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");

    act(() => {
      handle!.jumpToLatest();
    });
    expect(raf.pendingCount()).toBe(1);
    act(() => {
      raf.step(16.67);
    });
    const midFlightTop = metrics.getScrollTop();
    expect(midFlightTop).toBeGreaterThan(400);
    expect(midFlightTop).toBeLessThan(3200);

    act(() => {
      fireEvent.wheel(viewport, { deltaY: -60 });
    });
    expect(raf.pendingCount()).toBe(0);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");
    expect(metrics.getScrollTop()).toBe(midFlightTop);

    // 3. Upward scrollbar drag mid-flight (before onScroll) also aborts cleanly in rAF step.
    act(() => {
      handle!.jumpToLatest();
    });
    act(() => {
      raf.step(16.67);
    });
    const draggedTop = metrics.getScrollTop() - 2;
    metrics.setScrollTop(draggedTop);
    act(() => {
      raf.step(16.67);
    });
    expect(raf.pendingCount()).toBe(0);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");
    expect(metrics.getScrollTop()).toBe(draggedTop);

    // 4. explicitUserJump: false remains synchronous (0ms, no rAF).
    act(() => {
      handle!.jumpToLatest({ explicitUserJump: false });
    });
    expect(raf.pendingCount()).toBe(0);
    expect(metrics.getScrollTop()).toBe(3200);
  });

  it("P0-1: keeps CapAtTop armed after startPromptAtom + jumpRef followAcceptedSend and pinRef composer resize", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );

    const jumpRef = createRef<() => void>();
    const pinRef = createRef<() => void>();
    const messages: ChatMessage[] = [
      { id: "m1", role: "user", createdAt: 1_000, text: "旧消息" },
      { id: "m2", role: "assistant", createdAt: 2_000, text: "旧回复", status: "complete" },
      { id: "live-user", role: "user", createdAt: 3_000, text: "请详细展开" },
      { id: "live-assistant", role: "assistant", createdAt: 3_001, text: "开篇第一段", status: "streaming" },
    ];

    const origOffsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
    Object.defineProperty(HTMLElement.prototype, "offsetTop", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.messageId === "live-assistant" ? 900 : 0;
      },
    });

    try {
      const { container } = render(
        <MemoryRouter>
          <MessageTimeline jumpRef={jumpRef} pinRef={pinRef} messages={messages} />
        </MemoryRouter>,
      );

      const viewport = container.querySelector<HTMLElement>('[data-part="timeline-scroll"]')!;
      const metrics = setupViewportMetrics(viewport, {
        scrollHeight: 1100,
        clientHeight: 600,
        scrollTop: 500,
      });
      const observer = RecordingResizeObserver.instances[0]!;

      // DetailRoute calls followAcceptedSend -> jumpRef.current() immediately after startPromptAtom.
      act(() => {
        jumpRef.current?.();
      });
      expect(metrics.getScrollTop()).toBe(500);

      // Assistant reply streams past viewport -> MUST stop at CapAtTop (900 - 24 = 876), NOT uncapped to bottom!
      metrics.setScrollHeight(2400);
      act(() => {
        observer.trigger();
      });
      expect(metrics.getScrollTop()).toBe(900 - CAP_AT_TOP_MARGIN_PX);
      expect(screen.getByTestId("streaming-capped-indicator")).toBeTruthy();

      // Composer grows and invokes pinRef.current() -> MUST preserve CapAtTop instead of yanking to 1800!
      act(() => {
        pinRef.current?.();
      });
      expect(metrics.getScrollTop()).toBe(900 - CAP_AT_TOP_MARGIN_PX);

      // Explicitly clicking "新内容持续生成中 ↓" uncamps and jumps straight to the bottom (1800).
      fireEvent.click(screen.getByTestId("streaming-capped-indicator"));
      expect(metrics.getScrollTop()).toBe(1800);
      expect(screen.queryByTestId("streaming-capped-indicator")).toBeNull();
    } finally {
      if (origOffsetTop) Object.defineProperty(HTMLElement.prototype, "offsetTop", origOffsetTop);
    }
  });

  it("P1-2: resumes foot-following when user scrolls up into reading from CapAtTop and then scrolls back down to bottom", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );

    const { getByTestId, container } = render(
      <CapAtTopHarness
        latest={{ id: "a-stream", role: "assistant", createdAt: 2, status: "streaming", text: "streaming..." }}
        onHandle={() => {}}
      />,
    );

    const viewport = getByTestId("viewport");
    const bubbleItem = getByTestId("latest-item");
    const metrics = setupViewportMetrics(viewport, {
      scrollHeight: 1100,
      clientHeight: 600,
      scrollTop: 500,
    });
    Object.defineProperty(bubbleItem, "offsetTop", { configurable: true, get: () => 900 });
    const observer = RecordingResizeObserver.instances[0]!;

    // Overflow -> CapAtTop engages at 876.
    metrics.setScrollHeight(2100);
    act(() => {
      observer.trigger();
    });
    expect(metrics.getScrollTop()).toBe(876);
    expect(container.firstElementChild?.getAttribute("data-streaming-capped")).toBe("true");

    // User scrolls UP into reading mode (streamingCapped clears to false).
    act(() => {
      fireEvent.wheel(viewport, { deltaY: -120 });
    });
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");
    expect(container.firstElementChild?.getAttribute("data-streaming-capped")).toBe("false");

    // User manually scrolls down to the foot (scrollTop = 1480, distance = 20 <= 120).
    metrics.setScrollTop(1480);
    act(() => {
      fireEvent.scroll(viewport);
    });
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("following");

    // Subsequent streaming growth MUST follow the foot (1900), NOT re-cap at 876!
    metrics.setScrollHeight(2500);
    act(() => {
      observer.trigger();
    });
    expect(metrics.getScrollTop()).toBe(1900);
    expect(container.firstElementChild?.getAttribute("data-streaming-capped")).toBe("false");
  });
});
