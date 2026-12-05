import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdFor, holdHistory, pathnameOf, pushWithoutHold, registerRoutePrefetcher, ROUTE_HOLD_MS } from "./route-hold";

function fakeHistory() {
  const pushed: unknown[][] = [];
  const replaced: unknown[][] = [];
  const base = {
    location: { pathname: "/" },
    push: (...args: unknown[]) => {
      pushed.push(args);
      base.location = { pathname: String(args[0]) };
    },
    replace: (...args: unknown[]) => {
      replaced.push(args);
    },
    go: vi.fn(),
    listen: vi.fn((_listener: () => void) => () => {}),
  };
  return { base, pushed, replaced };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("holdHistory", () => {
  const disposers: Array<() => void> = [];
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    disposers.splice(0).forEach((d) => d());
    vi.useRealTimers();
  });

  it("pushes synchronously when the target needs nothing", () => {
    const { base, pushed } = fakeHistory();
    const held = holdHistory(base);
    held.push("/models" as never);
    expect(pushed).toEqual([["/models"]]);
  });

  it("keeps the old screen until the prefetch lands", async () => {
    const work = deferred();
    disposers.push(registerRoutePrefetcher((p) => (p === "/skills" ? work.promise : null)));
    const { base, pushed } = fakeHistory();
    const held = holdHistory(base);
    held.push("/skills" as never, { s: 1 } as never);
    expect(pushed).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(pushed).toEqual([]);
    work.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(pushed).toEqual([["/skills", { s: 1 }]]);
    await vi.advanceTimersByTimeAsync(ROUTE_HOLD_MS);
    expect(pushed).toHaveLength(1);
  });

  it("switches after the hold timeout when the prefetch is slow", async () => {
    disposers.push(registerRoutePrefetcher(() => new Promise(() => {})));
    const { base, pushed } = fakeHistory();
    const held = holdHistory(base);
    held.push("/tasks/a" as never);
    await vi.advanceTimersByTimeAsync(ROUTE_HOLD_MS - 1);
    expect(pushed).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(pushed).toEqual([["/tasks/a"]]);
  });

  it("drops a held press superseded by a later one", async () => {
    const slow = deferred();
    disposers.push(registerRoutePrefetcher((p) => (p === "/tasks/a" ? slow.promise : null)));
    const { base, pushed } = fakeHistory();
    const held = holdHistory(base);
    held.push("/tasks/a" as never);
    held.push("/tasks/b" as never);
    slow.resolve();
    await vi.advanceTimersByTimeAsync(ROUTE_HOLD_MS * 2);
    expect(pushed).toEqual([["/tasks/b"]]);
  });

  it("lets go() cancel a pending push but not replace()", async () => {
    disposers.push(registerRoutePrefetcher(() => new Promise(() => {})));
    const { base, pushed, replaced } = fakeHistory();
    const held = holdHistory(base);
    held.push("/tasks/a" as never);
    held.replace("/?tab=x" as never);
    expect(replaced).toEqual([["/?tab=x"]]);
    await vi.advanceTimersByTimeAsync(ROUTE_HOLD_MS);
    expect(pushed).toEqual([["/tasks/a"]]);
    held.push("/tasks/b" as never);
    held.go(-1);
    await vi.advanceTimersByTimeAsync(ROUTE_HOLD_MS * 2);
    expect(pushed).toEqual([["/tasks/a"]]);
    expect(base.go).toHaveBeenCalledWith(-1);
  });

  it("never holds a push to the current pathname and ignores broken prefetchers", () => {
    disposers.push(registerRoutePrefetcher(() => new Promise(() => {})));
    disposers.push(
      registerRoutePrefetcher(() => {
        throw new Error("boom");
      }),
    );
    const { base, pushed } = fakeHistory();
    base.location = { pathname: "/skills" };
    const held = holdHistory(base, { currentPathname: () => base.location.pathname });
    held.push("/skills?tab=user" as never);
    expect(pushed).toEqual([["/skills?tab=user"]]);
  });

  it("commits at once inside pushWithoutHold and supersedes a held push", async () => {
    const prefetcher = vi.fn(() => new Promise(() => {}));
    disposers.push(registerRoutePrefetcher(prefetcher));
    const { base, pushed } = fakeHistory();
    const held = holdHistory(base);
    held.push("/tasks/a" as never);
    expect(prefetcher).toHaveBeenCalledTimes(1);
    pushWithoutHold(() => held.push("/tasks/b" as never));
    expect(prefetcher).toHaveBeenCalledTimes(1);
    expect(pushed).toEqual([["/tasks/b"]]);
    await vi.advanceTimersByTimeAsync(ROUTE_HOLD_MS * 2);
    expect(pushed).toEqual([["/tasks/b"]]);
    held.push("/tasks/c" as never);
    expect(prefetcher).toHaveBeenCalledTimes(2);
  });

  it("inherits the rest of the history API", () => {
    const { base } = fakeHistory();
    const held = holdHistory(base);
    held.listen(() => {});
    expect(base.listen).toHaveBeenCalled();
    base.location = { pathname: "/x" };
    expect(held.location.pathname).toBe("/x");
  });
});

describe("holdFor", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("resolves at once without work, on completion, or at the cap", async () => {
    const done = vi.fn();
    void holdFor(null).then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(1);

    const slow = vi.fn();
    void holdFor(new Promise(() => {}), 300).then(slow);
    await vi.advanceTimersByTimeAsync(299);
    expect(slow).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(slow).toHaveBeenCalledTimes(1);

    const fast = vi.fn();
    void holdFor(Promise.reject(new Error("x")), 300).then(fast);
    await vi.advanceTimersByTimeAsync(0);
    expect(fast).toHaveBeenCalledTimes(1);
  });
});

describe("pathnameOf", () => {
  it("strips search and hash and reads location objects", () => {
    expect(pathnameOf("/a/b?x=1#y")).toBe("/a/b");
    expect(pathnameOf({ pathname: "/c", search: "?q" })).toBe("/c");
    expect(pathnameOf(undefined)).toBe("");
  });
});
