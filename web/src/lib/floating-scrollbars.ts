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

const HOVER_COOLDOWN_MS = 120;
const LAYOUT_ATTRIBUTES = [
  "style", "class", "data-no-floating-scrollbar", "data-state", "data-overlay",
  "data-sidebar-visible", "data-sidebar-collapsed", "data-preview-open",
  "data-right-pane-open", "data-wide",
];
// Root density and scale can move a fixed pane without changing its size.
const ROOT_LAYOUT_ATTRIBUTES = [...LAYOUT_ATTRIBUTES, "data-density", "data-scale"];

function layoutAttributes(node: Element) {
  return node === document.documentElement ? ROOT_LAYOUT_ATTRIBUTES : LAYOUT_ATTRIBUTES;
}

const SCROLLABLE_OVERFLOW_RE = /auto|scroll/;
const GEOMETRY_TRANSITION_RE =
  /^(?:width|height|flex-basis|transform|left|right|top|bottom|(?:margin|padding|inset|grid-template)(?:-[a-z-]+)?)$/;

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

interface Overlay {
  anchor: HTMLDivElement;
  thumbs: Record<Axis, Thumb>;
}

interface Bar {
  el: Element | null;
  overlay?: Overlay;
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
  let under: Bar | null = null;
  let pointer: { x: number; y: number } | null = null;
  let dragging: { bar: Bar; cleanup: () => void } | null = null;
  let over: Element | null = null;
  let pointerMoved = false;
  let scrollingUntil = 0;
  let hoverTimer: number | undefined;
  // Swap the two sets at frame start so events during a read go to the next frame.
  let queued = new Set<Element>();
  let scrolled = new Set<Element>();
  // Keep one pair for pointer entry and one for independent scrolling.
  const bars: Bar[] = [{ el: null }, { el: null }];
  for (const b of bars) b.overlay = makeOverlay(b);

  function invalidate(b: Bar) {
    if (!b.el) return;
    b.pane = undefined;
    b.origin = undefined;
    requestBarFrame();
  }

  function makeOverlay(b: Bar): Overlay {
    const anchor = document.createElement("div");
    anchor.className = "hermes-floating-scrollbar-origin";
    anchor.setAttribute("aria-hidden", "true");
    const make = (axis: Axis): Thumb => {
      const node = document.createElement("div");
      node.className = FLOATING_SCROLLBAR_THUMB_CLASS;
      node.dataset.axis = axis;
      node.style.width = node.style.height = `${SIZE}px`;
      node.addEventListener("pointerdown", (e) => drag(b, axis, e));
      return { node, x: Infinity, y: Infinity, length: Infinity, visible: false };
    };
    const thumbs = { y: make("y"), x: make("x") };
    anchor.append(thumbs.y.node, thumbs.x.node);
    return { anchor, thumbs };
  }

