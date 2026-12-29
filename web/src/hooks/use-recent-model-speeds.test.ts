import { describe, expect, it } from "vitest";
import type { UiTurnStats } from "@/lib/ui-store";
import {
  aggregateRecentModelSpeeds,
  computeMedian,
  formatCompactTokPerSec,
  lookupModelSpeed,
} from "./use-recent-model-speeds";

function makeStat(
  overrides: Partial<UiTurnStats> & { id: string; provider: string; model: string },
): UiTurnStats {
  return {
    sessionId: "s-1",
    tokensOutput: 100,
    durationMs: 2_000,
    ttftMs: 400,
    ...overrides,
  };
}

describe("use-recent-model-speeds aggregation", () => {
  const now = 1_800_000_000_000;
  const hour = 3_600_000;
  const day = 24 * hour;

  it("computes median tok/s & TTFT per (provider, model) over 24h and omits models with < 2 samples in 7d", () => {
    const rows: UiTurnStats[] = [
      // 3 samples in last 24h for openai-codex:gpt-6.3-astra -> tok/s: 40, 60, 120 => median 60; TTFT: 300, 500, 900 => median 500
      makeStat({ id: "1", provider: "openai-codex", model: "gpt-6.3-astra", tokensOutput: 80, durationMs: 2_000, ttftMs: 300, completedAt: now - 2 * hour }),
      makeStat({ id: "2", provider: "openai-codex", model: "gpt-6.3-astra", tokensOutput: 120, durationMs: 2_000, ttftMs: 500, completedAt: now - 4 * hour }),
      makeStat({ id: "3", provider: "openai-codex", model: "gpt-6.3-astra", tokensOutput: 240, durationMs: 2_000, ttftMs: 900, completedAt: now - 6 * hour }),
      // Single noisy sample in 7d -> must NOT be shown
      makeStat({ id: "4", provider: "deepseek", model: "deepseek-chat", tokensOutput: 100, durationMs: 1_000, ttftMs: 200, completedAt: now - 1 * hour }),
      // 2 samples older than 7d -> must be excluded
      makeStat({ id: "5", provider: "anthropic", model: "claude-opus-5-5", tokensOutput: 100, durationMs: 2_000, completedAt: now - 9 * day }),
      makeStat({ id: "6", provider: "anthropic", model: "claude-opus-5-5", tokensOutput: 100, durationMs: 2_000, completedAt: now - 8 * day }),
      // 2 samples in 7d but outside 24h -> falls back to 7d median
      makeStat({ id: "7", provider: "google-ai-ultra", model: "gemini-4-neon", tokensOutput: 50, durationMs: 10_000, ttftMs: 600, completedAt: now - 3 * day }),
      makeStat({ id: "8", provider: "google-ai-ultra", model: "gemini-4-neon", tokensOutput: 70, durationMs: 10_000, ttftMs: 800, completedAt: now - 2 * day }),
    ];

    const map = aggregateRecentModelSpeeds(rows, now);

    const astra = lookupModelSpeed(map, "openai-codex", "gpt-6.3-astra");
    expect(astra).toMatchObject({
      medianTokPerSec: 60,
      medianTtftMs: 500,
      sampleCount: 3,
      samples7d: 3,
      window: "24h",
    });

    expect(lookupModelSpeed(map, "deepseek", "deepseek-chat")).toBeUndefined();
    expect(lookupModelSpeed(map, "anthropic", "claude-opus-5-5")).toBeUndefined();

    const neon = lookupModelSpeed(map, "google-ai-ultra", "gemini-4-neon");
    expect(neon).toMatchObject({
      medianTokPerSec: 6,
      medianTtftMs: 700,
      sampleCount: 2,
      samples7d: 2,
      window: "7d",
    });
  });

  it("formats compact tok/s with 1 decimal under 10 and integer at or above 10", () => {
    expect(formatCompactTokPerSec(6.44)).toBe("6.4 tok/s");
    expect(formatCompactTokPerSec(9.94)).toBe("9.9 tok/s");
    expect(formatCompactTokPerSec(10)).toBe("10 tok/s");
    expect(formatCompactTokPerSec(58.4)).toBe("58 tok/s");
    expect(formatCompactTokPerSec(58.6)).toBe("59 tok/s");
    expect(computeMedian([10, 20, 30, 40])).toBe(25);
  });
});
