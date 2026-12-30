// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "jotai";

const hoisted = vi.hoisted(() => ({
  fetchExternalJSON: vi.fn(),
  getUiTurnStatsWindow: vi.fn(),
}));

vi.mock("./transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./transport")>();
  return {
    ...actual,
    fetchExternalJSON: hoisted.fetchExternalJSON,
  };
});

vi.mock("./ui-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ui-store")>();
  return {
    ...actual,
    getUiTurnStatsWindow: hoisted.getUiTurnStatsWindow,
  };
});

import { queryClient as sharedQueryClient } from "./query-client";
import { telemetryEnabledAtom } from "@/stores/ui";
import {
  __resetUiStoreForTests,
  flushUiStore,
  readUiValue,
  reloadUiStoreForProfile,
  writeUiValue,
  writeUiValueDurable,
} from "./ui-store";
import {
  __resetTelemetryGateForTests,
  TELEMETRY_ENABLED_KEY,
} from "./telemetry-gate";
import {
  __resetTelemetryStoreForTests,
  readGlobalV3State,
  TELEMETRY_LAST_PING_KEY,
  TELEMETRY_MONTHLY_ID_KEY,
  TELEMETRY_OVERSIZE_COOLDOWN_MS,
  TOKEN_USAGE_LAST_REPORTED_KEY,
  USAGE_MIN_ALLOWED_KEY,
} from "./telemetry-store";
import {
  __resetFeatureTelemetryForTests,
  recordFeatureUsed,
  snapshotFeatureTelemetryForReport,
} from "./telemetry-features";
import {
  __resetStabilityTelemetryForTests,
  markSoftwareUpdateCheckRequested,
  observeSoftwareUpdateTransition,
  recordStabilityError,
  snapshotStabilityErrorsForReport,
} from "./telemetry-stability";
import { collectReadOnlyCapabilitySnapshot } from "./telemetry-snapshot";
import {
  flushAllTelemetryBucketsNow,
  isTelemetryEnabled,
  PING_INTERVAL_MS,
  sendFeatureUsageTelemetryIfDue,
  sendStabilityTelemetryIfDue,
  sendTokenUsageTelemetryIfDue,
  setTelemetryEnabledPreference,
  telemetryMonthlyId,
} from "./telemetry";
import { INITIAL_UPDATE_STATE } from "./software-update";

/** Exact mirror of native `src/ui_store.rs:21-34` GLOBAL_TELEMETRY_KEYS allowlist. */
const NATIVE_GLOBAL_KEYS = new Set<string>([
  "hermes.telemetry-enabled",
  "hermes.telemetry-monthly-id",
  "hermes.telemetry-last-ping-at",
  "hermes.telemetry-token-usage-last-reported-at",
  "hermes.telemetry-usage-min-allowed-at",
  "hermes.telemetry-device-id",
  "hermes.hide-community-recommendations",
  "hermes.dismissed-recommendations",
]);

const TURN_DELTA = { scope: "delta" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  hoisted.fetchExternalJSON.mockReset();
  hoisted.fetchExternalJSON.mockResolvedValue({});
  hoisted.getUiTurnStatsWindow.mockReset();
  hoisted.getUiTurnStatsWindow.mockResolvedValue([]);
  __resetUiStoreForTests({});
  __resetTelemetryGateForTests();
  __resetTelemetryStoreForTests();
  __resetFeatureTelemetryForTests();
  __resetStabilityTelemetryForTests();
  sharedQueryClient.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  __resetTelemetryGateForTests();
  __resetTelemetryStoreForTests();
  __resetFeatureTelemetryForTests();
  __resetStabilityTelemetryForTests();
  sharedQueryClient.clear();
});

