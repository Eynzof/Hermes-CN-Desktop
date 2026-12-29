// @vitest-environment jsdom
import { useRef } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { moveAt, moveMs } from "@/lib/monoid-move-motion";
import { Collapsible, CollapsibleChevron } from "./collapsible";

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  callback: ResizeObserverCallback;
  observed: Element[] = [];
  disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(target: Element) {
    this.observed.push(target);
  }

  unobserve() {}

  disconnect() {
    this.disconnected = true;
  }

  trigger() {
    if (!this.disconnected) {
      this.callback([], this as unknown as ResizeObserver);
    }
  }
}

const origResizeObserver = globalThis.ResizeObserver;

function installRafClock() {
  let now = 1_000;
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  vi.spyOn(performance, "now").mockImplementation(() => now);
  const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  const cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    callbacks.delete(id);
  });

  return {
    now: () => now,
    pendingCount: () => callbacks.size,
    rafSpy,
    cancelSpy,
    step(dtMs: number) {
      now += dtMs;
      const batch = Array.from(callbacks.values());
      callbacks.clear();
      for (const cb of batch) cb(now);
    },
    advanceBy(totalMs: number, frameMs = 16) {
      let remaining = totalMs;
      while (remaining > 0) {
        const dt = Math.min(frameMs, remaining);
        remaining -= dt;
        this.step(dt);
      }
    },
  };
}

function mockInnerHeight(getHeight: () => number) {
  return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.parentElement?.hasAttribute("data-collapsible")) {
      const h = getHeight();
      return {
        top: 0,
        left: 0,
        bottom: h,
        right: 400,
        width: 400,
        height: h,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    }
    if (this.hasAttribute("data-collapsible")) {
      const parsed = Number.parseFloat(this.style.height);
      const h = Number.isFinite(parsed) ? parsed : getHeight();
      return {
        top: 0,
        left: 0,
        bottom: h,
        right: 400,
        width: 400,
        height: h,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    }
    return {
      top: 0,
      left: 0,
      bottom: 0,
      right: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  });
}

