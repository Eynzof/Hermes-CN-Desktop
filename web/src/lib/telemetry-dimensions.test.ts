import { describe, expect, it } from "vitest";
import { normalizeModelName, telemetryLocale, telemetryProvider } from "./telemetry-dimensions";
import { diffSessionUsage, turnUsageFromCore } from "./turn-usage";

describe("telemetryProvider", () => {
  it("keeps catalog and core ids, folds user-named custom providers", () => {
    expect(telemetryProvider("deepseek")).toBe("deepseek");
    expect(telemetryProvider("openrouter")).toBe("openrouter");
    expect(telemetryProvider("custom:stepfun")).toBe("stepfun");
    expect(telemetryProvider("custom:张三的中转")).toBe("custom");
    expect(telemetryProvider("weird-provider")).toBe("other");
    expect(telemetryProvider("")).toBe("unknown");
  });
});

describe("normalizeModelName", () => {
  it.each([
    ["openai/gpt-4o", "gpt-4o"],
    ["gpt-4o-2024-08-06", "gpt-4o"],
    ["[官转]claude-3-5-sonnet", "claude-3-5-sonnet"],
    ["claude-sonnet-4-5-20250929-thinking", "claude-sonnet-4-5-20250929-thinking"],
    ["Claude-Opus-5-5", "claude-opus-5-5"],
    ["qwen3-coder:latest", "qwen3-coder"],
    ["my-company-secret-model", "other"],
    ["", "unknown"],
  ])("%s → %s", (raw, expected) => {
    expect(normalizeModelName(raw)).toBe(expected);
  });
});

describe("telemetryLocale", () => {
  it("keeps only language and region", () => {
    expect(telemetryLocale("zh-CN")).toBe("zh-CN");
    expect(telemetryLocale("zh-Hans-CN")).toBe("zh");
    expect(telemetryLocale("en_us")).toBe("en-US");
    expect(telemetryLocale(undefined)).toBe("unknown");
  });
});

describe("turn usage", () => {
  const base = { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, calls: 0 };
  it("diffs against the previous cumulative value", () => {
    expect(diffSessionUsage({ ...base, total: 250, calls: 3 }, { ...base, total: 100, calls: 1 }, false))
      .toMatchObject({ total: 150, calls: 2, scope: "delta" });
  });
  it("takes the current value when counters reset", () => {
    expect(diffSessionUsage({ ...base, total: 40, calls: 1 }, { ...base, total: 300, calls: 2 }, false))
      .toMatchObject({ total: 40, scope: "reset" });
  });
  it("only trusts a missing baseline for a fresh session", () => {
    expect(diffSessionUsage({ ...base, total: 40 }, null, true)).toMatchObject({ total: 40, scope: "first" });
    expect(diffSessionUsage({ ...base, total: 40 }, null, false)).toBeNull();
  });
  it("reads core turn_usage with provider", () => {
    expect(turnUsageFromCore({ input: 3, output: 2, calls: 1, provider: "zai" }))
      .toMatchObject({ input: 3, output: 2, total: 5, calls: 1, provider: "zai", scope: "core" });
    expect(turnUsageFromCore(undefined)).toBeNull();
  });
});