describe("R3 P1 blockers", () => {
  it("R3 P1-1: opt-out queues durable enabled=false FIRST before any native removals, and stays disabled if flag write fails", async () => {
    const t0 = Date.UTC(2026, 11, 20, 10, 0, 0);
    const ops: Array<{ op: "set" | "remove"; key: string; value?: unknown }> = [];
    const globalPrefs: Record<string, unknown> = {
      [TELEMETRY_ENABLED_KEY]: true,
      [USAGE_MIN_ALLOWED_KEY]: t0,
      [TOKEN_USAGE_LAST_REPORTED_KEY]: t0,
      [TELEMETRY_LAST_PING_KEY]: t0,
      [TELEMETRY_MONTHLY_ID_KEY]: {
        month: "2026-12",
        id: "550e8400-e29b-41d4-a716-446655440000",
        v3: { version: 1, features: { skills: { used: 3, visit: 0, configured: false } } },
      },
    };
    const runtimeObj = { currentProfile: "A", guideState: "completed" as const, backendReady: true };
    let rejectFlagWrite = false;
    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: runtimeObj,
      hermesDesktop: {
        uiStoreSnapshot: vi.fn(async () => ({ profile: runtimeObj.currentProfile, kv: { ...globalPrefs } })),
        uiStoreSetKv: vi.fn(async ({ key, value }: { key: string; value: unknown }) => {
          ops.push({ op: "set", key, value });
          if (rejectFlagWrite && key === TELEMETRY_ENABLED_KEY) {
            throw new Error("disk busy");
          }
          if (NATIVE_GLOBAL_KEYS.has(key)) globalPrefs[key] = value;
          return true;
        }),
        uiStoreRemoveKv: vi.fn(async ({ key }: { key: string }) => {
          ops.push({ op: "remove", key });
          if (NATIVE_GLOBAL_KEYS.has(key)) delete globalPrefs[key];
          return true;
        }),
      },
    });

    await reloadUiStoreForProfile();

    // 1) Normal toggle off: Operation #1 on native queue MUST be set(enabled, false) BEFORE all removes.
    setTelemetryEnabledPreference(false, t0 + 1_000);
    await flushUiStore();
    expect(ops.length).toBeGreaterThan(1);
    expect(ops[0]).toEqual({ op: "set", key: TELEMETRY_ENABLED_KEY, value: false });
    expect(ops.slice(1).every((entry) => entry.op === "remove")).toBe(true);
    expect(globalPrefs[TELEMETRY_ENABLED_KEY]).toBe(false);
    expect(globalPrefs[TELEMETRY_MONTHLY_ID_KEY]).toBeUndefined();

    // 2) If set(enabled, false) fails, NO premature removals run on disk and renderer stays disabled.
    ops.length = 0;
    globalPrefs[TELEMETRY_ENABLED_KEY] = true;
    globalPrefs[TELEMETRY_MONTHLY_ID_KEY] = {
      month: "2026-12",
      id: "550e8400-e29b-41d4-a716-446655440000",
      v3: { version: 1, features: { mcp: { used: 2, visit: 0, configured: false } } },
    };
    await reloadUiStoreForProfile();
    rejectFlagWrite = true;
    setTelemetryEnabledPreference(false, t0 + 2_000);
    await expect(flushUiStore()).rejects.toThrow("disk busy");
    expect(ops).toEqual([{ op: "set", key: TELEMETRY_ENABLED_KEY, value: false }]);
    expect(isTelemetryEnabled()).toBe(false);
    expect(await sendFeatureUsageTelemetryIfDue(t0 + PING_INTERVAL_MS)).toBe(false);
    expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();
  });

  it("R3 P1-2: re-enable aborts and never commits enabled=true when prerequisite cleanup or reset writes fail, then retries cleanly", async () => {
    const t0 = Date.UTC(2026, 11, 20, 10, 0, 0);
    const oldId = "550e8400-e29b-41d4-a716-446655440001";
    const globalPrefs: Record<string, unknown> = {
      [TELEMETRY_ENABLED_KEY]: false,
      [TELEMETRY_MONTHLY_ID_KEY]: {
        month: "2026-12",
        id: oldId,
        v3: {
          version: 1,
          features: { skills: { used: 2, visit: 0, configured: false } },
          stability: [{ category: "turn_error", error_code: "turn_timeout", count: 2 }],
        },
      },
    };
    const runtimeObj = { currentProfile: "A", guideState: "completed" as const, backendReady: true };
    let failMode: "monthly-remove" | "setup-writes" | "none" = "monthly-remove";
    const committedTrueWrites: unknown[] = [];

    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: runtimeObj,
      hermesDesktop: {
        uiStoreSnapshot: vi.fn(async () => ({ profile: runtimeObj.currentProfile, kv: { ...globalPrefs } })),
        uiStoreSetKv: vi.fn(async ({ key, value }: { key: string; value: unknown }) => {
          if (failMode === "setup-writes" && key !== TELEMETRY_ENABLED_KEY) {
            throw new Error(`write failed: ${key}`);
          }
          if (key === TELEMETRY_ENABLED_KEY && value === true) committedTrueWrites.push(value);
          if (NATIVE_GLOBAL_KEYS.has(key)) globalPrefs[key] = value;
          return true;
        }),
        uiStoreRemoveKv: vi.fn(async ({ key }: { key: string }) => {
          if (failMode === "monthly-remove" && key === TELEMETRY_MONTHLY_ID_KEY) {
            throw new Error("remove monthly-id failed");
          }
          if (NATIVE_GLOBAL_KEYS.has(key)) delete globalPrefs[key];
          return true;
        }),
      },
    });

    await reloadUiStoreForProfile();
    // Hydration scrubber also tried to remove monthly-id and failed; clear its error.
    await flushUiStore().catch(() => {});

    const store = createStore();
    const unsub = store.sub(telemetryEnabledAtom, () => {});
    try {
      // Case A: monthly-id removal rejects -> NEVER commits enabled=true, rolls back atom to false.
      store.set(telemetryEnabledAtom, true);
      await expect(flushUiStore()).rejects.toThrow("remove monthly-id failed");
      expect(committedTrueWrites).toEqual([]);
      expect(globalPrefs[TELEMETRY_ENABLED_KEY]).toBe(false);
      expect(isTelemetryEnabled()).toBe(false);
      expect(store.get(telemetryEnabledAtom)).toBe(false);

      // Case B: removals succeed, but floor/cursor/monthly-id setup writes reject -> NEVER commits enabled=true.
      failMode = "setup-writes";
      setTelemetryEnabledPreference(true, t0 + 5_000);
      await expect(flushUiStore()).rejects.toThrow("write failed");
      expect(committedTrueWrites).toEqual([]);
      expect(globalPrefs[TELEMETRY_ENABLED_KEY]).toBe(false);
      expect(isTelemetryEnabled()).toBe(false);

      // Case C: storage recovers -> retry succeeds cleanly with brand-new ID and zero pre-consent counts.
      failMode = "none";
      const tRetry = t0 + 10_000;
      setTelemetryEnabledPreference(true, tRetry);
      await flushUiStore();
      expect(committedTrueWrites).toEqual([true]);
      expect(globalPrefs[TELEMETRY_ENABLED_KEY]).toBe(true);
      expect(isTelemetryEnabled()).toBe(true);
      expect(telemetryMonthlyId(tRetry)).not.toBe(oldId);
      expect(snapshotFeatureTelemetryForReport().items).toEqual([]);
      expect(snapshotStabilityErrorsForReport().errors).toEqual([]);
    } finally {
      unsub();
    }
  });

  it("R3 P1-3: UTC midnight crossing inside awaited persistence records fresh ACK receipt day and blocks same-day resend across all 3 lanes", async () => {
    vi.useFakeTimers();
    const start = Date.UTC(2026, 11, 21, 23, 59, 59, 950);
    const beforeMidnight = Date.UTC(2026, 11, 22, 23, 59, 59, 950);
    vi.setSystemTime(beforeMidnight);

    const globalPrefs: Record<string, unknown> = {
      [USAGE_MIN_ALLOWED_KEY]: start,
      [TOKEN_USAGE_LAST_REPORTED_KEY]: start,
    };
    const gates: Array<ReturnType<typeof deferred<boolean>>> = [];
    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: { currentProfile: "default", guideState: "completed", backendReady: true },
      hermesDesktop: {
        uiStoreSnapshot: vi.fn(async () => ({ profile: "default", kv: { ...globalPrefs } })),
        uiStoreSetKv: vi.fn(({ key, value }: { key: string; value: unknown }) => {
          if (NATIVE_GLOBAL_KEYS.has(key)) globalPrefs[key] = value;
          if (gates.length < 3 && key === TELEMETRY_MONTHLY_ID_KEY) {
            const g = deferred<boolean>();
            gates.push(g);
            return g.promise;
          }
          return Promise.resolve(true);
        }),
        uiStoreRemoveKv: vi.fn(async ({ key }: { key: string }) => {
          if (NATIVE_GLOBAL_KEYS.has(key)) delete globalPrefs[key];
          return true;
        }),
      },
    });

    await reloadUiStoreForProfile();
    recordFeatureUsed("skills");
    recordStabilityError("turn_error", "turn_timeout");
    hoisted.getUiTurnStatsWindow.mockResolvedValue([
      { id: "t1", sessionId: "s1", model: "gpt-5", provider: "openai", tokensTotal: 12, metadata: { turnUsage: TURN_DELTA } },
    ]);

    // Launch all 3 daily sends at 23:59:59.950 UTC; hold native persistence for 200ms across UTC midnight.
    const pToken = sendTokenUsageTelemetryIfDue(beforeMidnight);
    const pFeature = sendFeatureUsageTelemetryIfDue(beforeMidnight);
    const pStability = sendStabilityTelemetryIfDue(beforeMidnight);

    // Release each held persistence gate after advancing clock +200ms -> 00:00:00.150 UTC next day (2026-12-23).
    await vi.waitFor(() => expect(gates.length).toBeGreaterThanOrEqual(1));
    vi.advanceTimersByTime(200);
    for (let i = 0; i < 3; i += 1) {
      await vi.waitFor(() => expect(gates.length).toBeGreaterThan(i));
      gates[i]!.resolve(true);
    }

    expect(await pToken).toBe(true);
    expect(await pFeature).toBe(true);
    expect(await pStability).toBe(true);
    expect(hoisted.fetchExternalJSON).toHaveBeenCalledTimes(3);

    // All three lanes must record receipt day 2026-12-23 (NOT 2026-12-22), while covered cursor stays at beforeMidnight.
    const v3 = readGlobalV3State();
    expect(v3.tokenLastReceiptUtcDay).toBe("2026-12-23");
    expect(v3.featureLastReceiptUtcDay).toBe("2026-12-23");
    expect(v3.stabilityLastReceiptUtcDay).toBe("2026-12-23");
    expect(readUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, 0)).toBe(beforeMidnight);
    expect(v3.featureLastSentAt).toBe(beforeMidnight);
    expect(v3.stabilityLastSentAt).toBe(beforeMidnight);

    // Record Day 2 activity and check at 23:59:59.950 UTC on 2026-12-23 (same UTC receipt day): MUST NOT resend!
    recordFeatureUsed("skills");
    recordFeatureUsed("skills");
    recordStabilityError("turn_error", "turn_timeout");
    recordStabilityError("turn_error", "turn_timeout");
    hoisted.getUiTurnStatsWindow.mockResolvedValue([
      { id: "t2", sessionId: "s2", model: "gpt-5", provider: "openai", tokensTotal: 27, metadata: { turnUsage: TURN_DELTA } },
    ]);
    const sameUtcDayLater = beforeMidnight + PING_INTERVAL_MS;
    vi.setSystemTime(sameUtcDayLater);
    expect(await sendTokenUsageTelemetryIfDue(sameUtcDayLater)).toBe(false);
    expect(await sendFeatureUsageTelemetryIfDue(sameUtcDayLater)).toBe(false);
    expect(await sendStabilityTelemetryIfDue(sameUtcDayLater)).toBe(false);
    expect(hoisted.fetchExternalJSON).toHaveBeenCalledTimes(3);

    // Next UTC day (2026-12-24 00:00:05 UTC): all 3 lanes send Day 2 activity cleanly!
    const nextUtcDay = Date.UTC(2026, 11, 24, 0, 0, 5);
    vi.setSystemTime(nextUtcDay);
    expect(await sendTokenUsageTelemetryIfDue(nextUtcDay)).toBe(true);
    expect(await sendFeatureUsageTelemetryIfDue(nextUtcDay)).toBe(true);
    expect(await sendStabilityTelemetryIfDue(nextUtcDay)).toBe(true);
    expect(hoisted.fetchExternalJSON).toHaveBeenCalledTimes(6);
  });

  it("R3 P1-4: same-generation pending replacement during freeze or removal during 413 compaction aborts with 0 POSTs", async () => {
    const start = Date.UTC(2026, 11, 20, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    const globalPrefs: Record<string, unknown> = {
      [USAGE_MIN_ALLOWED_KEY]: start,
      [TELEMETRY_MONTHLY_ID_KEY]: {
        month: "2026-12",
        id: "550e8400-e29b-41d4-a716-446655440022",
        v3: { version: 1 },
      },
    };
    const pendingSaves: Array<ReturnType<typeof deferred<boolean>>> = [];
    let holdMonthlyWrites = false;
    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: { currentProfile: "default", guideState: "completed", backendReady: true },
      hermesDesktop: {
        uiStoreSnapshot: vi.fn(async () => ({ profile: "default", kv: { ...globalPrefs } })),
        uiStoreSetKv: vi.fn(({ key, value }: { key: string; value: unknown }) => {
          if (NATIVE_GLOBAL_KEYS.has(key)) globalPrefs[key] = value;
          if (holdMonthlyWrites && key === TELEMETRY_MONTHLY_ID_KEY) {
            const g = deferred<boolean>();
            pendingSaves.push(g);
            return g.promise;
          }
          return Promise.resolve(true);
        }),
        uiStoreRemoveKv: vi.fn(async () => true),
      },
    });

    try {
      await reloadUiStoreForProfile();
      recordFeatureUsed("skills");
      recordStabilityError("turn_error", "turn_timeout");

      // 1) Start feature freeze (Save A held). Replace cache with unpersisted pre-consent Batch B (count 55, Save B held).
      holdMonthlyWrites = true;
      const featureSend = sendFeatureUsageTelemetryIfDue(end);
      await vi.waitFor(() => expect(pendingSaves.length).toBe(1));
      const currentMonthly = readUiValue<Record<string, unknown>>(TELEMETRY_MONTHLY_ID_KEY, {});
      writeUiValue(TELEMETRY_MONTHLY_ID_KEY, {
        ...currentMonthly,
        v3: {
          ...(currentMonthly.v3 as Record<string, unknown>),
          featurePending: {
            batchId: "injected-b",
            periodStartMs: start - PING_INTERVAL_MS,
            periodEndMs: start - 1,
            items: [{ feature_id: "skills", feature_group: "extensions", used_count: 55, visit_count: 0, configured: false }],
          },
        },
      });
      // Resolve Save A ONLY; Save B stays held. Caller MUST abort without posting B!
      pendingSaves[0]!.resolve(true);
      expect(await featureSend).toBe(false);
      expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();

      // Release Save B so queue clears, then test identical replacement on stability lane.
      holdMonthlyWrites = false;
      pendingSaves.forEach((g) => g.resolve(true));
      await flushUiStore();
      pendingSaves.length = 0;

      holdMonthlyWrites = true;
      const stabilitySend = sendStabilityTelemetryIfDue(end);
      await vi.waitFor(() => expect(pendingSaves.length).toBe(1));
      const m2 = readUiValue<Record<string, unknown>>(TELEMETRY_MONTHLY_ID_KEY, {});
      writeUiValue(TELEMETRY_MONTHLY_ID_KEY, {
        ...m2,
        v3: {
          ...(m2.v3 as Record<string, unknown>),
          stabilityPending: {
            batchId: "injected-stab-b",
            periodStartMs: start - PING_INTERVAL_MS,
            periodEndMs: start - 1,
            errors: [{ category: "turn_error", error_code: "turn_timeout", count: 55 }],
          },
        },
      });
      pendingSaves[0]!.resolve(true);
      expect(await stabilitySend).toBe(false);
      expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();
      holdMonthlyWrites = false;
      pendingSaves.forEach((g) => g.resolve(true));
      await flushUiStore();
      pendingSaves.length = 0;

      // 2) 413 compaction path: removing pending batch while compacted save is held aborts with 0 POSTs.
      const retryAt = end + TELEMETRY_OVERSIZE_COOLDOWN_MS + 1_000;
      writeUiValue(TELEMETRY_MONTHLY_ID_KEY, {
        month: "2026-12",
        id: "550e8400-e29b-41d4-a716-446655440022",
        v3: {
          version: 1,
          featurePending: {
            batchId: "big-f",
            periodStartMs: start,
            periodEndMs: end,
            items: [
              { feature_id: "skills", feature_group: "extensions", used_count: 4, visit_count: 0, configured: false },
              { feature_id: "mcp", feature_group: "extensions", used_count: 2, visit_count: 0, configured: false },
            ],
          },
          featureRetry: { failures: 1, nextRetryAt: end + TELEMETRY_OVERSIZE_COOLDOWN_MS, oversizeHash: "abcd1234" },
        },
      });
      await flushUiStore();

      holdMonthlyWrites = true;
      const compactSend = sendFeatureUsageTelemetryIfDue(retryAt);
      await vi.waitFor(() => expect(pendingSaves.length).toBe(1));
      // Remove featurePending while compaction save is still in flight.
      const m3 = readUiValue<Record<string, unknown>>(TELEMETRY_MONTHLY_ID_KEY, {});
      const { featurePending: _removed, ...restV3 } = m3.v3 as Record<string, unknown>;
      writeUiValue(TELEMETRY_MONTHLY_ID_KEY, { ...m3, v3: restV3 });
      pendingSaves[0]!.resolve(true);
      expect(await compactSend).toBe(false);
      expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();

      // Same 413 compaction removal guard on stability and token lanes.
      holdMonthlyWrites = false;
      pendingSaves.forEach((g) => g.resolve(true));
      await flushUiStore();
      pendingSaves.length = 0;

      writeUiValue(TELEMETRY_MONTHLY_ID_KEY, {
        month: "2026-12",
        id: "550e8400-e29b-41d4-a716-446655440022",
        v3: {
          version: 1,
          stabilityPending: {
            batchId: "big-s",
            periodStartMs: start,
            periodEndMs: end,
            errors: [
              { category: "turn_error", error_code: "turn_timeout", count: 4 },
              { category: "turn_error", error_code: "turn_rate_limit", count: 2 },
            ],
          },
          stabilityRetry: { failures: 1, nextRetryAt: end + TELEMETRY_OVERSIZE_COOLDOWN_MS, oversizeHash: "aaaa1111" },
          tokenPending: {
            batchId: "big-t",
            periodStartMs: start,
            periodEndMs: end,
            totals: { input_tokens: 10, output_tokens: 10, total_tokens: 20, cache_read_tokens: 0, cache_write_tokens: 0, reasoning_tokens: 0, api_calls: 2, turns: 2, failed_turns: 0 },
            models: [
              { provider: "openai", model: "gpt-5", input_tokens: 5, output_tokens: 5, total_tokens: 10, cache_read_tokens: 0, cache_write_tokens: 0, reasoning_tokens: 0, api_calls: 1, turns: 1, failed_turns: 0 },
              { provider: "anthropic", model: "claude-sonnet-4", input_tokens: 5, output_tokens: 5, total_tokens: 10, cache_read_tokens: 0, cache_write_tokens: 0, reasoning_tokens: 0, api_calls: 1, turns: 1, failed_turns: 0 },
            ],
          },
          tokenRetry: { failures: 1, nextRetryAt: end + TELEMETRY_OVERSIZE_COOLDOWN_MS, oversizeHash: "bbbb2222" },
        },
      });
      await flushUiStore();

      holdMonthlyWrites = true;
      const compactStab = sendStabilityTelemetryIfDue(retryAt);
      await vi.waitFor(() => expect(pendingSaves.length).toBe(1));
      const m4 = readUiValue<Record<string, unknown>>(TELEMETRY_MONTHLY_ID_KEY, {});
      const { stabilityPending: _rmS, ...restS } = m4.v3 as Record<string, unknown>;
      writeUiValue(TELEMETRY_MONTHLY_ID_KEY, { ...m4, v3: restS });
      pendingSaves[0]!.resolve(true);
      expect(await compactStab).toBe(false);
      holdMonthlyWrites = false;
      pendingSaves.forEach((g) => g.resolve(true));
      await flushUiStore();
      pendingSaves.length = 0;

      holdMonthlyWrites = true;
      const compactTok = sendTokenUsageTelemetryIfDue(retryAt);
      await vi.waitFor(() => expect(pendingSaves.length).toBe(1));
      const m5 = readUiValue<Record<string, unknown>>(TELEMETRY_MONTHLY_ID_KEY, {});
      const { tokenPending: _rmT, ...restT } = m5.v3 as Record<string, unknown>;
      writeUiValue(TELEMETRY_MONTHLY_ID_KEY, { ...m5, v3: restT });
      pendingSaves[0]!.resolve(true);
      expect(await compactTok).toBe(false);
      expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();
    } finally {
      holdMonthlyWrites = false;
      pendingSaves.forEach((g) => g.resolve(true));
    }
  });

  it("R3 P1-5: failed freeze preserves unflushed feature/stability deltas across profile reload without loss or double-counting", async () => {
    const start = Date.UTC(2026, 11, 20, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    const globalPrefs: Record<string, unknown> = { [USAGE_MIN_ALLOWED_KEY]: start };
    const runtimeObj = { currentProfile: "A", guideState: "completed" as const, backendReady: true };
    let rejectAllWrites = true;

    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: runtimeObj,
      hermesDesktop: {
        uiStoreSnapshot: vi.fn(async () => ({ profile: runtimeObj.currentProfile, kv: { ...globalPrefs } })),
        uiStoreSetKv: vi.fn(async ({ key, value }: { key: string; value: unknown }) => {
          if (rejectAllWrites) throw new Error("io error");
          if (NATIVE_GLOBAL_KEYS.has(key)) globalPrefs[key] = value;
          return true;
        }),
        uiStoreRemoveKv: vi.fn(async ({ key }: { key: string }) => {
          if (NATIVE_GLOBAL_KEYS.has(key)) delete globalPrefs[key];
          return true;
        }),
      },
    });

    await reloadUiStoreForProfile();
    recordFeatureUsed("skills");
    recordFeatureUsed("skills");
    recordFeatureUsed("skills");
    recordStabilityError("turn_error", "turn_timeout");
    recordStabilityError("turn_error", "turn_timeout");
    recordStabilityError("turn_error", "turn_timeout");

    // First freeze fails on native disk -> 0 POSTs.
    expect(await sendFeatureUsageTelemetryIfDue(end)).toBe(false);
    expect(await sendStabilityTelemetryIfDue(end)).toBe(false);
    expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();

    // Flush + switch profiles while disk still rejects (cache replaced by clean disk snapshot).
    flushAllTelemetryBucketsNow(end);
    runtimeObj.currentProfile = "B";
    await reloadUiStoreForProfile();

    // Disk recovers on Profile B -> all 3 feature uses & 3 stability errors are recovered intact!
    rejectAllWrites = false;
    expect(await sendFeatureUsageTelemetryIfDue(end + 1_000)).toBe(true);
    expect(await sendStabilityTelemetryIfDue(end + 1_000)).toBe(true);
    expect(hoisted.fetchExternalJSON).toHaveBeenCalledTimes(2);
    const featBody = JSON.parse(String(hoisted.fetchExternalJSON.mock.calls[0]![1]?.body));
    const stabBody = JSON.parse(String(hoisted.fetchExternalJSON.mock.calls[1]![1]?.body));
    expect(featBody.features.find((f: { feature_id: string }) => f.feature_id === "skills")?.used_count).toBe(3);
    expect(stabBody.errors.find((e: { error_code: string }) => e.error_code === "turn_timeout")?.count).toBe(3);

    // Verify zero double-counting when a later whole-record write DID land before profile switch.
    hoisted.fetchExternalJSON.mockClear();
    const day2 = end + 2 * PING_INTERVAL_MS;
    recordFeatureUsed("mcp");
    recordFeatureUsed("mcp");
    rejectAllWrites = true;
    expect(await sendFeatureUsageTelemetryIfDue(day2)).toBe(false);
    // Now storage heals BEFORE flush + profile switch so whole record lands with featurePending.
    rejectAllWrites = false;
    flushAllTelemetryBucketsNow(day2);
    runtimeObj.currentProfile = "A";
    await reloadUiStoreForProfile();
    expect(await sendFeatureUsageTelemetryIfDue(day2 + 1_000)).toBe(true);
    const featBody2 = JSON.parse(String(hoisted.fetchExternalJSON.mock.calls[0]![1]?.body));
    expect(featBody2.features.find((f: { feature_id: string }) => f.feature_id === "mcp")?.used_count).toBe(2);
  });
});

