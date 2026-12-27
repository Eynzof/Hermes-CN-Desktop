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
    expect(body.closest("[data-collapsible]")?.getAttribute("data-open")).toBe("true");

    rerender(
      <Collapsible open={false}>
        <div data-testid="secret-body">明细内容</div>
      </Collapsible>,
    );
    expect(screen.queryByTestId("secret-body")).toBeNull();
  });

  it("defers unmount until transition completes when CSS transitionDuration is active", () => {
    vi.useFakeTimers();
    const origGetComputedStyle = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => ({
      ...origGetComputedStyle(el),
      transitionDuration: "0.1s, 0.1s",
    }));

    const { rerender } = render(
      <Collapsible open>
        <div data-testid="animated-body">展开内容</div>
      </Collapsible>,
    );
    const wrapper = screen.getByTestId("animated-body").closest("[data-collapsible]")!;
    expect(wrapper.getAttribute("data-open")).toBe("true");

    rerender(
      <Collapsible open={false}>
        <div data-testid="animated-body">展开内容</div>
      </Collapsible>,
    );
    // Still mounted while closing animation runs (data-open="false")
    expect(screen.getByTestId("animated-body")).toBeTruthy();
    expect(wrapper.getAttribute("data-open")).toBe("false");

    // Still mounted before the 120ms fallback completes
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(screen.getByTestId("animated-body")).toBeTruthy();

    // Unmounts cleanly after fallback timeout (120ms)
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(screen.queryByTestId("animated-body")).toBeNull();
  });

  it("rotates a single chevron via data-open state", () => {
    const { container, rerender } = render(<CollapsibleChevron open={false} />);
    expect(container.querySelector("[data-collapsible-chevron]")?.getAttribute("data-open")).toBe("false");

    rerender(<CollapsibleChevron open />);
    expect(container.querySelector("[data-collapsible-chevron]")?.getAttribute("data-open")).toBe("true");
  });
});