afterEach(() => {
  cleanup();
  FakeResizeObserver.instances = [];
  globalThis.ResizeObserver = origResizeObserver;
  document.documentElement.removeAttribute("data-reduced-motion");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Collapsible (Monoid Move rAF spring) & CollapsibleChevron", () => {
  it("keeps closed content unmounted initially and toggles synchronously when layout height is 0", () => {
    const { rerender } = render(
      <Collapsible open={false}>
        <div data-testid="secret-body">明细内容</div>
      </Collapsible>,
    );
    expect(screen.queryByTestId("secret-body")).toBeNull();

    rerender(
      <Collapsible open>
        <div data-testid="secret-body">明细内容</div>
      </Collapsible>,
    );
    const body = screen.getByTestId("secret-body");
    const wrapper = body.closest<HTMLElement>("[data-collapsible]")!;
    expect(wrapper.dataset.state).toBe("open");
    expect(wrapper.dataset.open).toBe("true");
    expect(wrapper.style.height).toBe("auto");

    rerender(
      <Collapsible open={false}>
        <div data-testid="secret-body">明细内容</div>
      </Collapsible>,
    );
    expect(screen.queryByTestId("secret-body")).toBeNull();
  });

  it("launches on frame 1 (zero double-rAF wait), follows Move(k=7.4), syncs --disclosure-progress and 24px soft cut", () => {
    const clock = installRafClock();
    mockInnerHeight(() => 160);

    function Harness({ open }: { open: boolean }) {
      const rootRef = useRef<HTMLDivElement>(null);
      return (
        <div ref={rootRef} data-testid="disclosure-root">
          <Collapsible open={open} progressTargetRef={rootRef}>
            <div data-testid="body">工具内容</div>
          </Collapsible>
        </div>
      );
    }

    const { rerender } = render(<Harness open={false} />);
    const root = screen.getByTestId("disclosure-root");
    expect(root.style.getPropertyValue("--disclosure-progress")).toBe("0");
    expect(screen.queryByTestId("body")).toBeNull();

    rerender(<Harness open />);
    const wrapper = screen.getByTestId("body").closest<HTMLElement>("[data-collapsible]")!;
    expect(wrapper.dataset.state).toBe("opening");
    expect(wrapper.dataset.durationMs).toBe(String(moveMs(160))); // 300ms
    expect(wrapper.style.height).toBe("0px");
    expect(wrapper.dataset.clipping).toBe("true");
    expect(root.style.getPropertyValue("--disclosure-progress")).toBe("0");
    expect(clock.pendingCount()).toBe(1);

    // Frame 1 (16ms): immediately moving with zero dead-wait frame!
    act(() => clock.step(16));
    const h1 = Number.parseFloat(wrapper.style.height);
    expect(h1).toBeGreaterThan(0);
    expect(h1).toBeCloseTo(160 * moveAt(16 / 300), 0);
    expect(Number.parseFloat(root.style.getPropertyValue("--disclosure-progress"))).toBeCloseTo(
      moveAt(16 / 300),
      2,
    );
    expect(wrapper.dataset.clipping).toBe("true");
    const fade1 = Number.parseFloat(wrapper.style.getPropertyValue("--disclosure-fade"));
    expect(fade1).toBeGreaterThan(0);
    expect(fade1).toBeLessThanOrEqual(24);

    // Halfway (t = 150ms -> u = 0.5 -> moveAt(0.5) ≈ 0.8884), within 1 physical pixel quantization
    act(() => clock.step(134));
    const hMid = Number.parseFloat(wrapper.style.height);
    expect(Math.abs(hMid - 160 * moveAt(0.5))).toBeLessThanOrEqual(1);
    expect(Number.parseFloat(root.style.getPropertyValue("--disclosure-progress"))).toBeCloseTo(
      moveAt(0.5),
      3,
    );

    // Settle at t = 300ms -> height: "auto", soft-cut mask removed, progress = 1
    act(() => clock.step(150));
    expect(wrapper.dataset.state).toBe("open");
    expect(wrapper.style.height).toBe("auto");
    expect(wrapper.hasAttribute("data-clipping")).toBe(false);
    expect(wrapper.style.getPropertyValue("--disclosure-fade")).toBe("");
    expect(root.style.getPropertyValue("--disclosure-progress")).toBe("1");
  });

  it("closes symmetrically with deferred unmount, inert + aria-hidden, and C² reversal preserving exact DOM nodes", () => {
    const clock = installRafClock();
    mockInnerHeight(() => 340);

    function Harness({ open }: { open: boolean }) {
      const rootRef = useRef<HTMLDivElement>(null);
      return (
        <div ref={rootRef} data-testid="disclosure-root">
          <Collapsible open={open} progressTargetRef={rootRef}>
            <div data-testid="inner-node">保持节点</div>
          </Collapsible>
        </div>
      );
    }

    const { rerender } = render(<Harness open />);
    const root = screen.getByTestId("disclosure-root");
    const innerNode = screen.getByTestId("inner-node");
    innerNode.dataset.instanceToken = "alive";
    const wrapper = innerNode.closest<HTMLElement>("[data-collapsible]")!;
    expect(wrapper.dataset.state).toBe("open");
    expect(wrapper.style.height).toBe("auto");

    // Start closing from 340px -> symmetric 350ms
    rerender(<Harness open={false} />);
    expect(wrapper.dataset.state).toBe("closing");
    expect(wrapper.dataset.durationMs).toBe("350");
    expect(wrapper.hasAttribute("inert")).toBe(true);
    expect(wrapper.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByTestId("inner-node")).toBe(innerNode);

    // Step 100ms into close: still mounted, height decreased monotonically
    act(() => clock.advanceBy(100, 16));
    const midCloseH = Number.parseFloat(wrapper.style.height);
    expect(midCloseH).toBeGreaterThan(20);
    expect(midCloseH).toBeLessThan(300);
    expect(innerNode.isConnected).toBe(true);

    // Reverse back to OPEN mid-close: C² turnaround reuses EXACT SAME DOM node!
    rerender(<Harness open />);
    expect(wrapper.dataset.state).toBe("opening");
    expect(wrapper.hasAttribute("inert")).toBe(false);
    expect(wrapper.hasAttribute("aria-hidden")).toBe(false);
    expect(screen.getByTestId("inner-node")).toBe(innerNode);
    expect(screen.getByTestId("inner-node").dataset.instanceToken).toBe("alive");

    // Advance until settled open
    act(() => clock.advanceBy(500, 16));
    expect(wrapper.dataset.state).toBe("open");
    expect(wrapper.style.height).toBe("auto");
    expect(screen.getByTestId("inner-node")).toBe(innerNode);
    expect(screen.getByTestId("inner-node").dataset.instanceToken).toBe("alive");
    expect(root.style.getPropertyValue("--disclosure-progress")).toBe("1");

    // Now close all the way to convergence -> unmounts cleanly
    rerender(<Harness open={false} />);
    expect(wrapper.dataset.state).toBe("closing");
    act(() => clock.advanceBy(340, 16));
    expect(innerNode.isConnected).toBe(true);
    act(() => clock.advanceBy(32, 16));
    expect(screen.queryByTestId("inner-node")).toBeNull();
    expect(root.style.getPropertyValue("--disclosure-progress")).toBe("0");
  });

  it("tracks ResizeObserver live goal growth mid-open without snapping or restarting", () => {
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    const clock = installRafClock();
    let contentH = 140;
    mockInnerHeight(() => contentH);

    const { rerender } = render(
      <Collapsible open={false}>
        <div data-testid="live-body">流式内容</div>
      </Collapsible>,
    );
    rerender(
      <Collapsible open>
        <div data-testid="live-body">流式内容</div>
      </Collapsible>,
    );
    const wrapper = screen.getByTestId("live-body").closest<HTMLElement>("[data-collapsible]")!;
    expect(wrapper.dataset.durationMs).toBe("300");

    act(() => clock.advanceBy(96, 16));
    const hBeforeGrow = Number.parseFloat(wrapper.style.height);
    expect(hBeforeGrow).toBeLessThanOrEqual(140);

    // Inner content grows mid-flight to 260px
    contentH = 260;
    act(() => {
      FakeResizeObserver.instances.at(-1)?.trigger();
      clock.advanceBy(120, 16);
    });
    const hAfterGrow = Number.parseFloat(wrapper.style.height);
    expect(hAfterGrow).toBeGreaterThan(180);
    expect(hAfterGrow).toBeLessThanOrEqual(260);

    // Finishes cleanly at t = 300ms
    act(() => clock.advanceBy(120, 16));
    expect(wrapper.dataset.state).toBe("open");
    expect(wrapper.style.height).toBe("auto");
  });

  it("supports partial-fold collapsedHeightPx with 24px static soft cut and symmetric expansion", () => {
    const clock = installRafClock();
    mockInnerHeight(() => 600);

    function PartialHarness({ open }: { open: boolean }) {
      const rootRef = useRef<HTMLDivElement>(null);
      return (
        <div ref={rootRef} data-testid="partial-root">
          <Collapsible open={open} collapsedHeightPx={240} progressTargetRef={rootRef}>
            <pre data-testid="long-pre">long output</pre>
          </Collapsible>
        </div>
      );
    }

    const { rerender } = render(<PartialHarness open={false} />);
    const root = screen.getByTestId("partial-root");
    const wrapper = screen.getByTestId("long-pre").closest<HTMLElement>("[data-collapsible]")!;
    expect(wrapper.dataset.state).toBe("closed");
    expect(wrapper.style.height).toBe("240px");
    expect(wrapper.dataset.clipping).toBe("true");
    expect(wrapper.style.getPropertyValue("--disclosure-fade")).toBe("24px");
    expect(wrapper.hasAttribute("inert")).toBe(false);
    expect(root.style.getPropertyValue("--disclosure-progress")).toBe("0");

    // Expand 240 -> 600 (distance 360 -> 350ms)
    rerender(<PartialHarness open />);
    expect(wrapper.dataset.state).toBe("opening");
    expect(wrapper.dataset.durationMs).toBe("350");

    act(() => clock.advanceBy(175, 16));
    const midH = Number.parseFloat(wrapper.style.height);
    expect(midH).toBeGreaterThan(450);
    expect(midH).toBeLessThan(600);

    act(() => clock.advanceBy(200, 16));
    expect(wrapper.dataset.state).toBe("open");
    expect(wrapper.style.height).toBe("auto");
    expect(wrapper.hasAttribute("data-clipping")).toBe(false);
    expect(root.style.getPropertyValue("--disclosure-progress")).toBe("1");

    // Collapse back 600 -> 240 (symmetric 350ms), stays mounted with 24px soft cut
    rerender(<PartialHarness open={false} />);
    expect(wrapper.dataset.state).toBe("closing");
    expect(wrapper.dataset.durationMs).toBe("350");
    expect(wrapper.hasAttribute("inert")).toBe(false);
    act(() => clock.advanceBy(380, 16));
    expect(wrapper.dataset.state).toBe("closed");
    expect(wrapper.style.height).toBe("240px");
    expect(wrapper.dataset.clipping).toBe("true");
    expect(wrapper.style.getPropertyValue("--disclosure-fade")).toBe("24px");
    expect(screen.getByTestId("long-pre")).toBeTruthy();
  });

  it("coordinates data-disclosure-animating and press_stays scroll compensation on timeline-scroll", () => {
    const clock = installRafClock();
    let triggerTop = 520;
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset.testid === "trigger-btn") {
        return { top: triggerTop, left: 0, bottom: triggerTop + 24, right: 200, width: 200, height: 24, x: 0, y: triggerTop, toJSON: () => ({}) } as DOMRect;
      }
      if (this.parentElement?.hasAttribute("data-collapsible")) {
        return { top: 544, left: 0, bottom: 704, right: 400, width: 400, height: 160, x: 0, y: 544, toJSON: () => ({}) } as DOMRect;
      }
      return origRect.call(this);
    });

    function ScrollAnchorHarness({ open }: { open: boolean }) {
      const triggerRef = useRef<HTMLButtonElement>(null);
      return (
        <div data-part="timeline-scroll" data-testid="timeline-scroll">
          <button ref={triggerRef} type="button" data-testid="trigger-btn">
            工具标题
          </button>
          <Collapsible open={open} anchorRef={triggerRef}>
            <div data-testid="anchored-body">内容</div>
          </Collapsible>
        </div>
      );
    }

    const { rerender, unmount } = render(<ScrollAnchorHarness open={false} />);
    const scrollEl = screen.getByTestId("timeline-scroll");
    let scrollTop = 400;
    Object.defineProperty(scrollEl, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });

    rerender(<ScrollAnchorHarness open />);
    expect(scrollEl.dataset.disclosureAnimating).toBe("1");

    // Simulate viewport pushing trigger down by 12px on next frame -> press_stays compensates scrollTop +12
    triggerTop = 532;
    act(() => clock.step(16));
    expect(scrollTop).toBe(412);

    // Settle open at t = 16 + 288 = 304ms: lock stays active through the settle frame,
    // then releases cleanly on the following animation frame.
    triggerTop = 520;
    act(() => clock.advanceBy(288, 16));
    expect(scrollEl.dataset.disclosureAnimating).toBe("1");
    act(() => clock.step(16));
    expect(scrollEl.dataset.disclosureAnimating).toBeUndefined();

    // Unmounting mid-animation immediately releases the lock without leaking
    rerender(<ScrollAnchorHarness open={false} />);
    expect(scrollEl.dataset.disclosureAnimating).toBe("1");
    unmount();
    expect(scrollEl.dataset.disclosureAnimating).toBeUndefined();
  });

  it("skips rAF and settles/unmounts synchronously under prefers-reduced-motion", () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    mockInnerHeight(() => 180);
    const raf = vi.spyOn(window, "requestAnimationFrame");

    const { container, rerender } = render(<Collapsible open={false}>详情</Collapsible>);
    rerender(<Collapsible open>详情</Collapsible>);
    const el = container.querySelector<HTMLElement>("[data-collapsible]")!;
    expect(el.style.height).toBe("auto");
    expect(el.dataset.state).toBe("open");

    rerender(<Collapsible open={false}>详情</Collapsible>);
    expect(container.firstChild).toBeNull();
    expect(raf).not.toHaveBeenCalled();
  });

  it("supports optional mode='fold' variables with fixed 300ms Move duration", () => {
    const clock = installRafClock();
    mockInnerHeight(() => 120);

    const { container, rerender } = render(
      <Collapsible open={false} mode="fold">
        <div>面板</div>
      </Collapsible>,
    );
    rerender(
      <Collapsible open mode="fold">
        <div>面板</div>
      </Collapsible>,
    );
    const el = container.querySelector<HTMLElement>("[data-collapsible]")!;
    expect(el.dataset.mode).toBe("fold");
    expect(el.dataset.durationMs).toBe("300");
    expect(el.hasAttribute("data-clipping")).toBe(false);

    act(() => clock.step(150));
    expect(Number.parseFloat(el.style.getPropertyValue("--fold-opacity"))).toBeGreaterThan(0.8);
    expect(Number.parseFloat(el.style.getPropertyValue("--fold-scale"))).toBeGreaterThan(0.99);
  });

  it("supports standalone and lockstep CollapsibleChevron attributes", () => {
    const { container, rerender } = render(<CollapsibleChevron open={false} />);
    const chevron = container.querySelector("[data-collapsible-chevron]")!;
    expect(chevron.getAttribute("data-open")).toBe("false");
    expect(chevron.getAttribute("data-speed")).toBe("normal");
    expect(chevron.hasAttribute("data-lockstep")).toBe(false);

    rerender(<CollapsibleChevron open speed="fast" lockstep />);
    const updated = container.querySelector("[data-collapsible-chevron]")!;
    expect(updated.getAttribute("data-open")).toBe("true");
    expect(updated.getAttribute("data-speed")).toBe("fast");
    expect(updated.getAttribute("data-lockstep")).toBe("true");
  });
});
