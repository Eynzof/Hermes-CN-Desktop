// @vitest-environment jsdom
import { useRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTimelineScroll } from "./use-timeline-scroll";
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
  onHandle: (handle: { pinToBottom: () => void; jumpToLatest: () => void }) => void;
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

describe("useTimelineScroll bottom inset resilience", () => {
  it("observes timeline content border-box and re-pins only while following", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    let handle: { pinToBottom: () => void; jumpToLatest: () => void } | null = null;
    let scrollHeight = 1200;
    const clientHeight = 600;
    let scrollTop = 0;

    const { getByTestId, container } = render(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, text: "hello" }}
        onHandle={(next) => { handle = next; }}
      />,
    );

    const viewport = getByTestId("viewport");
    const content = getByTestId("content");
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

    // Verifies border-box observation on list content (catches padding-bottom inset changes).
    const observer = RecordingResizeObserver.instances[0]!;
    const contentObservation = observer.observed.find((item) => item.target === content);
    expect(contentObservation?.options).toEqual({ box: "border-box" });

    // Composer grows (+96px padding-bottom) while following -> re-pins to new bottom.
    scrollHeight = 1296;
    act(() => {
      handle!.pinToBottom();
    });
    expect(scrollTop).toBe(696);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("following");

    // User scrolls upward into reading mode.
    scrollTop = 260;
    act(() => {
      fireEvent.scroll(viewport);
    });
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");

    // Composer grows again while user is reading history -> must NOT yank scrollTop.
    scrollHeight = 1420;
    act(() => {
      handle!.pinToBottom();
      observer.trigger();
    });
    expect(scrollTop).toBe(260);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");

    // Clicking jump-to-latest re-enters following and pins to bottom.
    act(() => {
      handle!.jumpToLatest();
    });
    expect(scrollTop).toBe(820);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("following");
  });

  it("glides smoothly via damped rAF while streaming and cancels immediately on user upward scroll", () => {
    globalThis.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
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
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockReturnValue({
        matches: false,
        media: "",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    );

    const stepRaf = (dtMs = 16.67) => {
      now += dtMs;
      const batch = Array.from(rafCallbacks.values());
      rafCallbacks.clear();
      batch.forEach((cb) => cb(now));
    };

    let scrollHeight = 1200;
    const clientHeight = 600;
    let scrollTop = 600;

    let handle: { pinToBottom: () => void; jumpToLatest: () => void } | null = null;
    const { getByTestId, container, rerender } = render(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "streaming", text: "hello" }}
        onHandle={(next) => { handle = next; }}
      />,
    );

    const viewport = getByTestId("viewport");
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

    const observer = RecordingResizeObserver.instances[0]!;

    // Streaming adds +120px height -> damped rAF glide instead of 1-frame hard jump.
    scrollHeight = 1320;
    act(() => {
      observer.trigger();
    });
    expect(scrollTop).toBe(600);
    expect(rafCallbacks.size).toBe(1);

    act(() => {
      stepRaf(16.67);
    });
    expect(scrollTop).toBeGreaterThan(600);
    expect(scrollTop).toBeLessThan(720);

    // Drain remaining damped frames to reach exact bottom.
    let guard = 0;
    while (rafCallbacks.size > 0 && guard < 60) {
      guard += 1;
      act(() => {
        stepRaf(16.67);
      });
    }
    expect(scrollTop).toBe(720);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("following");

    // Next streaming burst +120px starts gliding, then user wheels upward mid-glide -> must cancel immediately.
    scrollHeight = 1440;
    act(() => {
      observer.trigger();
    });
    expect(rafCallbacks.size).toBe(1);
    act(() => {
      stepRaf(16.67);
    });
    const beforeUpwardWheel = scrollTop;
    expect(beforeUpwardWheel).toBeLessThan(840);

    act(() => {
      fireEvent.wheel(viewport, { deltaY: -80 });
    });
    expect(rafCallbacks.size).toBe(0);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");

    // Further streaming height growth must NOT fight or pull user back to bottom.
    scrollHeight = 1600;
    act(() => {
      observer.trigger();
    });
    expect(rafCallbacks.size).toBe(0);
    expect(scrollTop).toBe(beforeUpwardWheel);

    // Re-enter following, then test: (1) upward scrollbar drag cancels mid-glide,
    // (2) large jump > 400px snaps directly, (3) streaming completion snaps remaining gap.
    act(() => {
      handle!.jumpToLatest();
    });
    expect(scrollTop).toBe(1000);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("following");

    // Large jump (+500px > 400px) snaps directly without lagging.
    scrollHeight = 2100;
    act(() => {
      observer.trigger();
    });
    expect(rafCallbacks.size).toBe(0);
    expect(scrollTop).toBe(1500);

    // Moderate growth (+100px) starts gliding, then upward scrollbar drag cancels immediately.
    scrollHeight = 2200;
    act(() => {
      observer.trigger();
    });
    expect(rafCallbacks.size).toBe(1);
    scrollTop = 1200;
    act(() => {
      fireEvent.scroll(viewport);
    });
    expect(rafCallbacks.size).toBe(0);
    expect(container.firstElementChild?.getAttribute("data-mode")).toBe("reading");

    // Re-enter following, start a glide (+100px), then complete streaming -> snaps cleanly to bottom.
    act(() => {
      handle!.jumpToLatest();
    });
    expect(scrollTop).toBe(1600);
    scrollHeight = 2300;
    act(() => {
      observer.trigger();
    });
    expect(rafCallbacks.size).toBe(1);
    rerender(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "complete", text: "done" }}
        onHandle={(next) => { handle = next; }}
      />,
    );
    expect(rafCallbacks.size).toBe(0);
    expect(scrollTop).toBe(1700);
  });

  it("snaps directly during streaming when prefers-reduced-motion is enabled", () => {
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

    let scrollHeight = 1200;
    const clientHeight = 600;
    let scrollTop = 600;
    const { getByTestId } = render(
      <ScrollHarness
        latest={{ id: "m1", role: "assistant", createdAt: 1, status: "streaming", text: "hello" }}
        onHandle={() => {}}
      />,
    );
    const viewport = getByTestId("viewport");
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => scrollHeight });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => clientHeight });
    Object.defineProperty(viewport, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.min(Math.max(0, value), Math.max(0, scrollHeight - clientHeight));
      },
    });

    scrollHeight = 1320;
    act(() => {
      RecordingResizeObserver.instances[0]!.trigger();
    });
    expect(rafSpy).not.toHaveBeenCalled();
    expect(scrollTop).toBe(720);
  });
});
