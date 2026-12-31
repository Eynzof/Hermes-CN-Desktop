// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestWheelFrame } from "./scroll-frame";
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

function mockResizeObservers() {
  const observed = new Map<Element, () => void>();
  vi.stubGlobal("ResizeObserver", class {
    constructor(private notify: () => void) {}
    observe(node: Element) { observed.set(node, this.notify); }
    disconnect() {
      for (const [node, notify] of observed) {
        if (notify === this.notify) observed.delete(node);
      }
    }
  });
  return observed;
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
    vi.restoreAllMocks();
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
    expect(yThumb.style.transform).toContain(`translate3d(${100 + 300 - FLOATING_SCROLLBAR_SIZE_PX - FLOATING_SCROLLBAR_INSET_PX}px,`);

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

  it("keeps both axes transform-only and finishes all pane reads before any write for 60 frames", () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const { pane, host, child } = createScrollablePane({ overflowX: "auto", scrollWidth: 900 });
    const other = createScrollablePane({ left: 450 });
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    const [y, x] = activeThumbs(host);
    expect(y.dataset.axis).toBe("y");
    expect(x.dataset.axis).toBe("x");

    // Pointer takeover reuses the mounted pair. A second pane can scroll
    // independently without losing or remounting the first pane's bar.
    child.dispatchEvent(makePointerEvent("pointerover", { clientX: 395, clientY: 100 }));
    other.pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(activeThumbs(host)[0]).toBe(y);
    const [otherY] = activeThumbs(other.host);
    const styles = vi.spyOn(window, "getComputedStyle");
    const rects = [pane, other.pane, y, x, otherY, y.parentElement!, otherY.parentElement!]
      .map((node) => vi.spyOn(node, "getBoundingClientRect"));
    const append = vi.spyOn(Element.prototype, "append");
    const height = vi.spyOn(y.style, "height", "set");
    const width = vi.spyOn(x.style, "width", "set");
    const writes = [y, x, otherY].map((thumb) => vi.spyOn(thumb.style, "transform", "set"));
    const reads = [
      vi.spyOn(pane, "scrollLeft", "get"),
      vi.spyOn(pane, "scrollTop", "get"),
      vi.spyOn(other.pane, "scrollTop", "get"),
    ];
    for (let i = 1; i <= 60; i++) {
      pane.scrollTop = other.pane.scrollTop = i * 8;
      pane.scrollLeft = i * 4;
      pane.dispatchEvent(new Event("scroll"));
      other.pane.dispatchEvent(new Event("scroll"));
      expect(rafQueue).toHaveLength(1);
      flushRaf();
      const lastRead = Math.max(...reads.map((spy) => spy.mock.invocationCallOrder.at(-1)!));
      const firstWrite = Math.min(...writes.map((spy) => spy.mock.invocationCallOrder.at(-1)!));
      expect(lastRead).toBeLessThan(firstWrite);
    }
    for (const spy of [styles, append, ...rects, height, width]) expect(spy).not.toHaveBeenCalled();
    for (const spy of writes) expect(spy).toHaveBeenCalledTimes(60);
  });

  it("ignores unrelated ancestor attributes without invalidating pane or origin", async () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const { host, pane } = createScrollablePane();
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    const [thumb] = activeThumbs(host);
    const styles = vi.spyOn(window, "getComputedStyle");
    const rect = vi.spyOn(pane, "getBoundingClientRect");
    const origin = vi.spyOn(thumb.parentElement!, "getBoundingClientRect");
    host.dataset.orderFrozen = "true";
    document.body.dataset.disclosureAnimating = "true";
    await Promise.resolve();
    expect(rafQueue).toHaveLength(0);
    pane.scrollTop = 120;
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(thumb.style.transform).toBe("translate3d(395px, 92px, 0)");
    for (const spy of [styles, rect, origin]) expect(spy).not.toHaveBeenCalled();
    delete document.body.dataset.disclosureAnimating;
    host.dataset.sidebarVisible = "true";
    await Promise.resolve();
    flushRaf();
    for (const spy of [styles, rect, origin]) expect(spy).toHaveBeenCalledTimes(1);
  });

  it.each(["native", "wheel"])("defers pointer walks until 120ms after the last %s scroll", (source) => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const { pane } = createScrollablePane();
    const other = createScrollablePane({ left: 500 });
    const reads = vi.spyOn(other.child, "scrollHeight", "get");
    const rect = vi.spyOn(other.pane, "getBoundingClientRect");
    const scroll = () => {
      if (source === "native") pane.dispatchEvent(new Event("scroll"));
      else requestWheelFrame(() => ({ el: pane, top: 20, apply: () => { pane.scrollTop = 20; } }));
    };
    const point = (type: string) => other.child.dispatchEvent(
      makePointerEvent(type, { clientX: 798, clientY: 150 }),
    );
    point("pointerover"); // queued before the scroll is committed
    scroll();
    flushRaf();
    vi.advanceTimersByTime(80);
    scroll();
    flushRaf();
    for (let i = 0; i < 10; i++) {
      point("pointerover");
      point("pointermove");
      flushRaf();
    }
    vi.advanceTimersByTime(119);
    flushRaf();
    expect(reads).not.toHaveBeenCalled();
    expect(rect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    flushRaf();
    expect(reads).toHaveBeenCalledTimes(1);
    expect(activeThumbs(other.host)).toHaveLength(1);
  });

  it("tracks streaming content height even without a scroll or pane resize", () => {
    mockMatchMedia(true);
    const observed = mockResizeObservers();
    cleanup = startFloatingScrollbars();
    const { host, pane, child } = createScrollablePane();
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    const [thumb] = activeThumbs(host);
    const height = parseFloat(thumb.style.height);
    Object.defineProperty(pane, "scrollHeight", { value: 2400 });
    observed.get(child)!();
    flushRaf();
    expect(parseFloat(thumb.style.height)).toBeLessThan(height);
  });

  it("mounts before measuring a transformed origin and refreshes geometry only on invalidation", async () => {
    mockMatchMedia(true);
    const observed = mockResizeObservers();
    cleanup = startFloatingScrollbars();
    const { host, pane } = createScrollablePane({ scrollPaddingRight: "10px" });
    pane.dispatchEvent(new Event("scroll"));
    rafQueue.shift()!.cb(0);
    expect(activeThumbs(host)).toHaveLength(0);
    const origin = allThumbs(host)[0].parentElement!;
    const rect = vi.spyOn(origin, "getBoundingClientRect").mockReturnValue(new DOMRect(25, 15));
    flushRaf();
    const [y] = activeThumbs(host);
    expect(y.style.transform).toBe("translate3d(360px, 37px, 0)");
    const transform = vi.spyOn(y.style, "transform", "set");
    const height = vi.spyOn(y.style, "height", "set");
    const styles = vi.spyOn(window, "getComputedStyle");
    pane.scrollTop = 0.1;
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(transform).not.toHaveBeenCalled();
    Object.defineProperty(pane, "scrollHeight", { value: 2400 });
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(height).toHaveBeenCalledTimes(1);
    expect(styles).not.toHaveBeenCalled();
    expect(rect).toHaveBeenCalledTimes(1);

    Object.defineProperty(pane, "clientWidth", { value: 320 });
    observed.get(pane)!();
    window.dispatchEvent(new Event("resize"));
    flushRaf();
    expect(y.style.transform).toContain("translate3d(380px,");
    expect(styles).toHaveBeenCalledTimes(1);
    expect(rect).toHaveBeenCalledTimes(2);

    // A dock can change inherited scroll padding without resizing the pane.
    host.style.setProperty("--h-timeline-bottom-inset", "100px");
    await Promise.resolve();
    flushRaf();
    expect(styles).toHaveBeenCalledTimes(2);
    pane.style.scrollPaddingBottom = "100px";
    await Promise.resolve();
    flushRaf();
    expect(parseFloat(y.style.height)).toBe(46);
    pane.setAttribute("data-no-floating-scrollbar", "");
    await Promise.resolve();
    flushRaf();
    expect(activeThumbs(host)).toHaveLength(0);
  });

  it("drags the horizontal thumb with rounded corners and cleans up a pending mount", () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const { host, pane } = createScrollablePane({ overflowX: "auto", scrollWidth: 900 });
    pane.style.borderBottomLeftRadius = "12px";
    pane.style.borderBottomRightRadius = "18px";
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    const x = activeThumbs(host).find((t) => t.dataset.axis === "x")!;
    expect(x.style.width).toBe("86px");
    expect(x.style.transform).toBe("translate3d(114px, 445px, 0)");
    x.dispatchEvent(makePointerEvent("pointerdown", { clientX: 120 }));
    x.dispatchEvent(makePointerEvent("pointermove", { clientX: 210 }));
    expect(pane.scrollLeft).toBe(300);
    x.dispatchEvent(makePointerEvent("pointercancel"));
    const next = createScrollablePane();
    next.pane.dispatchEvent(new Event("scroll"));
    rafQueue.shift()!.cb(0);
    cleanup();
    cleanup = null;
    expect(rafQueue).toHaveLength(0);
    expect(allThumbs()).toHaveLength(0);
  });

  it("ignores TurnNavigator and inline opt-outs before requesting a frame or replacing the timeline", () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const timeline = createScrollablePane();
    const nav = createScrollablePane();
    nav.pane.setAttribute("data-no-floating-scrollbar", "");
    const strip = createScrollablePane();
    strip.pane.style.scrollbarWidth = "none";
    const styles = vi.spyOn(window, "getComputedStyle");
    nav.pane.dispatchEvent(new Event("scroll"));
    strip.pane.dispatchEvent(new Event("scroll"));
    expect(rafQueue).toHaveLength(0);
    expect(styles).not.toHaveBeenCalled();

    timeline.pane.dispatchEvent(new Event("scroll"));
    nav.pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(activeThumbs(timeline.host)).toHaveLength(1);
    expect(allThumbs(nav.host)).toHaveLength(0);
  });

  it("caches a CSS-only opt-out without displacing a scrolling pane and rechecks on changes", async () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const timeline = createScrollablePane();
    const strip = createScrollablePane();
    strip.pane.style.setProperty("--h-floating-scrollbar", "none");
    timeline.pane.dispatchEvent(new Event("scroll"));
    strip.pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    const [thumb] = activeThumbs(timeline.host);
    expect(thumb).toBeDefined();
    const styles = vi.spyOn(window, "getComputedStyle");
    for (let i = 0; i < 60; i++) {
      strip.pane.dispatchEvent(new Event("scroll"));
      flushRaf();
    }
    expect(styles).not.toHaveBeenCalled();
    expect(activeThumbs(timeline.host)[0]).toBe(thumb);
    expect(allThumbs(strip.host)).toHaveLength(0);
    strip.pane.style.removeProperty("--h-floating-scrollbar");
    await Promise.resolve();
    strip.pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(activeThumbs(strip.host)).toHaveLength(1);
  });

  it("tracks simultaneous native and wheel panes even without a pointerover", () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const wheel = createScrollablePane();
    const native = createScrollablePane({ left: 500 });
    const scrollBoth = (top: number) => {
      requestWheelFrame(() => ({ el: wheel.pane, top, apply: () => { wheel.pane.scrollTop = top; } }));
      native.pane.scrollTop = top * 2;
      native.pane.dispatchEvent(new Event("scroll"));
      native.pane.dispatchEvent(new Event("scroll"));
      expect(rafQueue).toHaveLength(1);
      flushRaf();
    };
    scrollBoth(30);
    const [a] = activeThumbs(wheel.host);
    const [b] = activeThumbs(native.host);
    expect(a?.style.transform).toBe("translate3d(395px, 62px, 0)");
    expect(b?.style.transform).toBe("translate3d(795px, 72px, 0)");
    const styles = vi.spyOn(window, "getComputedStyle");
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect");
    const append = vi.spyOn(Element.prototype, "append");
    for (let i = 1; i <= 60; i++) {
      // Last frame's native acknowledgement can arrive in either order.
      if (i % 2) wheel.pane.dispatchEvent(new Event("scroll"));
      scrollBoth(30 + 3 * i);
    }
    expect(a.style.transform).toBe("translate3d(395px, 122px, 0)");
    expect(b.style.transform).toBe("translate3d(795px, 192px, 0)");
    expect(styles).not.toHaveBeenCalled();
    expect(rect).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    vi.advanceTimersByTime(FLOATING_SCROLLBAR_HIDE_AFTER_MS);
    flushRaf();
    expect(activeThumbs()).toHaveLength(0);
  });

  it.each(["outer hover", "inner hover", "drag outer", "drag outer while inner hovered"])(
    "removes stale nested thumbs on ancestor scroll (%s)",
    (mode) => {
      mockMatchMedia(true);
      cleanup = startFloatingScrollbars();
      const outer = createScrollablePane();
      const inner = createScrollablePane({ left: 120, top: 120, width: 180, height: 160 });
      outer.child.append(inner.host);
      const hoverInner = mode.includes("inner");
      const hover = hoverInner ? inner : outer;
      (hoverInner ? outer : inner).pane.dispatchEvent(new Event("scroll"));
      flushRaf();
      hover.child.dispatchEvent(makePointerEvent("pointerover", { clientX: hoverInner ? 295 : 395, clientY: 150 }));
      vi.advanceTimersByTime(120); // establish both thumbs after the scroll cooldown
      flushRaf();
      const outerThumb = activeThumbs(outer.host).find((node) => !inner.host.contains(node))!;
      expect(activeThumbs(inner.host)).toHaveLength(1);
      expect(outerThumb).toBeDefined();
      if (mode.startsWith("drag")) {
        outerThumb.dispatchEvent(makePointerEvent("pointerdown", { clientY: 70 }));
        outerThumb.dispatchEvent(makePointerEvent("pointermove", { clientY: 120 }));
      }
      outer.pane.dispatchEvent(new Event("scroll"));
      flushRaf();
      expect(activeThumbs(inner.host)).toHaveLength(0);
      expect(activeThumbs(outer.host)).toEqual([outerThumb]);
      if (mode.startsWith("drag")) {
        expect(outerThumb.dataset.drag).toBe("");
        outerThumb.dispatchEvent(makePointerEvent("pointerup"));
      }
      inner.child.dispatchEvent(makePointerEvent("pointermove", { clientX: 295, clientY: 150 }));
      flushRaf();
      expect(activeThumbs(inner.host)).toHaveLength(0);
    },
  );

  it.each([true, false])("gives a scrolling ancestor precedence regardless of event order (outer first: %s)", (outerFirst) => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const outer = createScrollablePane();
    const inner = createScrollablePane();
    outer.child.append(inner.host);
    const order = outerFirst ? [outer, inner] : [inner, outer];
    for (const { pane } of order) pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(activeThumbs(outer.host)).toHaveLength(1);
    expect(activeThumbs(inner.host)).toHaveLength(0);
  });

  it("follows a resizing rail shell when the pane and its immediate parent stay fixed", () => {
    mockMatchMedia(true);
    const observed = mockResizeObservers();
    cleanup = startFloatingScrollbars();
    const { pane, host } = createScrollablePane();
    const shell = document.body.appendChild(document.createElement("div"));
    shell.append(host);
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    const [thumb] = activeThumbs(host);
    const rect = vi.spyOn(pane, "getBoundingClientRect");
    for (const left of [450, 330, 150]) {
      rect.mockReturnValue(new DOMRect(left, 50, 300, 400));
      observed.get(shell)!();
      flushRaf();
      expect(thumb.style.transform).toBe(`translate3d(${left + 295}px, 52px, 0)`);
    }
  });

  it("refreshes fixed pane coordinates after rail transitions but ignores thumb and color transitions", () => {
    mockMatchMedia(true);
    cleanup = startFloatingScrollbars();
    const { pane, host } = createScrollablePane();
    const transition = (target: Element, propertyName: string) => {
      const event = new Event("transitionend", { bubbles: true });
      Object.defineProperty(event, "propertyName", { value: propertyName });
      target.dispatchEvent(event);
    };
    transition(host, "width");
    expect(rafQueue).toHaveLength(0);
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    const [y] = activeThumbs(host);
    const rect = vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(new DOMRect(580, 50, 300, 400));
    transition(y, "transform");
    transition(host, "opacity");
    transition(host, "background-color");
    // Unrelated sibling overlay transitions (e.g. TurnNavigator ticks) & inner descendants must not trigger reflows.
    const navOverlay = document.createElement("div");
    navOverlay.setAttribute("data-no-floating-scrollbar", "");
    const tick = document.createElement("span");
    navOverlay.append(tick);
    host.append(navOverlay);
    transition(tick, "width");
    transition(tick, "transform");
    const innerBtn = document.createElement("button");
    pane.firstElementChild?.append(innerBtn);
    transition(innerBtn, "width");
    transition(innerBtn, "transform");
    expect(rafQueue).toHaveLength(0);
    transition(host, "width");
    transition(host, "flex-basis");
    expect(rafQueue).toHaveLength(1);
    flushRaf();
    expect(rect).toHaveBeenCalledTimes(1);
    expect(y.style.transform).toBe("translate3d(875px, 52px, 0)");
    cleanup();
    cleanup = null;
    transition(host, "width");
    expect(rafQueue).toHaveLength(0);
  });

  it("remeasures on reparent and switches both resize and attribute observers to the new host", async () => {
    mockMatchMedia(true);
    const observed = mockResizeObservers();
    cleanup = startFloatingScrollbars();
    const { pane, host } = createScrollablePane();
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    const nextHost = document.body.appendChild(document.createElement("div"));
    const rect = vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(new DOMRect(400, 30, 300, 400));
    nextHost.append(pane);
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    expect(activeThumbs(host)).toHaveLength(0);
    const [y] = activeThumbs(nextHost);
    expect(y.style.transform).toBe("translate3d(695px, 32px, 0)");
    expect(observed.has(host)).toBe(false);
    expect(observed.has(nextHost)).toBe(true);
    host.dataset.state = "closed";
    await Promise.resolve();
    expect(rafQueue).toHaveLength(0);
    rect.mockReturnValue(new DOMRect(500, 30, 300, 400));
    nextHost.dataset.state = "open";
    await Promise.resolve();
    flushRaf();
    expect(y.style.transform).toBe("translate3d(795px, 32px, 0)");
  });

  it("tracks shifts from a parent resize or root data attributes without a pane resize", async () => {
    mockMatchMedia(true);
    const observed = mockResizeObservers();
    cleanup = startFloatingScrollbars();
    const { pane, host } = createScrollablePane();
    pane.dispatchEvent(new Event("scroll"));
    flushRaf();
    const [y] = activeThumbs(host);
    const rect = vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 90, 300, 400));
    expect(observed.has(document.body)).toBe(false);
    expect(observed.has(document.documentElement)).toBe(false);
    expect(observed.has(host)).toBe(true);
    observed.get(host)!();
    flushRaf();
    expect(y.style.transform).toBe("translate3d(395px, 92px, 0)");
    try {
      rect.mockReturnValue(new DOMRect(100, 130, 300, 400));
      document.documentElement.dataset.density = "compact";
      document.documentElement.dataset.scale = "small";
      await Promise.resolve();
      flushRaf();
      expect(y.style.transform).toBe("translate3d(395px, 132px, 0)");
      expect(rect).toHaveBeenCalledTimes(2);
    } finally {
      delete document.documentElement.dataset.density;
      delete document.documentElement.dataset.scale;
    }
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
