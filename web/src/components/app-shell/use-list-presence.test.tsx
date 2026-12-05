// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useListPresence } from "./use-list-presence";

interface Row {
  id: string;
  text?: string;
}

const keyOf = (row: Row) => row.id;
const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }));

function setup(initial: Row[], resetKey: unknown = "all") {
  return renderHook(({ items, reset }) => useListPresence(items, keyOf, reset), {
    initialProps: { items: initial, reset: resetKey },
  });
}

function mockReducedMotion(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({ matches, media: query, addEventListener() {}, removeEventListener() {} })),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  mockReducedMotion(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useListPresence", () => {
  it("does not animate the first render", () => {
    const { result } = setup(rows("a", "b"));
    expect(result.current.items.map(keyOf)).toEqual(["a", "b"]);
    expect(result.current.phaseOf("a")).toBeUndefined();
  });

  it("marks new items as entering until their animation ends, across re-renders", () => {
    const { result, rerender } = setup(rows("a"));
    rerender({ items: rows("n", "a"), reset: "all" });
    expect(result.current.phaseOf("n")).toBe("enter");
    // 内容更新（成员不变）不打断进入动画。
    rerender({ items: [{ id: "n", text: "正在运行" }, { id: "a" }], reset: "all" });
    expect(result.current.phaseOf("n")).toBe("enter");
    expect(result.current.items[0].text).toBe("正在运行");

    act(() => result.current.settle("n"));
    expect(result.current.phaseOf("n")).toBeUndefined();
  });

  it("keeps removed items in place while they leave, then drops them", () => {
    const { result, rerender } = setup(rows("a", "b", "c"));
    rerender({ items: rows("a", "c"), reset: "all" });
    expect(result.current.items.map(keyOf)).toEqual(["a", "b", "c"]);
    expect(result.current.phaseOf("b")).toBe("leave");

    act(() => result.current.settle("b"));
    expect(result.current.items.map(keyOf)).toEqual(["a", "c"]);
  });

  it("settles on its own if the animation end never arrives", () => {
    const { result, rerender } = setup(rows("a", "b"));
    rerender({ items: rows("x", "a"), reset: "all" });
    expect(result.current.phaseOf("x")).toBe("enter");
    expect(result.current.phaseOf("b")).toBe("leave");
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(result.current.phaseOf("x")).toBeUndefined();
    expect(result.current.items.map(keyOf)).toEqual(["x", "a"]);
  });

  it("does not animate when the reset key changes (filter switch, profile switch, first data)", () => {
    const { result, rerender } = setup(rows("a", "b"));
    rerender({ items: rows("c"), reset: "running" });
    expect(result.current.items.map(keyOf)).toEqual(["c"]);
    expect(result.current.phaseOf("c")).toBeUndefined();
    expect(result.current.phaseOf("a")).toBeUndefined();
  });

  it("drops removed items immediately under reduced motion", () => {
    mockReducedMotion(true);
    const { result, rerender } = setup(rows("a", "b"));
    rerender({ items: rows("a"), reset: "all" });
    expect(result.current.items.map(keyOf)).toEqual(["a"]);
  });

  it("brings back an item that returns while it is leaving", () => {
    const { result, rerender } = setup(rows("a", "b"));
    rerender({ items: rows("a"), reset: "all" });
    expect(result.current.phaseOf("b")).toBe("leave");
    rerender({ items: rows("a", "b"), reset: "all" });
    expect(result.current.phaseOf("b")).toBeUndefined();
    expect(result.current.items.map(keyOf)).toEqual(["a", "b"]);
  });
});
