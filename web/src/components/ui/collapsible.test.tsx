// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Collapsible, CollapsibleChevron } from "./collapsible";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Collapsible & CollapsibleChevron", () => {
  const mockActiveTransition = (duration = "0.2s, 0.2s") => {
    const origGetComputedStyle = window.getComputedStyle;
    return vi.spyOn(window, "getComputedStyle").mockImplementation((el) => ({
      ...origGetComputedStyle(el),
      transitionDuration: duration,
    }));
  };

  it("keeps closed content unmounted initially and toggles cleanly when CSS transitions are absent", () => {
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
    expect(body).toBeTruthy();
    const wrapper = body.closest("[data-collapsible]")!;
    expect(wrapper.getAttribute("data-open")).toBe("true");
    expect(wrapper.getAttribute("data-speed")).toBe("normal");

    rerender(
      <Collapsible open={false}>
        <div data-testid="secret-body">明细内容</div>
      </Collapsible>,
    );
    expect(screen.queryByTestId("secret-body")).toBeNull();
  });

  it("uses double requestAnimationFrame on open so WebKit commits the 0px initial frame first", () => {
    mockActiveTransition("0.2s, 0.2s");
    const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextId++;
      rafQueue.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    });

    const { rerender } = render(
      <Collapsible open={false}>
        <div data-testid="raf-body">展开明细</div>
      </Collapsible>,
    );
    expect(screen.queryByTestId("raf-body")).toBeNull();

    rerender(
      <Collapsible open>
        <div data-testid="raf-body">展开明细</div>
      </Collapsible>,
    );
    const wrapper = screen.getByTestId("raf-body").closest("[data-collapsible]")!;
    expect(wrapper.getAttribute("data-open")).toBe("false");
    expect(rafQueue).toHaveLength(1);

    // First frame schedules the second frame; element must remain at 0px.
    act(() => {
      const first = rafQueue.shift()!;
      first.cb(16);
    });
    expect(wrapper.getAttribute("data-open")).toBe("false");
    expect(rafQueue).toHaveLength(1);

    // Second frame commits data-open="true".
    act(() => {
      const second = rafQueue.shift()!;
      second.cb(32);
    });
    expect(wrapper.getAttribute("data-open")).toBe("true");

    // Verify pending second rAF is cancelled if closed mid-open.
    rerender(
      <Collapsible open={false}>
        <div data-testid="raf-body">展开明细</div>
      </Collapsible>,
    );
    rerender(
      <Collapsible open>
        <div data-testid="raf-body">展开明细</div>
      </Collapsible>,
    );
    expect(rafQueue).toHaveLength(1);
    act(() => {
      const first = rafQueue.shift()!;
      first.cb(48);
    });
    expect(rafQueue).toHaveLength(1);
    const pendingSecondId = rafQueue[0]!.id;
    rerender(
      <Collapsible open={false}>
        <div data-testid="raf-body">展开明细</div>
      </Collapsible>,
    );
    expect(cancelSpy).toHaveBeenCalledWith(pendingSecondId);
    expect(wrapper.getAttribute("data-open")).toBe("false");
  });

  it("defers unmount until normal speed fallback completes when CSS transitionDuration is active", () => {
    vi.useFakeTimers();
    mockActiveTransition("0.2s, 0.2s");

    const { rerender } = render(
      <Collapsible open>
        <div data-testid="animated-body">展开内容</div>
      </Collapsible>,
    );
    const wrapper = screen.getByTestId("animated-body").closest("[data-collapsible]")!;
    expect(wrapper.getAttribute("data-speed")).toBe("normal");
    expect(wrapper.getAttribute("data-open")).toBe("true");

    rerender(
      <Collapsible open={false}>
        <div data-testid="animated-body">展开内容</div>
      </Collapsible>,
    );
    expect(screen.getByTestId("animated-body")).toBeTruthy();
    expect(wrapper.getAttribute("data-open")).toBe("false");

    // Still mounted before 260ms fallback completes
    act(() => {
      vi.advanceTimersByTime(240);
    });
    expect(screen.getByTestId("animated-body")).toBeTruthy();

    // Unmounts cleanly after fallback timeout (260ms)
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(screen.queryByTestId("animated-body")).toBeNull();
  });

  it("defers unmount until fast speed fallback completes and ignores child transform transitionend", () => {
    vi.useFakeTimers();
    mockActiveTransition("0.16s, 0.16s");

    const { rerender } = render(
      <Collapsible open speed="fast">
        <div data-testid="fast-body">工具详情</div>
      </Collapsible>,
    );
    const wrapper = screen.getByTestId("fast-body").closest("[data-collapsible]")!;
    const inner = screen.getByTestId("fast-body").parentElement!;
    expect(wrapper.getAttribute("data-speed")).toBe("fast");

    rerender(
      <Collapsible open={false} speed="fast">
        <div data-testid="fast-body">工具详情</div>
      </Collapsible>,
    );

    // Child transform transitionend must not prematurely unmount the collapsible.
    act(() => {
      const childEvent = new Event("transitionend", { bubbles: true });
      Object.defineProperty(childEvent, "propertyName", { value: "transform" });
      inner.dispatchEvent(childEvent);
    });
    expect(screen.getByTestId("fast-body")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByTestId("fast-body")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(screen.queryByTestId("fast-body")).toBeNull();
  });

  function transitionEnd(el: Element, propertyName: string) {
    const event = new Event("transitionend", { bubbles: true });
    Object.defineProperty(event, "propertyName", { value: propertyName });
    act(() => { el.dispatchEvent(event); });
  }

  it.each(["normal", "fast"] as const)("animates %s in pixels, unlocks for growth and closes only on height end", (speed) => {
    vi.useFakeTimers();
    mockActiveTransition(speed === "normal" ? "0.2s" : "0.16s");
    let contentHeight = 120;
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => contentHeight);
    const view = (open: boolean) => <Collapsible open={open} speed={speed}>详情</Collapsible>;
    const { container, rerender } = render(view(false));
    rerender(view(true));
    const el = container.querySelector<HTMLElement>("[data-collapsible]")!;
    expect(el.style.height).toBe("0px");
    expect(el.dataset.visible).toBe("false");
    act(() => vi.advanceTimersByTime(32));
    expect(el.style.height).toBe("120px");
    expect(el.dataset.open).toBe("true");
    transitionEnd(el, "opacity");
    expect(el.style.height).toBe("120px");
    transitionEnd(el, "height");
    expect(el.style.height).toBe("auto");

    contentHeight = 244;
    rerender(view(false));
    expect(el.style.height).toBe("244px");
    expect(el.dataset.visible).toBe("true");
    expect(el.getAttribute("aria-hidden")).toBe("true");
    expect(el.hasAttribute("inert")).toBe(true);
    act(() => vi.advanceTimersByTime(16));
    expect(el.style.height).toBe("0px");
    expect(el.dataset.visible).toBe("false");
    transitionEnd(el.firstElementChild!, "height");
    transitionEnd(el, "opacity");
    expect(el.isConnected).toBe(true);
    transitionEnd(el, "height");
    expect(el.isConnected).toBe(false);
  });

  it("reverses from the interpolated height and cancels stale unmounts", () => {
    vi.useFakeTimers();
    mockActiveTransition();
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(180);
    const view = (open: boolean) => <Collapsible open={open}>动态高度</Collapsible>;
    const { container, rerender } = render(view(true));
    const el = container.querySelector<HTMLElement>("[data-collapsible]")!;
    rerender(view(false));
    act(() => vi.advanceTimersByTime(96));
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue({ height: 54.5 } as DOMRect);
    rerender(view(true));
    expect(el.style.height).toBe("54.5px");
    transitionEnd(el, "height"); // late event during the lock
    act(() => vi.advanceTimersByTime(32));
    expect(el.style.height).toBe("180px");
    act(() => vi.advanceTimersByTime(300));
    expect(el.isConnected).toBe(true);
    expect(el.style.height).toBe("auto");
    expect(el.hasAttribute("inert")).toBe(false);
  });

  it("skips frames and unmounts synchronously with reduced motion", () => {
    mockActiveTransition();
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    const raf = vi.spyOn(window, "requestAnimationFrame");
    const { container, rerender } = render(<Collapsible open={false}>详情</Collapsible>);
    rerender(<Collapsible open>详情</Collapsible>);
    expect(container.querySelector<HTMLElement>("[data-collapsible]")?.style.height).toBe("auto");
    rerender(<Collapsible open={false}>详情</Collapsible>);
    expect(container.firstChild).toBeNull();
    expect(raf).not.toHaveBeenCalled();
  });

  it("rotates a single chevron via data-open state and reflects speed", () => {
    const { container, rerender } = render(<CollapsibleChevron open={false} />);
    const chevron = container.querySelector("[data-collapsible-chevron]")!;
    expect(chevron.getAttribute("data-open")).toBe("false");
    expect(chevron.getAttribute("data-speed")).toBe("normal");

    rerender(<CollapsibleChevron open speed="fast" />);
    expect(container.querySelector("[data-collapsible-chevron]")?.getAttribute("data-open")).toBe("true");
    expect(container.querySelector("[data-collapsible-chevron]")?.getAttribute("data-speed")).toBe("fast");
  });
});
