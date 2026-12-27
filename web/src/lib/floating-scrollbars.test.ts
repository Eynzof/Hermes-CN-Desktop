// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FLOATING_SCROLLBAR_HIDE_AFTER_MS,
  FLOATING_SCROLLBAR_INSET_PX,
  FLOATING_SCROLLBAR_NEAR_PX,
  FLOATING_SCROLLBAR_SIZE_PX,
  FLOATING_SCROLLBAR_THUMB_CLASS,
  startFloatingScrollbars,
} from "./floating-scrollbars";

function mockMatchMedia(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query === "(pointer: fine)" ? matches : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function makePointerEvent(
  type: string,
  init: { clientX?: number; clientY?: number; pointerType?: string; button?: number; pointerId?: number; bubbles?: boolean } = {},
): Event {
  const event = new MouseEvent(type, {
    bubbles: init.bubbles ?? true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
  });
  Object.defineProperty(event, "pointerType", { value: init.pointerType ?? "mouse" });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  return event;
}

interface PaneMetrics {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  scrollHeight?: number;
  scrollWidth?: number;
  overflowY?: string;
  overflowX?: string;
  scrollPaddingTop?: string;
  scrollPaddingBottom?: string;
  scrollPaddingRight?: string;
}

function createScrollablePane(metrics: PaneMetrics = {}) {
  const host = document.createElement("div");
  const pane = document.createElement("div");
  const child = document.createElement("div");
  pane.appendChild(child);
  host.appendChild(pane);
  document.body.appendChild(host);

  const left = metrics.left ?? 100;
  const top = metrics.top ?? 50;
  const width = metrics.width ?? 300;
  const height = metrics.height ?? 400;
  const scrollHeight = metrics.scrollHeight ?? 1200;
  const scrollWidth = metrics.scrollWidth ?? width;

  pane.style.overflowY = metrics.overflowY ?? "auto";
  pane.style.overflowX = metrics.overflowX ?? "hidden";
  if (metrics.scrollPaddingTop) pane.style.scrollPaddingTop = metrics.scrollPaddingTop;
  if (metrics.scrollPaddingBottom) pane.style.scrollPaddingBottom = metrics.scrollPaddingBottom;
  if (metrics.scrollPaddingRight) pane.style.scrollPaddingRight = metrics.scrollPaddingRight;

  Object.defineProperty(pane, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(pane, "clientHeight", { configurable: true, value: height });
  Object.defineProperty(pane, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(pane, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(pane, "clientLeft", { configurable: true, value: 0 });
  Object.defineProperty(pane, "clientTop", { configurable: true, value: 0 });

  let scrollTop = 0;
  let scrollLeft = 0;
  Object.defineProperty(pane, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (v: number) => {
      scrollTop = Math.max(0, Math.min(scrollHeight - height, v));
    },
  });
  Object.defineProperty(pane, "scrollLeft", {
    configurable: true,
    get: () => scrollLeft,
    set: (v: number) => {
      scrollLeft = Math.max(0, Math.min(scrollWidth - width, v));
    },
  });

  pane.getBoundingClientRect = () =>
    ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;

  return { host, pane, child };
}

function activeThumbs(root: ParentNode = document): HTMLDivElement[] {
  return Array.from(root.querySelectorAll<HTMLDivElement>(`.${FLOATING_SCROLLBAR_THUMB_CLASS}[data-on]`));
}

function allThumbs(root: ParentNode = document): HTMLDivElement[] {
  return Array.from(root.querySelectorAll<HTMLDivElement>(`.${FLOATING_SCROLLBAR_THUMB_CLASS}`));
}

describe("startFloatingScrollbars", () => {
  let cleanup: (() => void) | null = null;
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let nextRafId = 1;

  function flushRaf() {
    for (let i = 0; i < 10 && rafQueue.length > 0; i++) {
      const batch = rafQueue.splice(0, rafQueue.length);
      for (const item of batch) {
        item.cb(performance.now());
      }
    }
  }

  beforeEach(() => {
    vi.useFakeTimers();
    rafQueue = [];
    nextRafId = 1;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafQueue = rafQueue.filter((item) => item.id !== id);
    });
    document.body.innerHTML = "";
    delete document.documentElement.dataset.floatingScrollbars;
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.innerHTML = "";
    delete document.documentElement.dataset.floatingScrollbars;
  });

  it("sets data-floating-scrollbars only on (pointer: fine) devices", () => {
    mockMatchMedia(false);
    cleanup = startFloatingScrollbars();
    expect("floatingScrollbars" in document.documentElement.dataset).toBe(false);
    cleanup();

    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    expect("floatingScrollbars" in document.documentElement.dataset).toBe(true);
  });

  it("keeps thumbs hidden at rest until scroll or pointer edge proximity", () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    createScrollablePane();
    flushRaf();
    expect(activeThumbs()).toHaveLength(0);
  });

  it("shows a 3px vertical thumb on scroll and auto-hides after 900ms", () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const { host, pane } = createScrollablePane({
      left: 100,
      top: 50,
      width: 300,
      height: 400,
      scrollHeight: 1200,
      scrollPaddingTop: "60px",
    });

    pane.scrollTop = 200;
    pane.dispatchEvent(new Event("scroll", { bubbles: false }));
    flushRaf();

    const thumbs = activeThumbs(host);
    expect(thumbs).toHaveLength(1);
    const yThumb = thumbs[0]!;
    expect(yThumb.dataset.axis).toBe("y");
    expect(yThumb.style.width).toBe(`${FLOATING_SCROLLBAR_SIZE_PX}px`);
    // Track height = 400 - 60 = 340, thumb height = (340 * 400 / 1200) - 4 ≈ 109.33px
    expect(parseFloat(yThumb.style.height)).toBeGreaterThan(100);
    expect(parseFloat(yThumb.style.height)).toBeLessThan(120);
    // Horizontal x coordinate = left (100) + width (300) - SIZE (3) - INSET (2) = 395
    expect(yThumb.style.transform).toContain(`translate(${100 + 300 - FLOATING_SCROLLBAR_SIZE_PX - FLOATING_SCROLLBAR_INSET_PX}px,`);

    // Still visible just before 900ms
    vi.advanceTimersByTime(FLOATING_SCROLLBAR_HIDE_AFTER_MS - 50);
    flushRaf();
    expect(activeThumbs(host)).toHaveLength(1);

    // Hidden once 900ms elapses
    vi.advanceTimersByTime(60);
    flushRaf();
    expect(activeThumbs(host)).toHaveLength(0);
  });

  it("shows thumb when pointer is within 12px of right edge and updates scrollTop on drag", () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const { host, pane, child } = createScrollablePane({
      left: 100,
      top: 50,
      width: 300,
      height: 400,
      scrollHeight: 1200,
    });

    // Hover over pane interior (far from right edge): thumb stays hidden
    child.dispatchEvent(makePointerEvent("pointerover", { clientX: 200, clientY: 150 }));
    flushRaf();
    vi.runOnlyPendingTimers();
    flushRaf();
    expect(activeThumbs(host)).toHaveLength(0);

    // Move pointer within NEAR (12px) of right edge (right = 400 -> clientX = 392)
    child.dispatchEvent(
      makePointerEvent("pointermove", {
        clientX: 400 - (FLOATING_SCROLLBAR_NEAR_PX - 4),
        clientY: 150,
      }),
    );
    flushRaf();

    const thumbs = activeThumbs(host);
    expect(thumbs).toHaveLength(1);
    const yThumb = thumbs[0]!;

    // Drag thumb downward by 100px
    const setPointerCapture = vi.fn();
    yThumb.setPointerCapture = setPointerCapture;
    yThumb.dispatchEvent(makePointerEvent("pointerdown", { clientX: 396, clientY: 60, button: 0, pointerId: 7 }));
    expect(setPointerCapture).toHaveBeenCalledWith(7);
    expect("drag" in yThumb.dataset).toBe(true);

    yThumb.dispatchEvent(makePointerEvent("pointermove", { clientX: 396, clientY: 160, pointerId: 7 }));
    expect(pane.scrollTop).toBeGreaterThan(250);

    yThumb.dispatchEvent(makePointerEvent("pointerup", { clientX: 396, clientY: 160, pointerId: 7 }));
    expect("drag" in yThumb.dataset).toBe(false);

    // Moving pointer away from the edge hides the thumb after 900ms
    child.dispatchEvent(makePointerEvent("pointermove", { clientX: 200, clientY: 150 }));
    flushRaf();
    vi.advanceTimersByTime(FLOATING_SCROLLBAR_HIDE_AFTER_MS + 20);
    flushRaf();
    expect(activeThumbs(host)).toHaveLength(0);
  });

  it("renders a 3px horizontal thumb for overflow-x: auto and skips hidden overflow-x", () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();

    const { host: hostAuto, pane: paneAuto } = createScrollablePane({
      width: 300,
      height: 200,
      scrollWidth: 900,
      scrollHeight: 200,
      overflowX: "auto",
      overflowY: "hidden",
    });
    paneAuto.scrollLeft = 100;
    paneAuto.dispatchEvent(new Event("scroll", { bubbles: false }));
    flushRaf();
    const xThumbs = activeThumbs(hostAuto);
    expect(xThumbs).toHaveLength(1);
    expect(xThumbs[0]!.dataset.axis).toBe("x");
    expect(xThumbs[0]!.style.height).toBe(`${FLOATING_SCROLLBAR_SIZE_PX}px`);

    // Pane with overflow-x: hidden must not get a horizontal thumb even if scrollWidth > clientWidth
    const { host: hostHidden, pane: paneHidden } = createScrollablePane({
      width: 300,
      height: 200,
      scrollWidth: 900,
      scrollHeight: 600,
      overflowX: "hidden",
      overflowY: "auto",
    });
    paneHidden.scrollTop = 50;
    paneHidden.dispatchEvent(new Event("scroll", { bubbles: false }));
    flushRaf();
    const hiddenThumbs = activeThumbs(hostHidden);
    expect(hiddenThumbs).toHaveLength(1);
    expect(hiddenThumbs[0]!.dataset.axis).toBe("y");
  });

  it("skips elements opted out via data-no-floating-scrollbar, inline scrollbar-width: none, or --h-floating-scrollbar: none", () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();

    const { host: h1, pane: p1, child: c1 } = createScrollablePane({ overflowX: "auto", scrollWidth: 800 });
    p1.setAttribute("data-no-floating-scrollbar", "");
    p1.dispatchEvent(new Event("scroll", { bubbles: false }));
    c1.dispatchEvent(makePointerEvent("pointerover", { clientX: 396, clientY: 150 }));
    flushRaf();
    vi.runOnlyPendingTimers();
    flushRaf();
    expect(activeThumbs(h1)).toHaveLength(0);

    const { host: h2, pane: p2 } = createScrollablePane({ overflowX: "auto", scrollWidth: 800 });
    p2.style.scrollbarWidth = "none";
    p2.dispatchEvent(new Event("scroll", { bubbles: false }));
    flushRaf();
    expect(activeThumbs(h2)).toHaveLength(0);

    const { host: h3, pane: p3 } = createScrollablePane({ overflowX: "auto", scrollWidth: 800 });
    p3.style.setProperty("--h-floating-scrollbar", "none");
    p3.dispatchEvent(new Event("scroll", { bubbles: false }));
    flushRaf();
    expect(activeThumbs(h3)).toHaveLength(0);
  });

  it("cleanup removes dataset attribute, thumbs, and event listeners", () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const { host, pane } = createScrollablePane();

    pane.scrollTop = 100;
    pane.dispatchEvent(new Event("scroll", { bubbles: false }));
    flushRaf();
    expect(allThumbs(host).length).toBeGreaterThan(0);

    cleanup();
    cleanup = null;

    expect("floatingScrollbars" in document.documentElement.dataset).toBe(false);
    expect(allThumbs()).toHaveLength(0);

    // Subsequent scrolls after cleanup must not recreate thumbs
    pane.scrollTop = 200;
    pane.dispatchEvent(new Event("scroll", { bubbles: false }));
    flushRaf();
    expect(allThumbs()).toHaveLength(0);
  });
});
