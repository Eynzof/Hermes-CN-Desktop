// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Collapsible, CollapsibleChevron } from "./collapsible";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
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

  it("uses double requestAnimationFrame on open so WebKit commits the 0fr initial frame first", () => {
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

    // First frame schedules the second frame; element must remain at 0fr.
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

  it("defers unmount until normal speed fallback (260ms) completes when CSS transitionDuration is active", () => {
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

  it("defers unmount until fast speed fallback (140ms) completes and ignores child transform transitionend", () => {
    vi.useFakeTimers();
    mockActiveTransition("0.1s, 0.1s");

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
      vi.advanceTimersByTime(120);
    });
    expect(screen.getByTestId("fast-body")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(screen.queryByTestId("fast-body")).toBeNull();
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
