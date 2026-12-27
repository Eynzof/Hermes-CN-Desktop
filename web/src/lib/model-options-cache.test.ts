import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearCachedModelOptionsValues,
  getCachedModelOptions,
  hasModelOptionsFallbackWarning,
  invalidateModelOptionsCache,
  MODEL_OPTIONS_CACHE_TTL_MS,
  MODEL_OPTIONS_FALLBACK_TTL_MS,
  subscribeModelOptionsInvalidation,
} from "./model-options-cache";

function setRuntime(input: Partial<NonNullable<Window["__HERMES_RUNTIME__"]>> = {}) {
  (globalThis as any).window = (globalThis as any).window ?? {};
  window.__HERMES_RUNTIME__ = {
    connectionMode: "managed",
    apiBaseUrl: "http://127.0.0.1:9120",
    currentProfile: "default",
    ...input,
  };
}

describe("model options cache", () => {
  beforeEach(() => {
    invalidateModelOptionsCache();
    setRuntime();
  });

  it("deduplicates concurrent loads and returns fresh cached values", async () => {
    let calls = 0;
    let now = 1000;
    const loader = async () => {
      calls += 1;
      return { providers: [{ slug: "local", models: ["m1"] }], model: "m1" };
    };

    const [first, second] = await Promise.all([
      getCachedModelOptions(undefined, loader, () => now),
      getCachedModelOptions(undefined, loader, () => now),
    ]);
    expect(calls).toBe(1);
    expect(first).toBe(second);

    now += MODEL_OPTIONS_CACHE_TTL_MS - 1;
    const cached = await getCachedModelOptions(undefined, loader, () => now);
    expect(cached).toBe(first);
    expect(calls).toBe(1);
  });

  it("invalidates session-scoped entries independently", async () => {
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return { providers: [{ slug: `p${calls}` }] };
    };

    const first = await getCachedModelOptions("s1", loader);
    const second = await getCachedModelOptions("s2", loader);
    expect(first.providers[0]?.slug).toBe("p1");
    expect(second.providers[0]?.slug).toBe("p2");

    invalidateModelOptionsCache("s1");
    const refreshed = await getCachedModelOptions("s1", loader);
    const stillCached = await getCachedModelOptions("s2", loader);
    expect(refreshed.providers[0]?.slug).toBe("p3");
    expect(stillCached).toBe(second);
  });

  it.each(["resolve", "reject"])("ignores a stale %s after a login change", async (outcome) => {
    const signedIn = { providers: [{ slug: "nous", models: ["trial"] }] };
    const signedOut = { providers: [] };
    let settle!: () => void;
    const before = getCachedModelOptions(undefined, () => new Promise((resolve, reject) => {
      settle = () => outcome === "resolve" ? resolve(signedIn) : reject(new Error("disconnected"));
    })).catch(() => undefined);

    invalidateModelOptionsCache();
    await getCachedModelOptions(undefined, async () => signedOut);
    settle();
    expect(await before).toBe(signedOut);
    expect(await getCachedModelOptions(undefined, async () => signedIn)).toBe(signedOut);
  });

  it("isolates entries by connection mode and backend URL", async () => {
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return { providers: [{ slug: `backend-${calls}` }] };
    };

    const managed = await getCachedModelOptions(undefined, loader);
    setRuntime({
      connectionMode: "local",
      apiBaseUrl: "http://127.0.0.1:9119",
      dashboardApiBaseUrl: "http://127.0.0.1:9119",
    });
    const local = await getCachedModelOptions(undefined, loader);
    setRuntime({ connectionMode: "managed", apiBaseUrl: "http://127.0.0.1:9120" });
    const managedAgain = await getCachedModelOptions(undefined, loader);

    expect(managed.providers[0]?.slug).toBe("backend-1");
    expect(local.providers[0]?.slug).toBe("backend-2");
    expect(managedAgain).toBe(managed);
  });

  it("detects non-empty provider warnings safely", () => {
    expect(hasModelOptionsFallbackWarning({
      providers: [{ slug: "openai-codex", warning: "Live model discovery is unavailable; showing bundled fallback models." }],
    })).toBe(true);
    expect(hasModelOptionsFallbackWarning({
      providers: [{ slug: "openai-codex", warning: "   " }],
    })).toBe(false);
    expect(hasModelOptionsFallbackWarning({
      providers: [{ slug: "openai-codex" }],
    })).toBe(false);
    expect(hasModelOptionsFallbackWarning(null)).toBe(false);
  });

  it("expires fallback snapshots after MODEL_OPTIONS_FALLBACK_TTL_MS while keeping live snapshots for 5m", async () => {
    let now = 10_000;
    let calls = 0;
    const fallback = {
      providers: [
        {
          slug: "openai-codex",
          models: ["gpt-5.4"],
          warning: "Live model discovery is unavailable; showing bundled fallback models.",
        },
      ],
    };
    const live = {
      providers: [
        {
          slug: "openai-codex",
          models: ["gpt-6.3-astra", "gpt-5.4"],
        },
      ],
    };
    const loader = async () => {
      calls += 1;
      return calls === 1 ? fallback : live;
    };

    const first = await getCachedModelOptions(undefined, loader, () => now);
    expect(first).toBe(fallback);
    expect(calls).toBe(1);

    now += MODEL_OPTIONS_FALLBACK_TTL_MS - 1;
    const stillFallback = await getCachedModelOptions(undefined, loader, () => now);
    expect(stillFallback).toBe(fallback);
    expect(calls).toBe(1);

    now += 1;
    const refreshed = await getCachedModelOptions(undefined, loader, () => now);
    expect(refreshed).toBe(live);
    expect(calls).toBe(2);

    now += MODEL_OPTIONS_CACHE_TTL_MS - 1;
    const stillLive = await getCachedModelOptions(undefined, loader, () => now);
    expect(stillLive).toBe(live);
    expect(calls).toBe(2);
  });

  it("clears cached values without notifying invalidation listeners", async () => {
    let calls = 0;
    const listener = vi.fn();
    const unsub = subscribeModelOptionsInvalidation(listener);
    try {
      const loader = async () => {
        calls += 1;
        return { providers: [{ slug: `v${calls}` }] };
      };
      const first = await getCachedModelOptions(undefined, loader);
      expect(first.providers[0]?.slug).toBe("v1");

      clearCachedModelOptionsValues();
      expect(listener).not.toHaveBeenCalled();

      const second = await getCachedModelOptions(undefined, loader);
      expect(second.providers[0]?.slug).toBe("v2");
      expect(calls).toBe(2);
    } finally {
      unsub();
    }
  });
});
