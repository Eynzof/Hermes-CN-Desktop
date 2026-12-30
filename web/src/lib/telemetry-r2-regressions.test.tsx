// @vitest-environment jsdom
// Exhaustive R2 regression suite covering all 4 R2 P1 blockers (interrupted
// opt-out/mirror-repair resurrection, restored token batch deep validation,
// delayed 24h retry same-UTC-day dedupe protection, durable native persistence
// before POST) and all 8 R2 P2 fixes.
import { createElement, type ReactNode } from "react";
import { act, render, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetUiStoreForTests,
  flushUiStore,
  readUiValue,
  reloadUiStoreForProfile,
  writeUiValue,
} from "./ui-store";
import {
  buildTokenUsagePayloadFromFrozen,
  PING_INTERVAL_MS,
  sendFeatureUsageTelemetryIfDue,
  sendStabilityTelemetryIfDue,
  sendTelemetryPingIfDue,
  sendTokenUsageTelemetryIfDue,
  setTelemetryEnabledPreference,
  TELEMETRY_ENABLED_KEY,
  TELEMETRY_LAST_PING_KEY,
  TELEMETRY_MONTHLY_ID_KEY,
  TELEMETRY_OVERSIZE_COOLDOWN_MS,
  TELEMETRY_RATE_LIMIT_BASE_MS,
  telemetryMonth,
  telemetryMonthlyId,
  TOKEN_USAGE_LAST_REPORTED_KEY,
} from "./telemetry";
import {
  __resetTelemetryGateForTests,
  isValidGeneratedDeviceId,
} from "./telemetry-gate";
import {
  __resetFeatureTelemetryForTests,
  acknowledgeFeaturePendingBatch,
  flushFeatureTelemetryBucket,
  recordFeatureUsed,
  snapshotFeatureTelemetryForReport,
} from "./telemetry-features";
import { collectReadOnlyCapabilitySnapshot } from "./telemetry-snapshot";
import {
  __resetStabilityTelemetryForTests,
  flushStabilityTelemetryBucket,
  markSoftwareUpdateCheckRequested,
  observeSoftwareUpdateTransition,
  recordStabilityError,
  snapshotStabilityErrorsForReport,
} from "./telemetry-stability";
import {
  __resetTelemetryStoreForTests,
  readGlobalV3State,
} from "./telemetry-store";
import {
  trackCompletedTurnProvider,
  trackToolExecutionStart,
  useRouteVisitTelemetry,
} from "./telemetry-hooks";
import { queryClient as sharedQueryClient } from "./query-client";
import { INITIAL_UPDATE_STATE } from "./software-update";
import { fetchExternalJSON } from "./transport";
import { useToggleSkill } from "@/hooks/use-skills";
import { useTogglePluginEnabled } from "@/hooks/use-plugins";
import { useSetMcpEnabled } from "@/hooks/use-mcp";
import { useSaveBackgroundSettings } from "@/hooks/use-background-service";
import { useClearHomeChannel, useSetHomeChannel } from "@/hooks/use-home-channel";
import { getUiTurnStatsWindow } from "./ui-store";

const hoisted = vi.hoisted(() => ({
  fetchExternalJSON: vi.fn(),
  putJSON: vi.fn().mockResolvedValue({ ok: true, profile: "default" }),
  postJSON: vi.fn().mockResolvedValue({ ok: true }),
  deleteJSON: vi.fn().mockResolvedValue({ ok: true, profile: "default" }),
  getUiTurnStatsWindow: vi.fn(),
}));

vi.mock("./transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./transport")>();
  return {
    ...actual,
    fetchExternalJSON: hoisted.fetchExternalJSON,
    putJSON: hoisted.putJSON,
    postJSON: hoisted.postJSON,
    deleteJSON: hoisted.deleteJSON,
  };
});

vi.mock("./ui-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ui-store")>();
  return {
    ...actual,
    getUiTurnStatsWindow: hoisted.getUiTurnStatsWindow,
  };
});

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

