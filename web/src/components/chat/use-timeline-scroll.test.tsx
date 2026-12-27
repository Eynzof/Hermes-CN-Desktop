// @vitest-environment jsdom
import { useRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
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
});
