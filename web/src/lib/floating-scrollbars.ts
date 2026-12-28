import { observeScrollFrames, type WheelMove } from "./scroll-frame";
import "./floating-scrollbars.css";

// Scrollbars that float over what scrolls and take no room from it. With a fine
// pointer (mouse/trackpad) the system's bars are hidden (styles/global.css) and
// one thin 3px thumb per axis, drawn here, shows on any pane while it scrolls
// and while the pointer is where the pane's bar runs (along its right edge, or
// its foot), and can be dragged. Touch screens keep the system's own, which
// already float.
//
// Both thumbs share a fixed origin beside their pane (in the pane's parent).
// This keeps them out of flex/grid flow and in the same stacking context
// with the pane: a menu, popover, or dialog after the pane paints over its bar.
// A pane with something floating over its foot or top says so with
// `scroll-padding-bottom` / `scroll-padding-top`, and its bar stays clear of
// it; a rounded pane's bar stays clear of its corners.

type Axis = "y" | "x";

export const FLOATING_SCROLLBAR_THUMB_CLASS = "hermes-floating-scrollbar-thumb";
export const FLOATING_SCROLLBAR_HIDE_AFTER_MS = 900;
export const FLOATING_SCROLLBAR_MIN_THUMB_PX = 28;
export const FLOATING_SCROLLBAR_INSET_PX = 2;
export const FLOATING_SCROLLBAR_SIZE_PX = 3;
/** How far in from the pane's edge the pointer brings out its bar. */
export const FLOATING_SCROLLBAR_NEAR_PX = 12;

const HIDE_AFTER = FLOATING_SCROLLBAR_HIDE_AFTER_MS;
const MIN_THUMB = FLOATING_SCROLLBAR_MIN_THUMB_PX;
const INSET = FLOATING_SCROLLBAR_INSET_PX;
const SIZE = FLOATING_SCROLLBAR_SIZE_PX;
const NEAR = FLOATING_SCROLLBAR_NEAR_PX;

const SCROLLABLE_OVERFLOW_RE = /auto|scroll/;

/** A corner's radius in px (one given in % is left as none). */
function radius(value: string): number {
  return value.includes("%") ? 0 : parseFloat(value) || 0;
}

interface Track {
  enabled: boolean;
  size: number;
  start: number;
  span: number;
}

interface Pane {
  left: number;
  top: number;
  right: number;
  bottom: number;
  y: Track;
  x: Track;
}

function track(enabled: boolean, size: number, start: number, end: number): Track {
  // In a pane too short for both insets, use the whole track.
  const span = size - start - end;
  return span < MIN_THUMB * 2
    ? { enabled, size, start: 0, span: size }
    : { enabled, size, start, span };
}

function thumbLength(t: Track, content: number) {
  return Math.max(0, Math.min(t.span, Math.max(MIN_THUMB, (t.span * t.size) / content)) - INSET * 2);
}

function optedOut(el: Element) {
  // Computed scrollbar-width is "none" for every pane while this overlay is active.
  return el.hasAttribute("data-no-floating-scrollbar") ||
    (el instanceof HTMLElement && el.style.scrollbarWidth === "none");
}

/** Snapshot static pane inputs together. Content extents can change independently
 * (e.g. streaming) and are sampled in the frame's read phase. */
function measurePane(el: Element): Pane | null {
  if (optedOut(el)) return null;
  const style = getComputedStyle(el);
  if (style.getPropertyValue("--h-floating-scrollbar").trim() === "none") return null;
  const width = el.clientWidth;
  const height = el.clientHeight;
  if (el === document.scrollingElement) {
    return {
      left: 0, top: 0, right: width, bottom: height,
      y: track(true, height, 0, 0),
      x: track(true, width, 0, 0),
    };
  }
  const box = el.getBoundingClientRect();
  const left = box.left + el.clientLeft;
  const top = box.top + el.clientTop;
  const corner = radius(style.borderBottomRightRadius);
  return {
    left, top,
    right: left + width - (parseFloat(style.scrollPaddingRight) || 0),
    bottom: top + height,
    y: track(
      SCROLLABLE_OVERFLOW_RE.test(style.overflowY),
      height,
      Math.max(parseFloat(style.scrollPaddingTop) || 0, radius(style.borderTopRightRadius)),
      Math.max(parseFloat(style.scrollPaddingBottom) || 0, corner),
    ),
    x: track(SCROLLABLE_OVERFLOW_RE.test(style.overflowX), width, radius(style.borderBottomLeftRadius), corner),
  };
}