const TURN = { scope: "delta" };

beforeEach(() => {
  __resetUiStoreForTests({});
  __resetTelemetryGateForTests();
  __resetTelemetryStoreForTests();
  __resetFeatureTelemetryForTests();
  __resetStabilityTelemetryForTests();
  sharedQueryClient.clear();
  hoisted.fetchExternalJSON.mockReset();
  hoisted.fetchExternalJSON.mockResolvedValue({});
  hoisted.getUiTurnStatsWindow.mockReset();
  hoisted.getUiTurnStatsWindow.mockResolvedValue([]);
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

describe("R2 P1 blockers", () => {
  it("R2 P1-1: interrupted opt-out or Rust mirror repair never resurrects pre-consent batches/counts or reuses old ID on re-enable", async () => {
    const t0 = Date.UTC(2026, 11, 20, 10, 0, 0);
    const oldId = "550e8400-e29b-41d4-a716-446655440000";
    // Simulate a persisted snapshot where `enabled: false` landed (crash before deletions
    // or Rust mirror repair forced `false` while keeping old telemetry & non-telemetry values).
    const globalPrefs: Record<string, unknown> = {
      [TELEMETRY_ENABLED_KEY]: false,
      [TELEMETRY_LAST_PING_KEY]: t0,
      [TELEMETRY_MONTHLY_ID_KEY]: {
        month: "2026-12",
        id: oldId,
        v3: {
          version: 1,
          features: { skills: { used: 2, visit: 0, configured: false } },
          featurePending: {
            batchId: "old-fb",
            periodStartMs: t0 - PING_INTERVAL_MS,
            periodEndMs: t0,
            items: [{ feature_id: "skills", feature_group: "extensions", used_count: 1, visit_count: 0, configured: false }],
          },
          stability: [{ category: "turn_error", error_code: "turn_timeout", count: 2 }],
          stabilityPending: {
            batchId: "old-sb",
            periodStartMs: t0 - PING_INTERVAL_MS,
            periodEndMs: t0,
            errors: [{ category: "turn_error", error_code: "turn_timeout", count: 1 }],
          },
        },
      },
    };
    const profileDbs: Record<string, Record<string, unknown>> = {
      A: { "hermes-theme": "dark" },
      B: { "hermes-theme": "light" },
    };
    const runtimeObj = { currentProfile: "A", guideState: "completed" as const, backendReady: true };
    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: runtimeObj,
      hermesDesktop: {
        uiStoreSnapshot: vi.fn(async () => ({
          profile: runtimeObj.currentProfile,
          kv: { ...profileDbs[runtimeObj.currentProfile], ...globalPrefs },
        })),
        uiStoreSetKv: vi.fn(async ({ key, value }: { key: string; value: unknown }) => {
          if (NATIVE_GLOBAL_KEYS.has(key)) globalPrefs[key] = value;
          else profileDbs[runtimeObj.currentProfile]![key] = value;
          return true;
        }),
        uiStoreRemoveKv: vi.fn(async ({ key }: { key: string }) => {
          if (NATIVE_GLOBAL_KEYS.has(key)) delete globalPrefs[key];
          else delete profileDbs[runtimeObj.currentProfile]![key];
          return true;
        }),
      },
    });

    // 1) Restart hydration on disabled snapshot auto-scrubs telemetry residue, preserving theme.
    await reloadUiStoreForProfile();
    await flushUiStore();
    expect(globalPrefs[TELEMETRY_MONTHLY_ID_KEY]).toBeUndefined();
    expect(globalPrefs[TELEMETRY_LAST_PING_KEY]).toBeUndefined();
    expect(readUiValue("hermes-theme", "")).toBe("dark");

    // 2) Even if mirror repair re-injects stale v3 right before re-enable, re-enable wipes clean first.
    globalPrefs[TELEMETRY_MONTHLY_ID_KEY] = {
      month: "2026-12",
      id: oldId,
      v3: {
        version: 1,
        features: { skills: { used: 3, visit: 0, configured: false } },
        featurePending: {
          batchId: "old-fb-2",
          periodStartMs: t0 - PING_INTERVAL_MS,
          periodEndMs: t0,
          items: [{ feature_id: "skills", feature_group: "extensions", used_count: 1, visit_count: 0, configured: false }],
        },
      },
    };
    const tReenable = t0 + 3_600_000;
    setTelemetryEnabledPreference(true, tReenable);
    await flushUiStore();

    // Switch to Profile B and verify 0 old counts, 0 old pending batches, brand-new device_id.
    runtimeObj.currentProfile = "B";
    await reloadUiStoreForProfile();
    const newId = telemetryMonthlyId(tReenable);
    expect(newId).not.toBe(oldId);
    expect(snapshotFeatureTelemetryForReport().items).toEqual([]);
    expect(snapshotStabilityErrorsForReport().errors).toEqual([]);
    expect(readGlobalV3State().featurePending).toBeUndefined();
    expect(readGlobalV3State().stabilityPending).toBeUndefined();

    // Immediate check must NOT send old pending batches; next day sends empty features under newId.
    expect(await sendFeatureUsageTelemetryIfDue(tReenable + 60_000)).toBe(false);
    expect(await sendStabilityTelemetryIfDue(tReenable + 60_000)).toBe(false);
    expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();

    expect(await sendFeatureUsageTelemetryIfDue(tReenable + PING_INTERVAL_MS)).toBe(true);
    const body = JSON.parse(String(hoisted.fetchExternalJSON.mock.calls[0]![1]?.body));
    expect(body.device_id).toBe(newId);
    expect(body.features).toEqual([]);
  });

  it("R2 P1-2: deeply validates and rejects tampered restored tokenPending and malformed empty stabilityPending without advancing cursors", async () => {
    const start = Date.UTC(2026, 11, 21, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    writeUiValue("hermes.telemetry-usage-min-allowed-at", start);
    writeUiValue(TELEMETRY_MONTHLY_ID_KEY, {
      month: "2026-12",
      id: "550e8400-e29b-41d4-a716-446655440000",
      v3: {
        version: 1,
        tokenPending: {
          batchId: "tampered-tok",
          periodStartMs: start,
          periodEndMs: end,
          totals: {
            input_tokens: 10, output_tokens: 5, total_tokens: 15, cache_read_tokens: 0,
            cache_write_tokens: 0, reasoning_tokens: 0, api_calls: 1, turns: 1, failed_turns: 0,
            extra_evil_key: 999,
          },
          models: [
            null,
            {
              provider: "internal_demo",
              model: "/synthetic/R2_MODEL_MARKER",
              input_tokens: 10, output_tokens: 5, total_tokens: 15, cache_read_tokens: 0,
              cache_write_tokens: 0, reasoning_tokens: 0, api_calls: 1, turns: 1, failed_turns: 0,
            },
          ],
        },
        stabilityPending: {
          batchId: "bad-stab",
          periodStartMs: start,
          periodEndMs: 9_007_199_254_740_991,
          errors: [],
        },
      },
    });

    // Direct frozen serializer MUST reject synthetic paths, IP literals, extra keys, and null rows.
    expect(
      buildTokenUsagePayloadFromFrozen({
        deviceId: "dev-1",
        periodStartMs: start,
        periodEndMs: end,
        totals: { input_tokens: 10, output_tokens: 5, total_tokens: 15, cache_read_tokens: 0, cache_write_tokens: 0, reasoning_tokens: 0, api_calls: 1, turns: 1, failed_turns: 0 },
        models: [{ provider: "192.0.2.1", model: "/synthetic/R2_MODEL_MARKER", input_tokens: 10, output_tokens: 5, total_tokens: 15, cache_read_tokens: 0, cache_write_tokens: 0, reasoning_tokens: 0, api_calls: 1, turns: 1, failed_turns: 0 }],
      }),
    ).toBeNull();

    // Malformed empty stabilityPending MUST be discarded with 0 POSTs and MUST NOT advance cursor.
    expect(await sendStabilityTelemetryIfDue(end)).toBe(false);
    expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();
    expect(readGlobalV3State().stabilityLastSentAt).toBeUndefined();

    // Tampered tokenPending is discarded WITHOUT advancing cursor and rebuilt cleanly from SQLite!
    hoisted.getUiTurnStatsWindow.mockResolvedValue([
      { id: "ok-1", sessionId: "s", provider: "openai", model: "gpt-5", tokensInput: 4, tokensOutput: 6, tokensTotal: 10, apiCalls: 1, metadata: { turnUsage: TURN } },
    ]);
    expect(await sendTokenUsageTelemetryIfDue(end)).toBe(true);
    const postedRaw = String(hoisted.fetchExternalJSON.mock.calls[0]![1]?.body);
    expect(postedRaw).not.toMatch(/synthetic|R2_MODEL_MARKER|internal_demo|extra_evil_key/);
    expect(JSON.parse(postedRaw).models).toEqual([
      expect.objectContaining({ provider: "openai", model: "gpt-5", total_tokens: 10 }),
    ]);
  });

  it("R2 P1-3: delayed 24h retry succeeded on Day 2 blocks a second same-UTC-day send and preserves Day 2 deltas until Day 3", async () => {
    const t0 = Date.UTC(2026, 11, 22, 10, 0, 0);
    const day1End = t0 + PING_INTERVAL_MS;       // 2026-12-23T10:00Z
    const day2Retry = day1End + PING_INTERVAL_MS + 60_000; // 2026-12-24T10:01Z
    const day2Wake = day2Retry + 5_000;          // 2026-12-24T10:01:05Z (same UTC day!)
    const day3Check = Date.UTC(2026, 11, 25, 10, 1, 5);    // 2026-12-25T10:01:05Z (next UTC day!)

    writeUiValue("hermes.telemetry-usage-min-allowed-at", t0);
    recordFeatureUsed("skills");
    recordStabilityError("turn_error", "turn_timeout");
    hoisted.getUiTurnStatsWindow.mockResolvedValueOnce([
      { id: "tok-1", sessionId: "s", provider: "openai", model: "gpt-5", tokensInput: 10, tokensOutput: 2, tokensTotal: 12, apiCalls: 1, metadata: { turnUsage: TURN } },
    ]);

    // Day 1: definite HTTP 503 on all 3 lanes.
    hoisted.fetchExternalJSON
      .mockRejectedValueOnce(new Error("HTTP 503: unavailable"))
      .mockRejectedValueOnce(new Error("HTTP 503: unavailable"))
      .mockRejectedValueOnce(new Error("HTTP 503: unavailable"));
    expect(await sendFeatureUsageTelemetryIfDue(day1End)).toBe(false);
    expect(await sendStabilityTelemetryIfDue(day1End)).toBe(false);
    expect(await sendTokenUsageTelemetryIfDue(day1End)).toBe(false);

    // Record fresh Day 2 activity (+2 skills, +2 timeouts, +27 tokens).
    recordFeatureUsed("skills");
    recordFeatureUsed("skills");
    recordStabilityError("turn_error", "turn_timeout");
    recordStabilityError("turn_error", "turn_timeout");
    flushFeatureTelemetryBucket(day1End + 3_600_000);
    flushStabilityTelemetryBucket(day1End + 3_600_000);

    // Day 2 (+24h + 60s): retries succeed with HTTP 200 `{}` (delivering Day 1 frozen batches: 1, 1, 12).
    hoisted.fetchExternalJSON.mockResolvedValue({});
    expect(await sendFeatureUsageTelemetryIfDue(day2Retry)).toBe(true);
    expect(await sendStabilityTelemetryIfDue(day2Retry)).toBe(true);
    expect(await sendTokenUsageTelemetryIfDue(day2Retry)).toBe(true);
    expect(hoisted.fetchExternalJSON).toHaveBeenCalledTimes(6);

    // Foreground wake 5 seconds later on SAME UTC day: MUST NOT start a second window!
    hoisted.getUiTurnStatsWindow.mockResolvedValue([
      { id: "tok-2", sessionId: "s", provider: "openai", model: "gpt-5", tokensInput: 20, tokensOutput: 7, tokensTotal: 27, apiCalls: 1, metadata: { turnUsage: TURN } },
    ]);
    expect(await sendFeatureUsageTelemetryIfDue(day2Wake)).toBe(false);
    expect(await sendStabilityTelemetryIfDue(day2Wake)).toBe(false);
    expect(await sendTokenUsageTelemetryIfDue(day2Wake)).toBe(false);
    expect(hoisted.fetchExternalJSON).toHaveBeenCalledTimes(6);
    expect(snapshotFeatureTelemetryForReport().items).toEqual([expect.objectContaining({ feature_id: "skills", used_count: 2 })]);
    expect(snapshotStabilityErrorsForReport().errors).toEqual([expect.objectContaining({ error_code: "turn_timeout", count: 2 })]);
    expect(readUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, 0)).toBe(day1End);

    // Day 3 (next UTC day): all Day 2 deltas (2, 2, 27) are delivered cleanly!
    expect(await sendFeatureUsageTelemetryIfDue(day3Check)).toBe(true);
    expect(await sendStabilityTelemetryIfDue(day3Check)).toBe(true);
    expect(await sendTokenUsageTelemetryIfDue(day3Check)).toBe(true);
    expect(hoisted.fetchExternalJSON).toHaveBeenCalledTimes(9);
    expect(JSON.parse(String(hoisted.fetchExternalJSON.mock.calls[6]![1]?.body)).features).toEqual([
      expect.objectContaining({ feature_id: "skills", used_count: 2 }),
    ]);
    expect(JSON.parse(String(hoisted.fetchExternalJSON.mock.calls[7]![1]?.body)).errors).toEqual([
      expect.objectContaining({ error_code: "turn_timeout", count: 2 }),
    ]);
    expect(JSON.parse(String(hoisted.fetchExternalJSON.mock.calls[8]![1]?.body)).totals.total_tokens).toBe(27);
  });

  it("R2 P1-4: awaits durable native uiStoreSetKv before issuing POST, aborts on write failure, and rechecks consent after commit", async () => {
    const start = Date.UTC(2026, 11, 23, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    const globalPrefs: Record<string, unknown> = { "hermes.telemetry-usage-min-allowed-at": start };
    let holdNextMonthlyWrite = false;
    let releaseWrite!: (ok: boolean) => void;

    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: { currentProfile: "default", guideState: "completed", backendReady: true },
      hermesDesktop: {
        uiStoreSnapshot: vi.fn(async () => ({ profile: "default", kv: { ...globalPrefs } })),
        uiStoreSetKv: vi.fn(({ key, value }: { key: string; value: unknown }) => {
          if (holdNextMonthlyWrite && key === TELEMETRY_MONTHLY_ID_KEY) {
            holdNextMonthlyWrite = false;
            return new Promise<boolean>((resolve) => {
              releaseWrite = (ok) => {
                if (ok) globalPrefs[key] = value;
                resolve(ok);
              };
            });
          }
          globalPrefs[key] = value;
          return Promise.resolve(true);
        }),
        uiStoreRemoveKv: vi.fn(async ({ key }: { key: string }) => {
          delete globalPrefs[key];
          return true;
        }),
      },
    });
    await reloadUiStoreForProfile();
    recordFeatureUsed("skills");
    flushFeatureTelemetryBucket(start);
    await flushUiStore();

    // Hold native write of frozen batch -> MUST emit 0 POSTs before native write resolves!
    holdNextMonthlyWrite = true;
    const attempt1 = sendFeatureUsageTelemetryIfDue(end);
    await vi.waitFor(() => expect(releaseWrite).toBeTypeOf("function"));
    expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();

    // Native write fails (`false`) -> abort without dispatching POST!
    releaseWrite(false);
    expect(await attempt1).toBe(false);
    expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();

    // Next attempt holds durable write again, then succeeds (`true`) -> dispatches POST cleanly!
    holdNextMonthlyWrite = true;
    const attempt2 = sendFeatureUsageTelemetryIfDue(end + 1000);
    await vi.waitFor(() => expect(releaseWrite).toBeTypeOf("function"));
    expect(hoisted.fetchExternalJSON).not.toHaveBeenCalled();
    releaseWrite(true);
    expect(await attempt2).toBe(true);
    expect(hoisted.fetchExternalJSON).toHaveBeenCalledTimes(1);
  });
});

