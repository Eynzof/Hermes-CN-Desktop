import { describe, expect, it } from "vitest";
import { normalizeModelName, registerRemoteTelemetryProviderIds, telemetryLocale, telemetryProvider } from "./telemetry-dimensions";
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
    ["gpt-5-847263519", "gpt"],
    ["gpt-10.23.45.67", "gpt"],
    ["vendor/gpt-Project-Acme-20261101", "gpt"],
    ["vendor/gpt-10.23.45.67:latest", "gpt"],
    ["qwen3-847263519", "qwen"],
    ["claude-sonnet-4-847263519-thinking", "claude"],
    ["gemini-4-neon-1234", "gemini"],
    ["gpt-5-pro-mini-flash", "gpt"],
    ["qwen3-coder-next", "qwen3-coder-next"],
    ["[标签]vendor/QWEN3-CODER-NEXT-20261101:latest", "qwen3-coder-next"],
    ["gpt-6.2-sol", "gpt-6.2-sol"],
    ["moonshotai/kimi-k2.5", "kimi-k2.5"],
    ["claude-haiku-4-5-20251001", "claude-haiku-4-5"],
    ["claude-3-5-client-foo:latest", "claude"],
    ["deepseek-private-01", "deepseek"],
    ["qwen3-my-internal", "qwen"],
    ["qwen-2.5-72b-instruct", "qwen"],
    ["mimo-v2.6-pro-ultraspeed", "mimo-v2.6-pro-ultraspeed"],
    ["gemini-4-neon", "gemini-4-neon"],
    ["gpt-6.3-astra", "gpt-6.3-astra"],
    ["gpt-5.2-company-" + "3".repeat(100), "gpt"],
    ["openai/gpt-4o", "gpt-4o"],
    ["gpt-4o-2024-08-06", "gpt-4o"],
    ["[官转]claude-3-5-sonnet", "claude-3-5-sonnet"],
    ["claude-sonnet-4-5-20250929-thinking", "claude-sonnet-4-5-20250929-thinking"],
    ["Claude-Opus-5-5", "claude-opus-5-5"],
    ["qwen3-coder:latest", "qwen3-coder"],
    ["my-company-secret-model", "other"],
    ["项目内部模型", "other"],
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
  it("distinguishes missing output from measured zero in gateway counters", () => {
    const usage = { total: 110, input: 20, cache_read: 70, cache_write: 10 };
    expect(turnUsageFromCore(usage)?.output).toBe(10);
    expect(turnUsageFromCore({ ...usage, output: 0 })?.output).toBe(0);
    expect(turnUsageFromCore({ ...usage, total: undefined, output: 1 })?.total).toBe(101);
  });
  it("reads core turn_usage with provider", () => {
    expect(turnUsageFromCore({ input: 3, output: 2, calls: 1, provider: "zai" }))
      .toMatchObject({ input: 3, output: 2, total: 5, calls: 1, provider: "zai", scope: "core" });
    expect(turnUsageFromCore(undefined)).toBeNull();
  });
});

it("registers only explicit public provider slugs and can replace the registry", () => {
  expect(telemetryProvider("agentkey")).toBe("agentkey");
  registerRemoteTelemetryProviderIds(["safe-partner", "custom:acme", "My-Org", "x/y", "a".repeat(49)]);
  try {
    expect(telemetryProvider("safe-partner")).toBe("safe-partner");
    expect(telemetryProvider("custom:safe-partner")).toBe("safe-partner");
    expect(telemetryProvider("custom:acme")).toBe("custom");
    for (const raw of ["my-org", "x/y", "a".repeat(49)]) expect(telemetryProvider(raw)).toBe("other");
  } finally {
    registerRemoteTelemetryProviderIds([]);
  }
  expect(telemetryProvider("safe-partner")).toBe("other");
});

it("bounds signed provider registration to 200 entries", () => {
  registerRemoteTelemetryProviderIds(Array.from({ length: 201 }, (_, i) => "partner-" + i));
  try {
    expect(telemetryProvider("partner-199")).toBe("partner-199");
    expect(telemetryProvider("partner-200")).toBe("other");
    expect(telemetryProvider("custom:partner-200")).toBe("custom");
  } finally {
    registerRemoteTelemetryProviderIds([]);
  }
});