interface Thumb extends Position {
  node: HTMLDivElement;
  visible: boolean;
}

interface Position {
  x: number;
  y: number;
  length: number;
}

function position(
  pane: Pane,
  axis: Axis,
  origin: DOMRect,
  content: number,
  scrolled: number,
): Position | null {
  const t = pane[axis];
  if (!t.enabled || content <= t.size + 1 || t.size <= 0) return null;
  const length = thumbLength(t, content);
  // Stop at the track ends during elastic overscroll.
  const fraction = Math.min(1, Math.max(0, scrolled / (content - t.size)));
  const at = t.start + INSET + fraction * (t.span - INSET * 2 - length);
  return {
    x: (axis === "y" ? pane.right - SIZE - INSET : pane.left + at) - origin.left,
    y: (axis === "y" ? pane.top + at : pane.bottom - SIZE - INSET) - origin.top,
    length,
  };
}

const MIN_CHANGE = 0.25;

function paint(thumb: Thumb, axis: Axis, next: Position | null) {
  const { node } = thumb;
  if (!next) {
    if (thumb.visible) delete node.dataset.on;
    thumb.visible = false;
    return;
  }
  const { x, y, length } = next;
  if (Math.abs(thumb.x - x) >= MIN_CHANGE || Math.abs(thumb.y - y) >= MIN_CHANGE) {
    node.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    thumb.x = x;
    thumb.y = y;
  }
  if (Math.abs(thumb.length - length) >= MIN_CHANGE) {
    node.style[axis === "y" ? "height" : "width"] = `${length}px`;
    thumb.length = length;
  }
  if (!thumb.visible) node.dataset.on = "";
  thumb.visible = true;
}

interface Bar {
  el: Element | null;
  anchor: HTMLDivElement;
  thumbs: Record<Axis, Thumb>;
  pane?: Pane | null;
  origin?: DOMRect;
  resize?: ResizeObserver;
  changes?: MutationObserver;
  timer?: ReturnType<typeof setTimeout>;
}

