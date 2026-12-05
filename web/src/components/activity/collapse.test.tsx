// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Collapse } from "./collapse";

function mockReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reduce && query.includes("reduce"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const view = (open: boolean) => (
  <Collapse open={open} className="box">
    {() => <p>内容</p>}
  </Collapse>
);

describe("Collapse", () => {
  it("renders nothing while closed and enters with the attach motion", () => {
    mockReducedMotion(false);
    const { container, rerender } = render(view(false));
    expect(container.firstChild).toBeNull();
    rerender(view(true));
    expect(screen.getByText("内容").parentElement?.getAttribute("data-motion")).toBe("attach");
  });

  it("plays the leave motion before unmounting", () => {
    mockReducedMotion(false);
    const { container, rerender } = render(view(true));
    rerender(view(false));
    const box = container.firstChild as HTMLElement;
    expect(box).not.toBeNull();
    expect(box.getAttribute("aria-hidden")).toBe("true");
    expect(box.getAttribute("data-motion")).toBeNull();
    fireEvent.animationEnd(box);
    expect(container.firstChild).toBeNull();
  });

  it("unmounts on a timer when animationend never arrives", () => {
    vi.useFakeTimers();
    mockReducedMotion(false);
    const { container, rerender } = render(view(true));
    rerender(view(false));
    expect(container.firstChild).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(container.firstChild).toBeNull();
  });

  it("closes at once under reduced motion", () => {
    mockReducedMotion(true);
    const { container, rerender } = render(view(true));
    rerender(view(false));
    expect(container.firstChild).toBeNull();
  });

  it("reopens cleanly while leaving", () => {
    mockReducedMotion(false);
    const { container, rerender } = render(view(true));
    rerender(view(false));
    rerender(view(true));
    const box = container.firstChild as HTMLElement;
    expect(box.getAttribute("data-motion")).toBe("attach");
    expect(box.getAttribute("aria-hidden")).toBeNull();
  });
});