describe("R3 P2 hardening", () => {
  it("R3 P2-1: scans active-profile paginated session query keys, deduplicates by id, and isolates other profiles", () => {
    const now = Date.UTC(2026, 11, 28, 12, 0, 0);
    const recentSec = Math.floor((now - 10 * 60_000) / 1000);
    writeUiValue("hermes.active-profile", "default");
    sharedQueryClient.setQueryData(["sessions", "default", 50, 0, "active"], {
      sessions: [
        { id: "feishu-1", source: "feishu", profile: "default", last_active: recentSec },
        { id: "wrong-row-prof", source: "qq", profile: "work", last_active: recentSec },
      ],
    });
    sharedQueryClient.setQueryData(["sessions", "default", 50, 0, "all"], {
      sessions: [{ id: "feishu-1", source: "feishu", profile: "default", last_active: recentSec }],
    });
    sharedQueryClient.setQueryData(["sessions", "work", 50, 0, "active"], {
      sessions: [{ id: "wx-other", source: "weixin", profile: "work", last_active: recentSec }],
    });

    collectReadOnlyCapabilitySnapshot(now);
    const snap = snapshotFeatureTelemetryForReport();
    const byId = new Map(snap.items.map((item) => [item.feature_id, item]));
    expect(byId.get("im_feishu")?.used_count).toBe(1);
    expect(byId.get("im_feishu")?.item_count_bucket).toBe("1");
    expect(byId.has("im_weixin")).toBe(false);
    expect(byId.has("im_qq")).toBe(false);
  });

  it("R3 P2-2: guards localStorage SecurityError on unrelated writes and returns false on unavailable storage", async () => {
    const start = Date.UTC(2026, 11, 20, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    writeUiValue(USAGE_MIN_ALLOWED_KEY, start);
    recordFeatureUsed("skills");
    recordStabilityError("turn_error", "turn_timeout");
    hoisted.getUiTurnStatsWindow.mockResolvedValue([
      { id: "t1", sessionId: "s1", model: "gpt-5", provider: "openai", tokensTotal: 10, metadata: { turnUsage: TURN_DELTA } },
    ]);

    // Capture the real descriptor BEFORE stubbing localStorage so cleanup restores it cleanly.
    const originalDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    try {
      // 1) Missing browser storage backend -> durable write returns false, all 3 sends abort with 0 POSTs.
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: undefined });
      expect(await writeUiValueDurable("probe", 1)).toBe(false);
      expect(await sendTokenUsageTelemetryIfDue(end)).toBe(false);
      expect(await sendFeatureUsageTelemetryIfDue(end)).toBe(false);
      expect(await sendStabilityTelemetryIfDue(end)).toBe(false);
      expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();

      // 2) SecurityError thrown by localStorage getter -> unrelated preference write does NOT throw.
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        get() {
          throw new DOMException("Storage access denied", "SecurityError");
        },
      });
      expect(() => writeUiValue("hermes-theme", "dark")).not.toThrow();
      expect(readUiValue("hermes-theme", "")).toBe("dark");
      expect(await writeUiValueDurable("probe-2", 2)).toBe(false);
    } finally {
      if (originalDesc) Object.defineProperty(globalThis, "localStorage", originalDesc);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }
  });

  it("R3 P2-3: canonical 413 token hash blocks +1s retry, single-row 413 requeues counts, and future restored dates/months do not stick", async () => {
    const start = Date.UTC(2026, 11, 20, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    writeUiValue(USAGE_MIN_ALLOWED_KEY, start);

    // 1) Token 413 cooldown hash is key-order-independent (blocks +1s retry even after hydration key reorder).
    hoisted.getUiTurnStatsWindow.mockResolvedValue([
      { id: "t1", sessionId: "s1", model: "gpt-5", provider: "openai", tokensTotal: 40, metadata: { turnUsage: TURN_DELTA } },
    ]);
    hoisted.fetchExternalJSON.mockRejectedValueOnce(new Error("HTTP 413"));
    expect(await sendTokenUsageTelemetryIfDue(end)).toBe(false);
    expect(hoisted.fetchExternalJSON).toHaveBeenCalledTimes(1);
    expect(await sendTokenUsageTelemetryIfDue(end + 1_000)).toBe(false);
    expect(hoisted.fetchExternalJSON).toHaveBeenCalledTimes(1);

    // 2b) Multi-row 413 compaction requeues omitted rows into live storage (zero dropped counts).
    hoisted.fetchExternalJSON.mockReset();
    hoisted.fetchExternalJSON.mockResolvedValue({});
    const retryAtMulti = end + TELEMETRY_OVERSIZE_COOLDOWN_MS + 1_000;
    writeUiValue(TELEMETRY_MONTHLY_ID_KEY, {
      month: "2026-12",
      id: "550e8400-e29b-41d4-a716-446655440076",
      v3: {
        version: 1,
        featurePending: {
          batchId: "multi-f",
          periodStartMs: start,
          periodEndMs: end,
          items: [
            { feature_id: "skills", feature_group: "extensions", used_count: 8, visit_count: 0, configured: false },
            { feature_id: "mcp", feature_group: "extensions", used_count: 6, visit_count: 0, configured: false },
            { feature_id: "cron", feature_group: "extensions", used_count: 3, visit_count: 0, configured: false },
            { feature_id: "kanban", feature_group: "collab", used_count: 1, visit_count: 0, configured: false },
          ],
        },
        featureRetry: { failures: 1, nextRetryAt: end + TELEMETRY_OVERSIZE_COOLDOWN_MS, oversizeHash: "cccc3333" },
      },
    });
    expect(await sendFeatureUsageTelemetryIfDue(retryAtMulti)).toBe(true);
    const multiBody = JSON.parse(String(hoisted.fetchExternalJSON.mock.calls[0]![1]?.body));
    expect(multiBody.features).toHaveLength(2);
    // Omitted rows (`cron: 3`, `kanban: 1`) must be requeued in live storage!
    const liveAfterCompact = new Map(snapshotFeatureTelemetryForReport().items.map((x) => [x.feature_id, x.used_count]));
    expect(liveAfterCompact.get("cron")).toBe(3);
    expect(liveAfterCompact.get("kanban")).toBe(1);

    // 2c) Single-row feature & stability 413 requeue original counts after cooldown (never silently dropped).
    hoisted.fetchExternalJSON.mockReset();
    hoisted.fetchExternalJSON.mockResolvedValue({});
    const retryAt = end + 2 * TELEMETRY_OVERSIZE_COOLDOWN_MS + 1_000;
    writeUiValue(TELEMETRY_MONTHLY_ID_KEY, {
      month: "2026-12",
      id: "550e8400-e29b-41d4-a716-446655440077",
      v3: {
        version: 1,
        featurePending: {
          batchId: "single-f",
          periodStartMs: start,
          periodEndMs: end,
          items: [{ feature_id: "skills", feature_group: "extensions", used_count: 4, visit_count: 0, configured: false }],
        },
        featureRetry: { failures: 1, nextRetryAt: end + TELEMETRY_OVERSIZE_COOLDOWN_MS, oversizeHash: "aaaa1111" },
        stabilityPending: {
          batchId: "single-s",
          periodStartMs: start,
          periodEndMs: end,
          errors: [{ category: "turn_error", error_code: "turn_timeout", count: 3 }],
        },
        stabilityRetry: { failures: 1, nextRetryAt: end + TELEMETRY_OVERSIZE_COOLDOWN_MS, oversizeHash: "bbbb2222" },
      },
    });
    expect(await sendFeatureUsageTelemetryIfDue(retryAt)).toBe(true);
    expect(await sendStabilityTelemetryIfDue(retryAt)).toBe(true);
    const fBody = JSON.parse(String(hoisted.fetchExternalJSON.mock.calls[0]![1]?.body));
    const sBody = JSON.parse(String(hoisted.fetchExternalJSON.mock.calls[1]![1]?.body));
    expect(fBody.features.find((x: { feature_id: string }) => x.feature_id === "skills")?.used_count).toBe(4);
    expect(sBody.errors.find((x: { error_code: string }) => x.error_code === "turn_timeout")?.count).toBe(3);

    // 3) Restored 2099-12 month rotates immediately and across subsequent months; future 2099 / MAX_SAFE_INTEGER cursors do not block.
    const stuckId = "550e8400-e29b-41d4-a716-446655440099";
    const dec20 = Date.UTC(2026, 11, 20, 10, 0, 0);
    const jan25 = Date.UTC(2027, 0, 25, 10, 0, 0);
    const feb25 = Date.UTC(2027, 1, 25, 10, 0, 0);
    writeUiValue(USAGE_MIN_ALLOWED_KEY, dec20 - PING_INTERVAL_MS);
    writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, Number.MAX_SAFE_INTEGER);
    writeUiValue(TELEMETRY_MONTHLY_ID_KEY, {
      month: "2099-12",
      id: stuckId,
      v3: {
        version: 1,
        featureLastSentAt: Date.UTC(2099, 11, 31),
        stabilityLastSentAt: Date.UTC(2099, 11, 31),
      },
    });
    const decId = telemetryMonthlyId(dec20);
    expect(decId).not.toBe(stuckId);
    const janId = telemetryMonthlyId(jan25);
    expect(janId).not.toBe(decId);
    const febId = telemetryMonthlyId(feb25);
    expect(febId).not.toBe(janId);

    hoisted.fetchExternalJSON.mockClear();
    recordFeatureUsed("mcp");
    recordStabilityError("turn_error", "turn_timeout");
    expect(await sendTokenUsageTelemetryIfDue(dec20)).toBe(true);
    expect(await sendFeatureUsageTelemetryIfDue(dec20)).toBe(true);
    expect(await sendStabilityTelemetryIfDue(dec20)).toBe(true);
    expect(hoisted.fetchExternalJSON).toHaveBeenCalledTimes(3);
  });

  it("R3 P2-4: explicit UI update check keeps ui attribution through repeated checking snapshots with stale runtime until error", () => {
    const staleRuntimeTarget = {
      kind: "runtime" as const,
      currentVersion: "1.0.0",
      version: "1.0.1",
      notes: null,
      publishedAt: null,
      size: null,
    };
    const idleWithStaleRuntime = {
      ...INITIAL_UPDATE_STATE,
      phase: "idle" as const,
      currentComponent: "runtime" as const,
      targets: [staleRuntimeTarget],
    };
    const checkingWithStaleRuntime = {
      ...idleWithStaleRuntime,
      phase: "checking" as const,
    };
    const errorState = {
      ...checkingWithStaleRuntime,
      phase: "error" as const,
      error: { code: "network_error", message: "timeout", detail: "" },
    };

    markSoftwareUpdateCheckRequested("ui");
    expect(observeSoftwareUpdateTransition(idleWithStaleRuntime, checkingWithStaleRuntime, 1_000)).toBeNull();
    // Repeated `checking` snapshot still carrying stale `runtime` MUST NOT split into ui success + runtime failure.
    expect(observeSoftwareUpdateTransition(checkingWithStaleRuntime, checkingWithStaleRuntime, 1_200)).toBeNull();
    const terminal = observeSoftwareUpdateTransition(checkingWithStaleRuntime, errorState, 1_500);
    expect(terminal).toMatchObject({
      component: "ui",
      stage: "check",
      outcome: "failed",
      durationMs: 500,
    });

    // Multi-component download stage still allows same-phase component handoff (runtime -> ui).
    const dlRuntime = { ...INITIAL_UPDATE_STATE, phase: "downloading" as const, currentComponent: "runtime" as const };
    const dlUi = { ...INITIAL_UPDATE_STATE, phase: "downloading" as const, currentComponent: "ui" as const };
    expect(observeSoftwareUpdateTransition(INITIAL_UPDATE_STATE, dlRuntime, 2_000)).toBeNull();
    expect(observeSoftwareUpdateTransition(dlRuntime, dlUi, 2_400)).toMatchObject({
      component: "runtime",
      stage: "download",
      outcome: "success",
      durationMs: 400,
    });
  });
});