export function startFloatingScrollbars(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined" ||
      typeof window.matchMedia !== "function" || !window.matchMedia("(pointer: fine)").matches) {
    return () => {};
  }

  document.documentElement.dataset.floatingScrollbars = "";
  let hover: Element | null = null;
  let near = false;
  let pointer: { x: number; y: number } | null = null;
  let dragging: { bar: Bar; cleanup: () => void } | null = null;
  let over: Element | null = null;
  let pointerMoved = false;
  let scrolled: Element | null = null;

  // One pane stays under the pointer while another can scroll independently.
  let under = bar();
  let moving = bar();

  function invalidate(b: Bar) {
    b.pane = undefined;
    b.origin = undefined;
    requestBarFrame();
  }

  function bar(): Bar {
    const anchor = document.createElement("div");
    anchor.className = "hermes-floating-scrollbar-origin";
    anchor.setAttribute("aria-hidden", "true");
    const b: Bar = {
      el: null,
      anchor,
      thumbs: { y: make(() => b, "y"), x: make(() => b, "x") },
    };
    anchor.append(b.thumbs.y.node, b.thumbs.x.node);
    if (typeof ResizeObserver === "function") b.resize = new ResizeObserver(() => invalidate(b));
    if (typeof MutationObserver === "function") b.changes = new MutationObserver(() => invalidate(b));
    return b;
  }

  function make(of: () => Bar, axis: Axis): Thumb {
    const node = document.createElement("div");
    node.className = FLOATING_SCROLLBAR_THUMB_CLASS;
    node.dataset.axis = axis;
    node.style.width = node.style.height = `${SIZE}px`;
    node.addEventListener("pointerdown", (e) => drag(of(), axis, e));
    return { node, x: Infinity, y: Infinity, length: Infinity, visible: false };
  }

  function bind(b: Bar, el: Element | null) {
    if (el === b.el) return;
    clearTimeout(b.timer);
    b.resize?.disconnect();
    b.changes?.disconnect();
    b.el = el;
    b.pane = undefined;
    b.origin = undefined;
    if (!el) return;
    b.resize?.observe(el);
    // The floating composer sets its inset on an ancestor without necessarily
    // resizing the pane. Watch only this chain, never the scrolling subtree.
    for (let node: Element | null = el; node; node = node.parentElement) {
      b.changes?.observe(node, {
        attributes: true, attributeFilter: ["class", "style", "data-no-floating-scrollbar"],
      });
    }
  }

  function paneOf(el: Element) {
    const b = el === under.el ? under : el === moving.el ? moving : null;
    if (!b) return measurePane(el);
    if (b.pane === undefined) b.pane = measurePane(el);
    return b.pane;
  }

  function linger(b: Bar) {
    clearTimeout(b.timer);
    b.timer = setTimeout(() => {
      if (dragging?.bar === b || (b === under && near)) return;
      bind(b, null);
      requestBarFrame();
    }, HIDE_AFTER);
  }

  function scrollerOf(from: Element | null): Element | null {
    for (let el = from; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (optedOut(el)) continue;
      const y = el.scrollHeight > el.clientHeight + 1;
      const x = el.scrollWidth > el.clientWidth + 1;
      if (!y && !x) continue;
      const pane = paneOf(el);
      if (pane && ((y && pane.y.enabled) || (x && pane.x.enabled))) return el;
    }
    const page = document.scrollingElement;
    return page && (page.scrollHeight > page.clientHeight + 1 || page.scrollWidth > page.clientWidth + 1)
      && paneOf(page) ? page : null;
  }

  function nearBar(el: Element) {
    if (!pointer) return false;
    const pane = paneOf(el);
    if (!pane) return false;
    const { x, y } = pointer;
    if (x < pane.left || x > pane.left + pane.x.size || y < pane.top || y > pane.bottom) return false;
    return (
      (pane.y.enabled && x >= pane.right - NEAR && el.scrollHeight > pane.y.size + 1) ||
      (pane.x.enabled && y >= pane.bottom - NEAR && el.scrollWidth > pane.x.size + 1)
    );
  }

  function follow() {
    const was = near;
    near = !!hover && nearBar(hover);
    if (near) {
      // Keep the already mounted pair and its measurements when the
      // pointer moves to a bar during a scroll.
      if (moving.el === hover) {
        [under, moving] = [moving, under];
        bind(moving, null);
      }
      bind(under, hover);
      clearTimeout(under.timer);
    } else if (was) {
      linger(under);
    }
  }

  function hide(b: Bar) {
    paint(b.thumbs.y, "y", null);
    paint(b.thumbs.x, "x", null);
  }

  function measureBar(b: Bar, move?: WheelMove): () => void {
    const el = b.el;
    if (!el || !el.isConnected) {
      bind(b, null);
      return () => hide(b);
    }
    const pane = paneOf(el);
    if (!pane) return () => hide(b);
    const host = el !== document.scrollingElement && el.parentElement instanceof HTMLElement
      ? el.parentElement : document.body;
    if (b.anchor.parentElement !== host) {
      // A transformed ancestor can be the fixed containing block. Mount hidden
      // and measure the untransformed origin on the next frame, never on append.
      return () => {
        hide(b);
        host.append(b.anchor);
        b.origin = undefined;
        requestBarFrame();
      };
    }
    const origin = b.origin ??= b.anchor.getBoundingClientRect();
    const top = move?.el === el ? move.top : el.scrollTop;
    const y = position(pane, "y", origin, el.scrollHeight, top);
    const x = position(pane, "x", origin, el.scrollWidth, Math.abs(el.scrollLeft));
    return () => {
      paint(b.thumbs.y, "y", y);
      paint(b.thumbs.x, "x", x);
    };
  }

  const { request: requestBarFrame, disconnect } = observeScrollFrames((move) => {
    const el = move?.el ?? scrolled;
    scrolled = null;
    if (hover && !hover.isConnected) {
      hover = null;
      near = false;
      if (pointer) over = document.elementFromPoint?.(pointer.x, pointer.y) ?? null;
    }
    if (!dragging && (over || pointerMoved)) {
      if (over) hover = scrollerOf(over);
      follow();
    }
    over = null;
    pointerMoved = false;
    if (!dragging && el && !optedOut(el)) {
      if (el === under.el) {
        if (!near || hover !== el) linger(under);
      } else {
        if (under.el && el.contains(under.el)) {
          // A nested pane just moved away from its cached viewport position.
          // Resolve it again on pointer entry instead of pinning a stale thumb.
          bind(under, null);
          hover = null;
          near = false;
        }
        bind(moving, el);
        linger(moving);
      }
    }
    const paintUnder = measureBar(under, move);
    const paintMoving = measureBar(moving, move);
    return () => {
      paintUnder();
      paintMoving();
    };
  });

  function drag(b: Bar, axis: Axis, e: PointerEvent) {
    const el = b.el;
    if (!el || e.button !== 0 || dragging) return;
    const t = paneOf(el)?.[axis];
    if (!t) return;
    const thumb = b.thumbs[axis].node;
    const from = axis === "y" ? e.clientY : e.clientX;
    const start = axis === "y" ? el.scrollTop : el.scrollLeft;
    const content = axis === "y" ? el.scrollHeight : el.scrollWidth;
    const ratio = (content - t.size) / Math.max(1, t.span - INSET * 2 - thumbLength(t, content));
    e.preventDefault();
    thumb.setPointerCapture?.(e.pointerId);
    thumb.dataset.drag = "";
    const move = (m: PointerEvent) => {
      const to = start + ((axis === "y" ? m.clientY : m.clientX) - from) * ratio;
      if (axis === "y") el.scrollTop = to;
      else el.scrollLeft = to;
    };
    const cleanupDrag = () => {
      dragging = null;
      delete thumb.dataset.drag;
      thumb.removeEventListener("pointermove", move);
      thumb.removeEventListener("pointerup", end);
      thumb.removeEventListener("pointercancel", end);
      if (thumb.hasPointerCapture?.(e.pointerId)) thumb.releasePointerCapture?.(e.pointerId);
    };
    const end = () => {
      cleanupDrag();
      linger(b);
    };
    dragging = { bar: b, cleanup: cleanupDrag };
    thumb.addEventListener("pointermove", move);
    thumb.addEventListener("pointerup", end);
    thumb.addEventListener("pointercancel", end);
  }

  const onPointerOver = (e: PointerEvent) => {
    if (dragging || e.pointerType !== "mouse" || !(e.target instanceof Element)) return;
    if (e.target.classList.contains(FLOATING_SCROLLBAR_THUMB_CLASS)) return;
    pointer = { x: e.clientX, y: e.clientY };
    over = e.target;
    requestBarFrame();
  };

  const onPointerMove = (e: PointerEvent) => {
    if (dragging || e.pointerType !== "mouse") return;
    pointer = { x: e.clientX, y: e.clientY };
    if (!hover) return;
    pointerMoved = true;
    requestBarFrame();
  };

  const onPointerLeave = () => {
    hover = over = null;
    pointer = null;
    near = false;
    linger(under);
  };

  const onScroll = (e: Event) => {
    scrolled = e.target === document ? document.scrollingElement : e.target instanceof Element ? e.target : null;
    requestBarFrame();
  };

  const onResize = () => {
    invalidate(under);
    invalidate(moving);
  };

  document.addEventListener("pointerover", onPointerOver, { passive: true });
  document.addEventListener("pointermove", onPointerMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onPointerLeave);
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  window.addEventListener("resize", onResize);

  return () => {
    disconnect();
    dragging?.cleanup();
    for (const b of [under, moving]) {
      clearTimeout(b.timer);
      b.resize?.disconnect();
      b.changes?.disconnect();
      b.anchor.remove();
    }
    document.removeEventListener("pointerover", onPointerOver);
    document.removeEventListener("pointermove", onPointerMove);
    document.documentElement.removeEventListener("pointerleave", onPointerLeave);
    document.removeEventListener("scroll", onScroll, { capture: true });
    window.removeEventListener("resize", onResize);
    delete document.documentElement.dataset.floatingScrollbars;
  };
}
