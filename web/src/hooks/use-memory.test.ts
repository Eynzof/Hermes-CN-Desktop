import { beforeEach, describe, expect, it, vi } from "vitest";
import { putJSON } from "@/lib/transport";
import { MemoryProvidersResponse } from "@hermes/protocol";
import {
  DEFAULT_MEMORY_CHAR_LIMIT,
  DEFAULT_USER_CHAR_LIMIT,
  memoryCharLimitConfigPayload,
  memoryCharLimitsConfigPayload,
  memoryProviderConfigPayload,
  memoryProviderConfigQueryKey,
  memoryProviderStatusQueryKey,
  saveMemoryCharLimit,
  saveMemoryCharLimits,
  saveMemoryProviderConfig,
  setMemoryProvider,
  toMemoryProvidersState,
} from "./use-memory";

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  raceAbort: vi.fn(),
}));

const mockPutJSON = vi.mocked(putJSON);

describe("memory provider hooks contract", () => {
  beforeEach(() => {
    mockPutJSON.mockReset();
    mockPutJSON.mockResolvedValue({ ok: true, active: "" });
  });

  it("exposes all Core-reported providers dynamically including wander_memory_core", () => {
    const response = MemoryProvidersResponse.parse({
      active: "wander_memory_core",
      providers: [
        { name: "wander_memory_core", description: "个人记忆星图", available: true, configured: true },
        { name: "openviking", description: "OpenViking", available: true, configured: true },
        { name: "hindsight", description: "Hindsight", available: false, configured: true },
      ],
      builtin_files: {},
    });

    const result = toMemoryProvidersState(response);

    expect(result.active).toBe("wander_memory_core");
    expect(result.options.map((provider) => provider.name)).toEqual([
      "wander_memory_core",
      "openviking",
      "hindsight",
    ]);
    expect(result.options[0].available).toBe(true);
    expect(result.options[1].configured).toBe(true);
    expect(result.options[2].available).toBe(false);
  });

  it("keeps both supported cards visible against an older partial Core response", () => {
    const result = toMemoryProvidersState(MemoryProvidersResponse.parse({
      active: "",
      providers: [{ name: "openviking", available: true }],
    }));

    expect(result.options.map((provider) => provider.name)).toEqual(["openviking", "hindsight"]);
    expect(result.options[1].available).toBe(false);
  });

  it("saves provider config with activate false", async () => {
    const values = { endpoint: "http://127.0.0.1:1933", agent: "hermes" };

    await saveMemoryProviderConfig("openviking", values);

    expect(memoryProviderConfigPayload(values)).toEqual({ values, activate: false });
    expect(mockPutJSON).toHaveBeenCalledWith(
      "/api/memory/providers/openviking/config",
      { values, activate: false },
      expect.anything(),
    );
  });

  it("scopes config and status query keys by profile", () => {
    expect(memoryProviderConfigQueryKey("default", "openviking"))
      .not.toEqual(memoryProviderConfigQueryKey("work", "openviking"));
    expect(memoryProviderStatusQueryKey("default", "hindsight"))
      .not.toEqual(memoryProviderStatusQueryKey("work", "hindsight"));
  });

  it("saves the built-in memory limit through the shared config endpoint", async () => {
    await saveMemoryCharLimit(6400);

    expect(memoryCharLimitConfigPayload(6400)).toEqual({
      config: { memory: { memory_char_limit: 6400 } },
    });
    expect(mockPutJSON).toHaveBeenCalledWith(
      "/api/config",
      { config: { memory: { memory_char_limit: 6400 } } },
      expect.anything(),
    );
  });

  it("rejects non-positive and >8000 limits to match Core config_env.py (1..=8000)", () => {
    expect(() => memoryCharLimitConfigPayload(0)).toThrow();
    expect(() => memoryCharLimitConfigPayload(-1)).toThrow();
    expect(() => memoryCharLimitConfigPayload(2200.5)).toThrow();
    expect(() => memoryCharLimitConfigPayload(8001)).toThrow();
    expect(memoryCharLimitConfigPayload(8000)).toEqual({
      config: { memory: { memory_char_limit: 8000 } },
    });
  });

  it("validates and saves both memory_char_limit and user_char_limit with Core defaults 2200 / 1375 (T2-6)", async () => {
    expect(DEFAULT_MEMORY_CHAR_LIMIT).toBe(2200);
    expect(DEFAULT_USER_CHAR_LIMIT).toBe(1375);

    expect(memoryCharLimitsConfigPayload({ memoryCharLimit: 3200, userCharLimit: 1800 })).toEqual({
      config: { memory: { memory_char_limit: 3200, user_char_limit: 1800 } },
    });
    expect(() => memoryCharLimitsConfigPayload({ memoryCharLimit: 0, userCharLimit: 1375 })).toThrow();
    expect(() => memoryCharLimitsConfigPayload({ memoryCharLimit: 2200, userCharLimit: -5 })).toThrow();
    expect(() => memoryCharLimitsConfigPayload({ memoryCharLimit: 2200, userCharLimit: 100.5 })).toThrow();
    expect(() => memoryCharLimitsConfigPayload({ memoryCharLimit: 100001, userCharLimit: 1375 })).toThrow();

    await saveMemoryCharLimits({ memoryCharLimit: 3000, userCharLimit: 1500 }, "work");
    expect(mockPutJSON).toHaveBeenCalledWith(
      "/api/config?profile=work",
      { config: { memory: { memory_char_limit: 3000, user_char_limit: 1500 } } },
      expect.anything(),
    );
  });

  it("enforces Core 8000 upper bound on memory_char_limit and supports dirty-only partial patches (P1-3)", () => {
    expect(() => memoryCharLimitConfigPayload(8000)).not.toThrow();
    expect(() => memoryCharLimitConfigPayload(8001)).toThrow();
    expect(() => memoryCharLimitsConfigPayload({ memoryCharLimit: 8001, userCharLimit: 1375 })).toThrow();
    // Dirty-only user_char_limit patch must omit memory_char_limit completely.
    expect(memoryCharLimitsConfigPayload({ userCharLimit: 2000 })).toEqual({
      config: { memory: { user_char_limit: 2000 } },
    });
    // Dirty-only memory_char_limit patch must omit user_char_limit completely.
    expect(memoryCharLimitsConfigPayload({ memoryCharLimit: 4444 })).toEqual({
      config: { memory: { memory_char_limit: 4444 } },
    });
    // Empty patch must throw.
    expect(() => memoryCharLimitsConfigPayload({})).toThrow();
  });

  it("sends PUT /api/memory/provider with explicit captured profile query (P0-2)", async () => {
    await setMemoryProvider("", "alpha");
    expect(mockPutJSON).toHaveBeenCalledWith(
      "/api/memory/provider?profile=alpha",
      { provider: "" },
      expect.anything(),
    );
  });
});
