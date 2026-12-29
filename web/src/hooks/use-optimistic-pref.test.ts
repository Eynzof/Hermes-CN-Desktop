// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOptimisticPref } from "./use-optimistic-pref";

afterEach(cleanup);

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useOptimisticPref", () => {
  it("prevents bounce-back during rapid Light -> Dark -> Light toggles with out-of-order responses and stale echoes", async () => {
    const req1 = deferred<void>();
    const req2 = deferred<void>();
    const onCommit = vi.fn((next: string) => (next === "dark" ? req1.promise : req2.promise));
    const onError = vi.fn();

    const { result, rerender } = renderHook(
      ({ value }) => useOptimisticPref({ value, onCommit, onError }),
      { initialProps: { value: "light" } },
    );

    expect(result.current.value).toBe("light");
    expect(result.current.inFlightCount).toBe(0);

    // Rapid toggle 1: Light -> Dark (req1 slow)
    let p1!: Promise<boolean>;
    act(() => {
      p1 = result.current.set("dark");
    });
    expect(result.current.value).toBe("dark");
    expect(result.current.inFlightCount).toBe(1);
    expect(result.current.generation).toBe(1);

    // Rapid toggle 2: Dark -> Light (req2 fast)
    let p2!: Promise<boolean>;
    act(() => {
      p2 = result.current.set("light");
    });
    expect(result.current.value).toBe("light");
    expect(result.current.inFlightCount).toBe(2);
    expect(result.current.generation).toBe(2);

    // Stale server echo from req1 arrives ("dark") while both requests are still in flight:
    // MUST NOT bounce displayed value back to "dark"!
    rerender({ value: "dark" });
    expect(result.current.value).toBe("light");

    // req2 (latest) resolves first.
    await act(async () => {
      req2.resolve();
      await p2;
    });
    expect(result.current.inFlightCount).toBe(1);
    expect(result.current.value).toBe("light");

    // req1 (stale generation) rejects late — MUST NOT revert or report stale error!
    await act(async () => {
      req1.reject(new Error("stale timeout"));
      await p1;
    });
    expect(result.current.inFlightCount).toBe(0);
    expect(result.current.value).toBe("light");
    expect(result.current.error).toBeNull();
    expect(onError).not.toHaveBeenCalled();

    // Server finally echoes "light": override settles cleanly.
    rerender({ value: "light" });
    expect(result.current.value).toBe("light");

    // Subsequent external update from another window ("system") is respected once settled.
    rerender({ value: "system" });
    expect(result.current.value).toBe("system");
  });

  it("reverts to authoritative value and surfaces error when the latest generation fails", async () => {
    const req = deferred<void>();
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useOptimisticPref({
        value: false,
        onCommit: () => req.promise,
        onError,
      }),
    );

    let p!: Promise<boolean>;
    act(() => {
      p = result.current.set(true);
    });
    expect(result.current.value).toBe(true);
    expect(result.current.pending).toBe(true);

    const boom = new Error("save failed");
    await act(async () => {
      req.reject(boom);
      const ok = await p;
      expect(ok).toBe(false);
    });

    expect(result.current.value).toBe(false);
    expect(result.current.pending).toBe(false);
    expect(result.current.error).toBe(boom);
    expect(onError).toHaveBeenCalledWith(boom, true);
  });

  it("ignores delayed intermediate echo after queue drain during rapid light -> dark -> system burst (P1-7)", async () => {
    const reqDark = deferred<void>();
    const reqSystem = deferred<void>();
    const onCommit = vi.fn((next: string) => (next === "dark" ? reqDark.promise : reqSystem.promise));

    const { result, rerender } = renderHook(
      ({ value }) => useOptimisticPref({ value, onCommit, echoWindowMs: 3_000 }),
      { initialProps: { value: "light" } },
    );

    let pDark!: Promise<boolean>;
    let pSystem!: Promise<boolean>;
    act(() => {
      pDark = result.current.set("dark");
      pSystem = result.current.set("system");
    });
    expect(result.current.value).toBe("system");

    // Both HTTP/RPC commits resolve BEFORE server echoes arrive over WS/refetch.
    await act(async () => {
      reqDark.resolve();
      reqSystem.resolve();
      await Promise.all([pDark, pSystem]);
    });
    expect(result.current.inFlightCount).toBe(0);
    expect(result.current.value).toBe("system");

    // Delayed intermediate echo for "dark" arrives AFTER queue drained — MUST NOT bounce back to "dark"!
    rerender({ value: "dark" });
    expect(result.current.value).toBe("system");

    // Final echo "system" arrives — settles cleanly.
    rerender({ value: "system" });
    expect(result.current.value).toBe("system");

    // Subsequent unrelated external change from another window is accepted immediately.
    rerender({ value: "high-contrast" });
    expect(result.current.value).toBe("high-contrast");
  });
});