  function watch(b: Bar) {
    b.resize?.disconnect();
    b.changes?.disconnect();
    const el = b.el;
    if (!el) return;
    const parent = el.parentElement;
    if (typeof ResizeObserver === "function") {
      b.resize ??= new ResizeObserver((entries) => {
        // Streaming changes content extents without moving the pane.
        if (entries?.length && entries.every((entry) => entry.target === b.el?.firstElementChild)) {
          requestBarFrame();
        } else {
          invalidate(b);
        }
      });
      if (el !== document.scrollingElement && el.firstElementChild) {
        b.resize.observe(el.firstElementChild);
      }
    }
    if (typeof MutationObserver === "function") {
      b.changes ??= new MutationObserver((records) => {
        // Ignore unrelated sibling changes, including mounting another overlay.
        if (records.some((r) => r.type === "attributes" || r.target !== b.el?.parentElement)) invalidate(b);
      });
    }
    // A fixed-width PreviewRail inner panel can move while only its outer
    // shell resizes. Watch the ancestor chain, never the scrolling subtree.
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (node === el || (node !== document.body && node !== document.documentElement)) {
        b.resize?.observe(node);
      }
      b.changes?.observe(node, {
        attributeFilter: layoutAttributes(node), childList: node === parent,
      });
    }
  }

  function release(b: Bar) {
    if (b === under) under = null;
    clearTimeout(b.timer);
    b.el = null;
    b.pane = undefined;
    b.origin = undefined;
    watch(b);
  }

  function hostOf(el: Element) {
    return el !== document.scrollingElement && el.parentElement instanceof HTMLElement
      ? el.parentElement : document.body;
  }

  function bind(el: Element, pane: Pane): Bar {
    const active = bars.find((b) => b.el === el);
    if (active) return active;
    // Never recycle the hover, drag or another pane that also scrolled this
    // frame. Usually one or two pairs suffice, even across pane switches.
    let b = bars.find((bar) => !bar.el) ?? bars.find(
      (bar) => bar !== under && bar !== dragging?.bar && bar.el && !scrolled.has(bar.el),
    );
    if (!b) {
      b = { el: null };
      bars.push(b);
    }
    clearTimeout(b.timer);
    b.el = el;
    b.pane = pane;
    b.origin = undefined;
    // If the overlay needs to move, watch the new chain after mounting.
    if (b.overlay?.anchor.parentElement === hostOf(el)) watch(b);
    return b;
  }

  // A CSS-only opt-out has no bar of its own to hold its cached result.
  // Keep the exclusion for this burst, including inherited custom properties.
  const excluded = new Set<Element>();
  let excludedChanges: MutationObserver | undefined;
  let excludedTimer: ReturnType<typeof setTimeout> | undefined;

  function clearExcluded() {
    clearTimeout(excludedTimer);
    excludedChanges?.disconnect();
    excluded.clear();
  }

  function paneOf(el: Element) {
    const b = bars.find((bar) => bar.el === el);
    if (b) {
      if (b.pane === undefined) b.pane = measurePane(el);
      return b.pane;
    }
    if (!excluded.has(el)) {
      const pane = measurePane(el);
      if (pane || typeof MutationObserver !== "function") return pane;
      excluded.add(el);
      excludedChanges ??= new MutationObserver(clearExcluded);
      for (let node: Element | null = el; node; node = node.parentElement) {
        excludedChanges.observe(node, {
          attributeFilter: layoutAttributes(node), childList: node === el.parentElement,
        });
      }
    }
    clearTimeout(excludedTimer);
    excludedTimer = setTimeout(clearExcluded, HIDE_AFTER);
    return null;
  }

  function linger(b: Bar) {
    clearTimeout(b.timer);
    b.timer = setTimeout(() => {
      if (dragging?.bar === b || b === under) return;
      release(b);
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

  function nearBar(el: Element): Pane | null {
    if (!pointer) return null;
    const pane = paneOf(el);
    if (!pane) return null;
    const { x, y } = pointer;
    if (x < pane.left || x > pane.left + pane.x.size || y < pane.top || y > pane.bottom) return null;
    const near = (pane.y.enabled && x >= pane.right - NEAR && el.scrollHeight > pane.y.size + 1) ||
      (pane.x.enabled && y >= pane.bottom - NEAR && el.scrollWidth > pane.x.size + 1);
    return near ? pane : null;
  }

  // Pointer events also fire as content moves under a stationary mouse. Keep
  // only the latest hit and recheck once after scrolling stops, even if the
  // pointer never moves again. A new scroll can extend the same timer.
  function deferHover() {
    const delay = scrollingUntil - performance.now();
    if (delay <= 0) return false;
    hoverTimer ??= window.setTimeout(() => {
      hoverTimer = undefined;
      if ((over || pointerMoved) && !deferHover()) requestBarFrame();
    }, Math.ceil(delay));
    return true;
  }

  function follow() {
    const previous = under;
    const pane = hover && nearBar(hover);
    under = hover && pane ? bind(hover, pane) : null;
    if (previous && previous !== under) linger(previous);
    if (under) clearTimeout(under.timer);
  }

  function hide(b: Bar) {
    if (!b.overlay) return;
    paint(b.overlay.thumbs.y, "y", null);
    paint(b.overlay.thumbs.x, "x", null);
  }

  function measureBar(b: Bar, move?: WheelMove): () => void {
    const el = b.el;
    if (!el || !el.isConnected) {
      if (el) release(b);
      return () => hide(b);
    }
    const host = hostOf(el);
    if (b.overlay?.anchor.parentElement !== host) {
      // Reparenting can change both the fixed containing block and inherited
      // styles. Reattach the observers before measuring in the new host.
      return () => {
        hide(b);
        const overlay = b.overlay ??= makeOverlay(b);
        host.append(overlay.anchor);
        watch(b);
        invalidate(b);
      };
    }
    const pane = paneOf(el);
    if (!pane) return () => hide(b);
    const { anchor, thumbs } = b.overlay;
    const origin = b.origin ??= anchor.getBoundingClientRect();
    const top = move?.el === el ? move.top : el.scrollTop;
    const y = position(pane, "y", origin, el.scrollHeight, top);
    const x = position(pane, "x", origin, el.scrollWidth, Math.abs(el.scrollLeft));
    return () => {
      paint(thumbs.y, "y", y);
      paint(thumbs.x, "x", x);
    };
  }

  function trackScroll(el: Element) {
    // Ancestors move every nested pane, including the pane under the pointer.
    // A captured thumb stays attached until the drag ends.
    if (hover && el !== hover && el.contains(hover)) {
      hover = null;
      under = null;
    }
    for (const b of bars) {
      if (b !== dragging?.bar && b.el && el !== b.el && el.contains(b.el)) release(b);
    }
    if (dragging || !el.isConnected || optedOut(el)) return;
    // Do not reattach a nested bar just released by an earlier ancestor event.
    if (scrolled.size > 1) {
      for (const other of scrolled) if (other !== el && other.contains(el)) return;
    }
    const pane = paneOf(el);
    if (!pane) return;
    const b = bind(el, pane);
    if (b !== under) linger(b);
  }

  const { request: requestBarFrame, disconnect } = observeScrollFrames((move) => {
    [scrolled, queued] = [queued, scrolled];
    queued.clear();
    if (move) {
      scrollingUntil = performance.now() + HOVER_COOLDOWN_MS;
      scrolled.add(move.el);
    }
    if (dragging?.bar.el) scrolled.add(dragging.bar.el);
    if (hover && !hover.isConnected) {
      hover = null;
      under = null;
      if (pointer) pointerMoved = true;
    }
    if (!dragging && (over || pointerMoved) && !deferHover()) {
      if (over && !over.isConnected) over = null;
      if (!over && !hover && pointer) over = document.elementFromPoint?.(pointer.x, pointer.y) ?? null;
      if (over) hover = scrollerOf(over);
      follow();
      over = null;
      pointerMoved = false;
    }
    for (const el of scrolled) trackScroll(el);
    scrolled.clear();
    const writes = bars.map((b) => measureBar(b, move));
    return () => {
      for (const write of writes) write();
    };
  });

  function drag(b: Bar, axis: Axis, e: PointerEvent) {
    const el = b.el;
    if (!el || !b.overlay || e.button !== 0 || dragging) return;
    const t = paneOf(el)?.[axis];
    if (!t) return;
    const thumb = b.overlay.thumbs[axis].node;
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
    if (!deferHover()) requestBarFrame();
  };

  const onPointerMove = (e: PointerEvent) => {
    if (dragging || e.pointerType !== "mouse") return;
    pointer = { x: e.clientX, y: e.clientY };
    if (!hover && !over) return;
    pointerMoved = true;
    if (!deferHover()) requestBarFrame();
  };

  const onPointerLeave = () => {
    hover = over = null;
    pointerMoved = false;
    pointer = null;
    if (under) linger(under);
    under = null;
  };

  const onScroll = (e: Event) => {
    scrollingUntil = performance.now() + HOVER_COOLDOWN_MS;
    const el = e.target === document ? document.scrollingElement : e.target instanceof Element ? e.target : null;
    if (!el || optedOut(el)) return;
    queued.add(el);
    requestBarFrame();
  };

  const onResize = () => {
    clearExcluded();
    for (const b of bars) invalidate(b);
  };

  const onTransitionEnd = (e: TransitionEvent) => {
    if (!GEOMETRY_TRANSITION_RE.test(e.propertyName)) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.classList.contains(FLOATING_SCROLLBAR_THUMB_CLASS)) return;
    let anyAffected = false;
    for (const b of bars) {
      if (!b.el) continue;
      if (b.el.contains(target) && target !== b.el) continue;
      if (e.propertyName === "transform" && !target.contains(b.el)) continue;
      if (!target.contains(b.el) && target.closest("[data-no-floating-scrollbar]")) continue;
      anyAffected = true;
      invalidate(b);
    }
    if (anyAffected) clearExcluded();
  };

  document.addEventListener("pointerover", onPointerOver, { passive: true });
  document.addEventListener("pointermove", onPointerMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onPointerLeave);
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  document.addEventListener("transitionend", onTransitionEnd, { capture: true, passive: true });
  window.addEventListener("resize", onResize);

  return () => {
    disconnect();
    window.clearTimeout(hoverTimer);
    clearExcluded();
    dragging?.cleanup();
    for (const b of bars) {
      clearTimeout(b.timer);
      b.resize?.disconnect();
      b.changes?.disconnect();
      b.overlay?.anchor.remove();
    }
    document.removeEventListener("pointerover", onPointerOver);
    document.removeEventListener("pointermove", onPointerMove);
    document.documentElement.removeEventListener("pointerleave", onPointerLeave);
    document.removeEventListener("scroll", onScroll, { capture: true });
    document.removeEventListener("transitionend", onTransitionEnd, { capture: true });
    window.removeEventListener("resize", onResize);
    delete document.documentElement.dataset.floatingScrollbars;
  };
}
