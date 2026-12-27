import "./floating-scrollbars.css";

// Scrollbars that float over what scrolls and take no room from it. With a fine
// pointer (mouse/trackpad) the system's bars are hidden (styles/global.css) and
// one thin 3px thumb per axis, drawn here, shows on any pane while it scrolls
// and while the pointer is where the pane's bar runs (along its right edge, or
// its foot), and can be dragged. Touch screens keep the system's own, which
// already float.
//
// A thumb is placed beside the pane it is for (in the pane's parent) with
// `position: fixed`, so it never participates in flex/grid flow and is layered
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

/** How much of the pane's height, at its bottom, the vertical track leaves free:
 *  what floats over it there, or the rounding of its corner. */
function endOf(el: Element): number {
  if (el === document.scrollingElement) return 0;
  const s = getComputedStyle(el);
  return Math.max(parseFloat(s.scrollPaddingBottom) || 0, radius(s.borderBottomRightRadius));
}

/** How much of the pane's height, at its top, the vertical track leaves free. */
function startOf(el: Element): number {
  if (el === document.scrollingElement) return 0;
  const s = getComputedStyle(el);
  return Math.max(parseFloat(s.scrollPaddingTop) || 0, radius(s.borderTopRightRadius));
}

/** How far from the pane's right the vertical thumb stands beyond its inset:
 *  what lies along that edge, declared with `scroll-padding-right`. */
function rightOf(el: Element): number {
  if (el === document.scrollingElement) return 0;
  return parseFloat(getComputedStyle(el).scrollPaddingRight) || 0;
}

/** How much of the pane's width the horizontal track leaves free at its left and right:
 *  the rounding of those corners. */
function sidesOf(el: Element): [number, number] {
  if (el === document.scrollingElement) return [0, 0];
  const s = getComputedStyle(el);
  return [radius(s.borderBottomLeftRadius), radius(s.borderBottomRightRadius)];
}

/** Where a thumb runs along the pane, and how long it is: always inside the pane
 *  (between what floats over its top and foot, and clear of rounded corners, while
 *  that leaves room for a thumb; over them in a pane too short for that). */
function trackOf(el: Element, axis: Axis, size: number, content: number): { start: number; track: number; length: number } {
  const [left, right] = axis === "x" ? sidesOf(el) : [0, 0];
  let start = axis === "y" ? startOf(el) : left;
  let track = axis === "y" ? size - start - endOf(el) : size - left - right;
  if (track < MIN_THUMB * 2) {
    start = 0;
    track = size;
  }
  const length = Math.min(track, Math.max(MIN_THUMB, (track * size) / content)) - INSET * 2;
  return { start, track, length };
}

/** Whether a pane explicitly opted out of floating overlay scrollbars (e.g. hidden-bar
 *  pill/tab strips or tick tracks). Note: we must NOT inspect computed `scrollbarWidth`
 *  because `[data-floating-scrollbars] * { scrollbar-width: none; }` sets it globally. */
function isOptedOut(el: Element): boolean {
  if (el.hasAttribute("data-no-floating-scrollbar")) return true;
  if (el instanceof HTMLElement && el.style.scrollbarWidth === "none") return true;
  const style = getComputedStyle(el);
  if (style.getPropertyValue("--h-floating-scrollbar").trim() === "none") return true;
  return false;
}

function canScrollAxis(el: Element, axis: Axis, style?: CSSStyleDeclaration): boolean {
  const size = axis === "y" ? el.clientHeight : el.clientWidth;
  const content = axis === "y" ? el.scrollHeight : el.scrollWidth;
  if (content <= size + 1) return false;
  if (el === document.scrollingElement) return true;
  const computed = style ?? getComputedStyle(el);
  const overflow = axis === "y" ? computed.overflowY : computed.overflowX;
  return SCROLLABLE_OVERFLOW_RE.test(overflow);
}

