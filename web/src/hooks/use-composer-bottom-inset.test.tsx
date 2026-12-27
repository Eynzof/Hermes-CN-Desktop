// @vitest-environment jsdom
import { useRef } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TIMELINE_BOTTOM_INSET_VAR,
  measureComposerDockHeight,
  useComposerBottomInset,
} from "./use-composer-bottom-inset";

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  callback: ResizeObserverCallback;
  observed: Element[] = [];
  disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  observe(target: Element) {
    this.observed.push(target);
  }

  unobserve() {}

  disconnect() {
    this.disconnected = true;
  }

  trigger(target: Element, blockSize: number) {
    this.callback(
      [
        {
          target,
          borderBoxSize: [{ blockSize, inlineSize: 720 }] as unknown as ReadonlyArray<ResizeObserverSize>,
          contentBoxSize: [{ blockSize, inlineSize: 720 }] as unknown as ReadonlyArray<ResizeObserverSize>,
          devicePixelContentBoxSize: [],
          contentRect: {
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            right: 720,
            bottom: blockSize,
            width: 720,
            height: blockSize,
            toJSON: () => ({}),
          },
        } as ResizeObserverEntry,
      ],
      this as unknown as ResizeObserver,
    );
  }
}

const originalResizeObserver = globalThis.ResizeObserver;

afterEach(() => {
  cleanup();
  MockResizeObserver.instances = [];
  globalThis.ResizeObserver = originalResizeObserver;
});

function DockHarness({
  initialHeight,
  onInsetChange,
}: {
  initialHeight: number;
  onInsetChange?: (px: number) => void;
}) {
  const targetRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  useComposerBottomInset(targetRef, dockRef, { onInsetChange });

  return (
    <div ref={targetRef} data-testid="chat-column">
      <div
        ref={(node) => {
          dockRef.current = node;
          if (node) {
            Object.defineProperty(node, "offsetHeight", {
              configurable: true,
              value: initialHeight,
            });
          }
        }}
        data-testid="composer-dock"
      />
    </div>
  );
}

describe("useComposerBottomInset", () => {
  it("measures initial dock height synchronously and tracks dynamic composer expansion and collapse", () => {
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    const onInsetChange = vi.fn();

    const { getByTestId, unmount } = render(
      <DockHarness initialHeight={144} onInsetChange={onInsetChange} />,
    );

    const column = getByTestId("chat-column");
    const dock = getByTestId("composer-dock");

    expect(column.style.getPropertyValue(TIMELINE_BOTTOM_INSET_VAR)).toBe("144px");
    expect(onInsetChange).toHaveBeenCalledTimes(1);
    expect(onInsetChange).toHaveBeenLastCalledWith(144);

    expect(MockResizeObserver.instances).toHaveLength(1);
    const observer = MockResizeObserver.instances[0]!;
    expect(observer.observed).toContain(dock);

    // Multiline typing / QueuePanel expands the composer dock.
    act(() => {
      observer.trigger(dock, 236.4);
    });
    expect(column.style.getPropertyValue(TIMELINE_BOTTOM_INSET_VAR)).toBe("237px");
    expect(onInsetChange).toHaveBeenCalledTimes(2);
    expect(onInsetChange).toHaveBeenLastCalledWith(237);

    // Duplicate height does not trigger redundant writes or callbacks.
    act(() => {
      observer.trigger(dock, 236.2);
    });
    expect(onInsetChange).toHaveBeenCalledTimes(2);

    // After sending, composer collapses back to single-line height.
    act(() => {
      observer.trigger(dock, 144);
    });
    expect(column.style.getPropertyValue(TIMELINE_BOTTOM_INSET_VAR)).toBe("144px");
    expect(onInsetChange).toHaveBeenCalledTimes(3);
    expect(onInsetChange).toHaveBeenLastCalledWith(144);

    unmount();
    expect(observer.disconnected).toBe(true);
    expect(column.style.getPropertyValue(TIMELINE_BOTTOM_INSET_VAR)).toBe("");
  });

  it("preserves CSS fallback inset when layout height is zero in non-layout environments", () => {
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    const onInsetChange = vi.fn();

    const { getByTestId } = render(
      <DockHarness initialHeight={0} onInsetChange={onInsetChange} />,
    );

    const column = getByTestId("chat-column");
    expect(column.style.getPropertyValue(TIMELINE_BOTTOM_INSET_VAR)).toBe("");
    expect(onInsetChange).not.toHaveBeenCalled();
  });

  it("prefers borderBoxSize over offsetHeight and getBoundingClientRect", () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "offsetHeight", { configurable: true, value: 150 });
    el.getBoundingClientRect = () =>
      ({ height: 999, width: 700, top: 0, left: 0, right: 700, bottom: 999, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

    expect(measureComposerDockHeight(el)).toBe(150);
    expect(
      measureComposerDockHeight(el, {
        borderBoxSize: [{ blockSize: 182.1, inlineSize: 700 }],
      } as unknown as ResizeObserverEntry),
    ).toBe(183);
  });
});