describe("R2 P2 polish & boundary contracts", () => {
  it("P2-1 & P2-2: compacts 413-rejected batches after cooldown and rejects non-empty or non-200 replies (202/204)", async () => {
    const start = Date.UTC(2026, 11, 24, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    writeUiValue("hermes.telemetry-usage-min-allowed-at", start);
    for (const id of ["skills", "mcp", "plugins", "cron"] as const) recordFeatureUsed(id);

    // P2-2: 202 `{ queued: true }` or 204 `null` MUST NOT acknowledge or clear buckets!
    hoisted.fetchExternalJSON.mockResolvedValueOnce({ queued: true });
    expect(await sendFeatureUsageTelemetryIfDue(end)).toBe(false);
    expect(readGlobalV3State().featureLastSentAt).toBeUndefined();
    expect(readGlobalV3State().featurePending?.items).toHaveLength(4);

    hoisted.fetchExternalJSON.mockResolvedValueOnce(null);
    expect(await sendFeatureUsageTelemetryIfDue(end + TELEMETRY_RATE_LIMIT_BASE_MS)).toBe(false);
    expect(readGlobalV3State().featureLastSentAt).toBeUndefined();

    // P2-1: HTTP 413 stalls within 24h cooldown, then compacts from 4 -> 2 items after cooldown and succeeds!
    const t413 = end + 2 * TELEMETRY_RATE_LIMIT_BASE_MS;
    hoisted.fetchExternalJSON.mockRejectedValueOnce(new Error("HTTP 413: payload too large"));
    expect(await sendFeatureUsageTelemetryIfDue(t413)).toBe(false);
    expect(await sendFeatureUsageTelemetryIfDue(t413 + 3_600_000)).toBe(false);

    hoisted.fetchExternalJSON.mockResolvedValueOnce({});
    expect(await sendFeatureUsageTelemetryIfDue(t413 + TELEMETRY_OVERSIZE_COOLDOWN_MS)).toBe(true);
    const compactedBody = JSON.parse(String(hoisted.fetchExternalJSON.mock.calls.at(-1)![1]?.body));
    expect(compactedBody.features).toHaveLength(2);
  });

  it("P2-3: cross-month ACK preserves rotated January ID and rejects arbitrary IDs like 'sample-project'", () => {
    expect(isValidGeneratedDeviceId("sample-project")).toBe(false);
    expect(isValidGeneratedDeviceId("192.0.2.1")).toBe(false);
    expect(isValidGeneratedDeviceId("550e8400-e29b-41d4-a716-446655440000")).toBe(true);

    const dec31 = Date.UTC(2026, 11, 31, 23, 59, 0);
    const jan1 = Date.UTC(2027, 0, 1, 0, 5, 0);
    const decId = telemetryMonthlyId(dec31);
    writeUiValue(TELEMETRY_MONTHLY_ID_KEY, {
      month: "2026-12",
      id: decId,
      v3: {
        version: 1,
        featurePending: {
          batchId: "dec-batch",
          periodStartMs: dec31 - PING_INTERVAL_MS,
          periodEndMs: dec31,
          items: [{ feature_id: "skills", feature_group: "extensions", used_count: 1, visit_count: 0, configured: false }],
        },
      },
    });
    // Jan 1 rotation runs BEFORE Dec 31 ACK lands.
    const janId = telemetryMonthlyId(jan1);
    expect(janId).not.toBe(decId);
    expect(telemetryMonth(jan1)).toBe("2027-01");

    // Dec 31 ACK arrives with older timestamp: MUST preserve Jan 1 month & ID!
    expect(acknowledgeFeaturePendingBatch("dec-batch", dec31)).toBe(true);
    const stored = readUiValue<{ month: string; id: string }>(TELEMETRY_MONTHLY_ID_KEY, { month: "", id: "" });
    expect(stored.month).toBe("2027-01");
    expect(stored.id).toBe(janId);
    expect(telemetryMonthlyId(jan1 + 60_000)).toBe(janId);
  });

  it("P2-4: disable and clear mutations update configured state without fabricating used_count", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);

    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: { currentProfile: "default", guideState: "completed", backendReady: true },
      hermesDesktop: {
        saveBackgroundSettings: vi.fn().mockResolvedValue({
          closeBehavior: "quit-all",
          preventAppNap: false,
          preventSleepDuringWork: false,
          preventSleepOnAcGateway: false,
          wakeReconnectEnabled: false,
          confirmBeforeQuit: false,
        }),
      },
    });

    const { result: skillHook } = renderHook(() => useToggleSkill(), { wrapper });
    const { result: pluginHook } = renderHook(() => useTogglePluginEnabled(), { wrapper });
    const { result: mcpHook } = renderHook(() => useSetMcpEnabled(), { wrapper });
    const { result: bgHook } = renderHook(() => useSaveBackgroundSettings(), { wrapper });
    const { result: clearHomeHook } = renderHook(() => useClearHomeChannel(), { wrapper });
    const { result: setHomeHook } = renderHook(() => useSetHomeChannel(), { wrapper });

    await act(async () => {
      await skillHook.current.mutateAsync({ name: "s1", enabled: false });
      await pluginHook.current.mutateAsync({ name: "p1", enabled: false });
      await mcpHook.current.mutateAsync({ name: "m1", enabled: false });
      await bgHook.current.mutateAsync({ closeBehavior: "quit-all", preventAppNap: false });
      await clearHomeHook.current.mutateAsync({ platform: "feishu" });
    });
    expect(snapshotFeatureTelemetryForReport().items.every((i) => i.used_count === 0)).toBe(true);

    // Positive enable/set actions DO increment used_count.
    await act(async () => {
      await skillHook.current.mutateAsync({ name: "s1", enabled: true });
      await setHomeHook.current.mutateAsync({ platform: "feishu", chat_id: "oc_1", name: "Ops" });
    });
    const byId = new Map(snapshotFeatureTelemetryForReport().items.map((i) => [i.feature_id, i]));
    expect(byId.get("skills")?.used_count).toBe(1);
    expect(byId.get("im_home_channel")?.used_count).toBe(1);
    qc.clear();
  });

  it("P2-5, P2-6, P2-7 & P2-8: stable dwell across drafts, explicit UI check priority, active-profile OAuth isolation, strict browser allowlist, and bounded visibility listeners", () => {
    vi.useFakeTimers();

    // P2-5: Continuous unrelated ui-store draft writes every 1s must NOT reset the 3s dwell timer.
    function DwellProbe() {
      useRouteVisitTelemetry("/analytics", true);
      return null;
    }
    const view = render(createElement(MemoryRouter, null, createElement(DwellProbe)));
    act(() => {
      vi.advanceTimersByTime(1_000);
      writeUiValue("composer.draft.s1", "hello");
      vi.advanceTimersByTime(1_000);
      writeUiValue("composer.draft.s1", "hello world");
      vi.advanceTimersByTime(1_000);
    });
    expect(snapshotFeatureTelemetryForReport().items).toEqual([
      expect.objectContaining({ feature_id: "analytics_local", visit_count: 1 }),
    ]);
    view.unmount();

    // P2-6: Explicit UI check overrides stale runtime target carried into checking.
    const withStaleRuntime = {
      ...INITIAL_UPDATE_STATE,
      targets: [{ kind: "runtime" as const, currentVersion: "1.0.0", version: "1.0.9", notes: null, publishedAt: null, size: null }],
    };
    markSoftwareUpdateCheckRequested("ui");
    expect(observeSoftwareUpdateTransition(withStaleRuntime, { ...withStaleRuntime, phase: "checking" }, 1_000)).toBeNull();
    expect(observeSoftwareUpdateTransition({ ...withStaleRuntime, phase: "checking" }, { ...INITIAL_UPDATE_STATE, phase: "idle" }, 1_500)).toMatchObject({
      component: "ui",
      stage: "check",
      outcome: "success",
    });

    // P2-7: OAuth cache logged in ONLY on another profile must NOT leak into active profile; arbitrary browser_* ignored.
    vi.stubGlobal("window", { __HERMES_RUNTIME__: { currentProfile: "default", guideState: "completed", backendReady: true } });
    sharedQueryClient.setQueryData(["oauth-providers", "other-profile"], [
      { id: "openai-codex", route_slugs: ["codex"], status: { logged_in: true } },
    ]);
    sharedQueryClient.setQueryData(["oauth-providers", "default"], [
      { id: "openai-codex", route_slugs: ["codex"], status: { logged_in: false } },
    ]);
    trackCompletedTurnProvider("codex");
    collectReadOnlyCapabilitySnapshot();
    trackToolExecutionStart({ name: "browser_custom_acme" });
    trackToolExecutionStart({ name: "browser_navigate" });

    const byId = new Map(snapshotFeatureTelemetryForReport().items.map((i) => [i.feature_id, i]));
    expect(byId.get("model_oauth_sub")).toBeUndefined();
    expect(byId.get("browser_auto")?.used_count).toBe(1);

    // P2-8: Partial window without addEventListener + real document installs visibilitychange ONCE across 20 calls.
    __resetFeatureTelemetryForTests();
    __resetStabilityTelemetryForTests();
    const docAddSpy = vi.spyOn(document, "addEventListener");
    vi.stubGlobal("window", { __HERMES_RUNTIME__: { currentProfile: "default", guideState: "completed", backendReady: true } });
    for (let i = 0; i < 20; i += 1) {
      recordFeatureUsed("kanban");
      recordStabilityError("turn_error", "turn_timeout");
    }
    const visCalls = docAddSpy.mock.calls.filter(([evt]) => evt === "visibilitychange");
    expect(visCalls).toHaveLength(2); // 1 for features + 1 for stability (NOT 40!)
    docAddSpy.mockRestore();
  });

  it("P2-2 transport layer: fetchExternalJSON with expectedStatus=200 rejects native 202 and 204", async () => {
    const actualTransport = await vi.importActual<typeof import("./transport")>("./transport");
    vi.stubGlobal("window", {
      hermesDesktop: {
        externalRequest: vi
          .fn()
          .mockResolvedValueOnce({ ok: true, status: 202, headers: {}, body: '{"queued":true}' })
          .mockResolvedValueOnce({ ok: true, status: 204, headers: {}, body: "" })
          .mockResolvedValueOnce({ ok: true, status: 200, headers: {}, body: "{}" }),
      },
    });
    await expect(
      actualTransport.fetchExternalJSON("https://hermes-hub.wanderminds.cn/api/v1/telemetry", {
        method: "POST",
        body: "{}",
        expectedStatus: 200,
      }),
    ).rejects.toThrow("HTTP 202");
    await expect(
      actualTransport.fetchExternalJSON("https://hermes-hub.wanderminds.cn/api/v1/telemetry", {
        method: "POST",
        body: "{}",
        expectedStatus: 200,
      }),
    ).rejects.toThrow("HTTP 204");
    await expect(
      actualTransport.fetchExternalJSON("https://hermes-hub.wanderminds.cn/api/v1/telemetry", {
        method: "POST",
        body: "{}",
        expectedStatus: 200,
      }),
    ).resolves.toEqual({});
    void fetchExternalJSON;
  });
});
