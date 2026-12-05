// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const fetchJSON = vi.hoisted(() => vi.fn(async (url: string) => ({
  file: new URLSearchParams(url.split("?")[1]).get("file"),
  lines: ["one", "two"],
})));
vi.mock("./transport", () => ({ fetchJSON }));
vi.mock("./runtime", () => ({ runtime: { isBackendReady: () => true } }));
vi.mock("./gateway-client", () => ({ getGatewayClient: () => ({ onAny: () => () => {} }) }));

import { setNativeWindowHidden, __resetAppVisibilityForTests } from "./app-visibility";
import { debugBus } from "./debug-bus";
import { retainBackendLogTail } from "./debug-install";

afterEach(() => {
  vi.useRealTimers();
  __resetAppVisibilityForTests();
  fetchJSON.mockClear();
});

describe("backend log tail", () => {
  it("reads backend logs only while a Debug view holds it, and not while hidden", async () => {
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchJSON).not.toHaveBeenCalled();

    const release = retainBackendLogTail();
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetchJSON).toHaveBeenCalledTimes(3);
    // The first read after opening shows the recent tail.
    expect(debugBus.snapshot().some((e) => e.type === "backend" && e.summary.includes("two"))).toBe(true);

    setNativeWindowHidden(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchJSON).toHaveBeenCalledTimes(3);
    setNativeWindowHidden(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchJSON).toHaveBeenCalledTimes(6);

    release();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchJSON).toHaveBeenCalledTimes(6);
  });
});