/** The innermost non-opted-out element at or above `from` that scrolls along some axis. */
function scrollerOf(from: EventTarget | null): Element | null {
  for (let el = from instanceof Element ? from : null; el; el = el.parentElement) {
    if (el === document.body || el === document.documentElement) break;
    if (isOptedOut(el)) continue;
    const y = el.scrollHeight > el.clientHeight + 1;
    const x = el.scrollWidth > el.clientWidth + 1;
    if (!y && !x) continue;
    const style = getComputedStyle(el);
    if ((y && SCROLLABLE_OVERFLOW_RE.test(style.overflowY)) || (x && SCROLLABLE_OVERFLOW_RE.test(style.overflowX))) {
      return el;
    }
  }
  const page = document.scrollingElement;
  if (!page || isOptedOut(page)) return null;
  return page.scrollHeight > page.clientHeight + 1 || page.scrollWidth > page.clientWidth + 1 ? page : null;
}

/**
 * Installs global 0px-footprint floating overlay scrollbars on fine-pointer
 * devices and returns a cleanup function that restores listeners and DOM state.
 */
export function startFloatingScrollbars(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }
  if (typeof window.matchMedia !== "function" || !window.matchMedia("(pointer: fine)").matches) {
    return () => {};
  }

  document.documentElement.dataset.floatingScrollbars = "";

  /** One pane's pair of thumbs. Two at most are out: the pane under the pointer
   *  (at its bar) keeps its own while another pane scrolls by itself, rather
   *  than giving it up to that one and coming back a moment later. */
  type Bar = {
    thumbs: Record<Axis, HTMLDivElement>;
    el: Element | null;
    resize: ResizeObserver | null;
    timer?: ReturnType<typeof setTimeout>;
  };

  /** The pane under the pointer. */
  let hover: Element | null = null;
  /** Whether the pointer is where that pane's bar runs: its bar stays while the pointer does. */
  let near = false;
  /** Where the pointer was last seen over the page. */
  let pointer: { x: number; y: number } | null = null;
  let dragging: { bar: Bar; axis: Axis; cleanup: () => void } | null = null;
  let frame = 0;
  let readingFrame = 0;
  let readingTimer: ReturnType<typeof setTimeout> | undefined;
  let movedFrame = 0;
  let over: EventTarget | null = null;
  let disposed = false;

  const under = bar();
  const moving = bar();

  function bar(): Bar {
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => schedule()) : null;
    const b: Bar = {
      thumbs: {
        y: make(() => b, "y"),
        x: make(() => b, "x"),
      },
      el: null,
      resize,
    };
    return b;
  }

  function make(of: () => Bar, axis: Axis): HTMLDivElement {
    const el = document.createElement("div");
    el.className = FLOATING_SCROLLBAR_THUMB_CLASS;
    el.dataset.axis = axis;
    el.setAttribute("aria-hidden", "true");
    el.style.width = `${SIZE}px`;
    el.style.height = `${SIZE}px`;
    el.addEventListener("pointerdown", (e) => drag(of(), axis, e));
    return el;
  }

  function show(b: Bar, el: Element | null) {
    if (el !== b.el) {
      if (b.el) b.resize?.unobserve(b.el);
      b.el = el;
      if (el) b.resize?.observe(el);
    }
    schedule();
  }

  /** Beside the pane (its parent), the page's own at the end of the body. */
  function place(thumb: HTMLDivElement, el: Element) {
    const host =
      el === document.scrollingElement || !el.parentElement || !(el.parentElement instanceof HTMLElement)
        ? document.body
        : el.parentElement;
    if (thumb.parentElement !== host) {
      thumb.style.transform = "";
      delete thumb.dataset.at;
      host.append(thumb);
    }
  }

  /** Where a thumb is put, as the viewport has it: its own origin (the viewport's,
   *  or a transformed ancestor's) aside. */
  function put(thumb: HTMLDivElement, x: number, y: number) {
    const [tx, ty] = (thumb.dataset.at ?? "0 0").split(" ").map(Number);
    const r = thumb.getBoundingClientRect();
    const ox = r.left - (tx || 0);
    const oy = r.top - (ty || 0);
    thumb.style.transform = `translate(${x - ox}px, ${y - oy}px)`;
    thumb.dataset.at = `${x - ox} ${y - oy}`;
  }

  function schedule() {
    if (disposed || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!disposed) draw();
    });
  }

  /** The bar of a pane scrolled away from the pointer goes HIDE_AFTER its last move;
   *  the pointer's, once it has left. */
  function linger(b: Bar) {
    clearTimeout(b.timer);
    b.timer = setTimeout(() => {
      if (disposed) return;
      if (dragging?.bar !== b) show(b, b === under && near ? hover : null);
    }, HIDE_AFTER);
  }

  /** Whether the pointer is along the pane's right edge or its foot, where its bars run. */
  function nearBar(el: Element): boolean {
    if (!pointer || isOptedOut(el)) return false;
    const page = el === document.scrollingElement;
    const r = page
      ? { left: 0, top: 0, right: el.clientWidth, bottom: el.clientHeight }
      : el.getBoundingClientRect();
    const right = page ? r.right : r.left + el.clientLeft + el.clientWidth - rightOf(el);
    const bottom = page ? r.bottom : r.top + el.clientTop + el.clientHeight;
    const { x, y } = pointer;
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
    const style = page ? undefined : getComputedStyle(el);
    return (
      (canScrollAxis(el, "y", style) && x >= right - NEAR) ||
      (canScrollAxis(el, "x", style) && y >= bottom - NEAR)
    );
  }

  /** The pointer's pane brings out its bar while the pointer is at it, and lets it go
   *  a moment after it leaves. */
  function follow() {
    const was = near;
    near = !!hover && nearBar(hover);
    if (near) {
      clearTimeout(under.timer);
      // The pane had its bar out as it scrolled: one bar for it, the pointer's.
      if (moving.el === hover) {
        clearTimeout(moving.timer);
        show(moving, null);
      }
      show(under, hover);
    } else if (was) {
      linger(under);
    }
  }

  function draw() {
    if (hover && !hover.isConnected) {
      hover =
        pointer && typeof document.elementFromPoint === "function"
          ? scrollerOf(document.elementFromPoint(pointer.x, pointer.y))
          : null;
      near = !!hover && nearBar(hover);
      if (near && hover === moving.el) moving.el = null;
      if (under.el) under.resize?.unobserve(under.el);
      under.el = near ? hover : null;
      if (under.el) under.resize?.observe(under.el);
    }
    drawBar(under);
    drawBar(moving);
  }

  function drawBar(b: Bar) {
    const el = b.el;
    if (!el || !el.isConnected || isOptedOut(el)) {
      delete b.thumbs.y.dataset.on;
      delete b.thumbs.x.dataset.on;
      return;
    }
    const page = el === document.scrollingElement;
    const style = page ? undefined : getComputedStyle(el);
    for (const axis of ["y", "x"] as const) {
      const thumb = b.thumbs[axis];
      const size = axis === "y" ? el.clientHeight : el.clientWidth;
      const content = axis === "y" ? el.scrollHeight : el.scrollWidth;
      if (!canScrollAxis(el, axis, style)) {
        delete thumb.dataset.on;
        continue;
      }
      const box = page ? { left: 0, top: 0 } : el.getBoundingClientRect();
      const left = box.left + (page ? 0 : el.clientLeft);
      const top = box.top + (page ? 0 : el.clientTop);
      const { start, track, length } = trackOf(el, axis, size, content);
      const scrolled = axis === "y" ? el.scrollTop : Math.abs(el.scrollLeft);
      // Pulled past either end (an elastic scroll), the thumb stops at the track's end.
      const at =
        start +
        INSET +
        Math.min(1, Math.max(0, scrolled / (content - size))) * (track - INSET * 2 - length);
      place(thumb, el);
      if (axis === "y") {
        put(thumb, left + el.clientWidth - SIZE - INSET - rightOf(el), top + at);
        thumb.style.height = `${length}px`;
      } else {
        put(thumb, left + at, top + el.clientHeight - SIZE - INSET);
        thumb.style.width = `${length}px`;
      }
      thumb.dataset.on = "";
    }
  }

  function drag(b: Bar, axis: Axis, e: PointerEvent) {
    const el = b.el;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    const thumb = b.thumbs[axis];
    thumb.setPointerCapture?.(e.pointerId);
    thumb.dataset.drag = "";
    const from = axis === "y" ? e.clientY : e.clientX;
    const start = axis === "y" ? el.scrollTop : el.scrollLeft;
    const size = axis === "y" ? el.clientHeight : el.clientWidth;
    const content = axis === "y" ? el.scrollHeight : el.scrollWidth;
    const { track, length } = trackOf(el, axis, size, content);
    const ratio = (content - size) / Math.max(1, track - INSET * 2 - length);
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
      if (thumb.hasPointerCapture?.(e.pointerId)) {
        thumb.releasePointerCapture?.(e.pointerId);
      }
    };
    const end = () => {
      cleanupDrag();
      linger(b);
    };
    dragging = { bar: b, axis, cleanup: cleanupDrag };
    thumb.addEventListener("pointermove", move);
    thumb.addEventListener("pointerup", end);
    thumb.addEventListener("pointercancel", end);
  }

  // Only when the pointer comes onto another element, never on every move.
  const onPointerOver = (e: PointerEvent) => {
    if (dragging || e.pointerType !== "mouse") return;
    pointer = { x: e.clientX, y: e.clientY };
    if (e.target instanceof HTMLElement && e.target.classList.contains(FLOATING_SCROLLBAR_THUMB_CLASS)) {
      return;
    }
    over = e.target;
    if (readingFrame || readingTimer !== undefined) return;
    readingFrame = requestAnimationFrame(() => {
      readingFrame = 0;
      if (disposed) return;
      readingTimer = setTimeout(() => {
        readingTimer = undefined;
        if (disposed || dragging) return;
        hover = scrollerOf(over);
        follow();
      });
    });
  };

  // Over the pane, whether the pointer has come to its bar is read once a frame.
  const onPointerMove = (e: PointerEvent) => {
    if (dragging || e.pointerType !== "mouse") return;
    pointer = { x: e.clientX, y: e.clientY };
    if (!hover || movedFrame) return;
    movedFrame = requestAnimationFrame(() => {
      movedFrame = 0;
      if (!disposed && !dragging && hover) follow();
    });
  };

  const onPointerLeave = () => {
    hover = null;
    near = false;
    pointer = null;
    linger(under);
  };

  // Whatever scrolls shows its bar for a moment; the pane under the pointer keeps
  // its own meanwhile.
  const onScroll = (e: Event) => {
    if (dragging) {
      schedule();
      return;
    }
    const el = e.target === document ? document.scrollingElement : e.target instanceof Element ? e.target : null;
    if (!el || isOptedOut(el)) return;
    if (el === under.el) {
      schedule();
      if (el !== hover || !near) linger(under);
      return;
    }
    show(moving, el);
    linger(moving);
  };

  document.addEventListener("pointerover", onPointerOver, { passive: true });
  document.addEventListener("pointermove", onPointerMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onPointerLeave);
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  window.addEventListener("resize", schedule);

  return () => {
    if (disposed) return;
    disposed = true;
    if (frame) cancelAnimationFrame(frame);
    if (readingFrame) cancelAnimationFrame(readingFrame);
    if (readingTimer !== undefined) clearTimeout(readingTimer);
    if (movedFrame) cancelAnimationFrame(movedFrame);
    clearTimeout(under.timer);
    clearTimeout(moving.timer);
    dragging?.cleanup();
    under.resize?.disconnect();
    moving.resize?.disconnect();
    under.thumbs.y.remove();
    under.thumbs.x.remove();
    moving.thumbs.y.remove();
    moving.thumbs.x.remove();
    document.removeEventListener("pointerover", onPointerOver);
    document.removeEventListener("pointermove", onPointerMove);
    document.documentElement.removeEventListener("pointerleave", onPointerLeave);
    document.removeEventListener("scroll", onScroll, { capture: true });
    window.removeEventListener("resize", schedule);
    delete document.documentElement.dataset.floatingScrollbars;
  };
}
