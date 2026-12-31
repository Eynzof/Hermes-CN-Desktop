import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "jotai";
import { hydratePersistedUiAtoms, telemetryEnabledAtom } from "@/stores/ui";
import * as buildInfo from "./build-info";
import { fetchExternalJSON } from "./transport";
import {
  buildTokenUsageTelemetryPayload,
  buildTelemetryPayload,
  isPingDue,
  isTelemetryEnabled,
  PING_INTERVAL_MS,
  reportPromoClick,
  reportUpdateOutcome,
  sendFeatureUsageTelemetryIfDue,
  sendStabilityTelemetryIfDue,
  sendTelemetryPingIfDue,
  sendTokenUsageTelemetryIfDue,
  TELEMETRY_ENABLED_KEY,
  TELEMETRY_LAST_PING_KEY,
  TELEMETRY_MONTHLY_ID_KEY,
  TELEMETRY_PRIVACY_URL,
  TELEMETRY_RETRY_BASE_MS,
  TOKEN_USAGE_LAST_REPORTED_KEY,
  setTelemetryEnabledPreference,
  TELEMETRY_SCHEMA_VERSION,
  clearTelemetryLocalState,
  telemetryMonth,
  telemetryMonthlyId,
} from "./telemetry";
import {
  __resetTelemetryGateForTests,
  __setDesktopIdentityForTests,
  canRecordTelemetry,
  isPrereleaseTelemetryVersion,
  isTelemetryEnvironmentSuppressed,
  resolveTelemetryUrl,
  resolveTelemetryUrlForIdentity,
} from "./telemetry-gate";
import {
  __resetFeatureTelemetryForTests,
  flushFeatureTelemetryBucket,
  recordFeatureUsed,
  snapshotFeatureTelemetryForReport,
} from "./telemetry-features";
import {
  __resetStabilityTelemetryForTests,
  flushStabilityTelemetryBucket,
  recordStabilityError,
  snapshotStabilityErrorsForReport,
} from "./telemetry-stability";
import { readGlobalV3State, USAGE_MIN_ALLOWED_KEY } from "./telemetry-store";
import { acceptSoftwareUpdateState, INITIAL_UPDATE_STATE } from "./software-update";

/** Exact mirror of native `src/ui_store.rs:21-34` GLOBAL_TELEMETRY_KEYS allowlist. */
const NATIVE_GLOBAL_TELEMETRY_KEYS = new Set<string>([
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
import {
  flushUiStore,
  getUiTurnStatsWindow,
  initUiStore,
  readUiValue,
  reloadUiStore,
  reloadUiStoreForProfile,
  isUiStoreReady,
  writeUiValue,
  __resetUiStoreForTests,
  type UiTurnStats,
} from "./ui-store";

vi.mock("./transport", () => ({
  fetchExternalJSON: vi.fn(),
}));

vi.mock("./ui-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ui-store")>();
  return {
    ...actual,
    getUiTurnStatsWindow: vi.fn(),
  };
});

const mockedFetch = vi.mocked(fetchExternalJSON);
const mockedGetTurnStatsWindow = vi.mocked(getUiTurnStatsWindow);

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => { store.delete(k); },
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", createMemoryStorage());
  __resetUiStoreForTests({});
  __resetTelemetryGateForTests();
  __resetFeatureTelemetryForTests();
  __resetStabilityTelemetryForTests();
  mockedFetch.mockReset();
  mockedFetch.mockResolvedValue({});
  mockedGetTurnStatsWindow.mockReset();
  mockedGetTurnStatsWindow.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isPingDue", () => {
  it("treats missing or malformed timestamps as due", () => {
    expect(isPingDue(0, 1000)).toBe(true);
    expect(isPingDue(undefined, 1000)).toBe(true);
    expect(isPingDue("not-a-number", 1000)).toBe(true);
  });

  it("respects the 24h interval", () => {
    const last = 1_000_000;
    expect(isPingDue(last, last + PING_INTERVAL_MS - 1)).toBe(false);
    expect(isPingDue(last, last + PING_INTERVAL_MS)).toBe(true);
  });
});

describe("sendTelemetryPingIfDue", () => {
  it("sends an anonymous ping and records the timestamp", async () => {
    const sent = await sendTelemetryPingIfDue(5_000_000);
    expect(sent).toBe(true);
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockedFetch.mock.calls[0]!;
    expect(url).toMatch(/\/api\/v1\/telemetry$/);
    const payload = JSON.parse(String(init?.body));
    expect(payload).toMatchObject({ event: "ping" });
    expect(payload.device_id).toBeTruthy();
    expect(payload.app_version).toBeTruthy();
    // 同一周期内不重复发送
    const again = await sendTelemetryPingIfDue(5_000_000 + 60_000);
    expect(again).toBe(false);
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the user turned telemetry off", async () => {
    writeUiValue(TELEMETRY_ENABLED_KEY, false);
    expect(await sendTelemetryPingIfDue()).toBe(false);
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it("rotates the statistics id every calendar month and drops the legacy device id", async () => {
    writeUiValue("hermes.telemetry-device-id", "legacy-forever-id");
    const dec1 = Date.UTC(2026, 11, 1, 12);
    const dec20 = Date.UTC(2026, 11, 20, 12);
    const jan2 = Date.UTC(2027, 0, 2, 12);
    await sendTelemetryPingIfDue(dec1);
    await sendTelemetryPingIfDue(dec20);
    await sendTelemetryPingIfDue(jan2);
    const ids = mockedFetch.mock.calls.map((call) => JSON.parse(String(call[1]?.body)).device_id);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
    expect(ids).not.toContain("legacy-forever-id");
    expect(readUiValue("hermes.telemetry-device-id", null)).toBeNull();
    expect(telemetryMonth(dec1)).toBe("2026-12");
  });

  it("clears the statistics id when telemetry is turned off", async () => {
    await sendTelemetryPingIfDue(Date.UTC(2026, 11, 1));
    clearTelemetryLocalState();
    await sendTelemetryPingIfDue(Date.UTC(2026, 11, 3));
    const ids = mockedFetch.mock.calls.map((call) => JSON.parse(String(call[1]?.body)).device_id);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe("reportPromoClick", () => {
  it("sends a promo_click event carrying the provider id", () => {
    reportPromoClick("packycode");
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(mockedFetch.mock.calls[0]![1]?.body));
    expect(payload).toMatchObject({ event: "promo_click", provider_id: "packycode" });
  });

  it("is gated by the telemetry toggle", () => {
    writeUiValue(TELEMETRY_ENABLED_KEY, false);
    reportPromoClick("packycode");
    expect(mockedFetch).not.toHaveBeenCalled();
  });
});

describe("buildTelemetryPayload", () => {
  it("never includes fields beyond the documented allowlist", () => {
    const payload = buildTelemetryPayload("ping", "device-1");
    expect(Object.keys(payload).sort()).toEqual([
      "app_version",
      "catalog_version",
      "device_id",
      "event",
      "locale",
      "os",
      "schema_version",
    ]);
    expect(payload.schema_version).toBe(TELEMETRY_SCHEMA_VERSION);
  });

  it("masks custom provider names in promo clicks", () => {
    expect(buildTelemetryPayload("promo_click", "d", "custom:my-home-relay").provider_id).toBe("custom");
    expect(buildTelemetryPayload("promo_click", "d", "packycode").provider_id).toBe("packycode");
  });
});

describe("buildTokenUsageTelemetryPayload", () => {
  it("aggregates token usage by model without carrying session metadata", () => {
    const rows: UiTurnStats[] = [
      {
        id: "row-1",
        sessionId: "session-secret-1",
        model: "gpt-5",
        provider: "openai",
        tokensInput: 10,
        tokensOutput: 5,
        tokensTotal: 15,
        cacheRead: 2,
        cacheWrite: 1,
        reasoningTokens: 3,
        apiCalls: 1,
        metadata: { persistedId: "message-secret", profile: "research", content: "prompt text", turnUsage: TURN },
      },
      {
        id: "row-2",
        sessionId: "session-secret-2",
        model: "gpt-5",
        provider: "openai",
        tokensInput: 4,
        tokensOutput: 6,
        tokensTotal: 10,
        apiCalls: 2,
        metadata: { turnUsage: TURN },
      },
      {
        id: "row-3",
        sessionId: "session-secret-3",
        model: "anthropic/claude-sonnet-4",
        tokensInput: 8,
        tokensTotal: 12,
        cacheRead: 1,
        metadata: { turnUsage: TURN },
      },
    ];

    const payload = buildTokenUsageTelemetryPayload(rows, {
      deviceId: "device-1",
      periodStartMs: 1_000,
      periodEndMs: 2_000,
    });

    expect(payload).toMatchObject({
      event: "token_usage_daily",
      device_id: "device-1",
      period_start_ms: 1_000,
      period_end_ms: 2_000,
      totals: {
        input_tokens: 22,
        output_tokens: 14,
        total_tokens: 37,
        cache_read_tokens: 3,
        cache_write_tokens: 1,
        reasoning_tokens: 3,
        api_calls: 3,
        turns: 3,
        failed_turns: 0,
      },
    });
    expect(payload?.models).toEqual([
      expect.objectContaining({
        provider: "openai",
        model: "gpt-5",
        input_tokens: 14,
        output_tokens: 11,
        total_tokens: 25,
        turns: 2,
      }),
      expect.objectContaining({
        provider: "unknown",
        model: "claude-sonnet-4",
        input_tokens: 8,
        output_tokens: 3,
        total_tokens: 12,
        turns: 1,
      }),
    ]);
    expect(Object.keys(payload ?? {}).sort()).toEqual([
      "app_version",
      "catalog_version",
      "device_id",
      "event",
      "locale",
      "models",
      "os",
      "period_end_ms",
      "period_start_ms",
      "schema_version",
      "totals",
    ]);
    expect(Object.keys(payload?.totals ?? {}).sort()).toEqual([
      "api_calls",
      "cache_read_tokens",
      "cache_write_tokens",
      "failed_turns",
      "input_tokens",
      "output_tokens",
      "reasoning_tokens",
      "total_tokens",
      "turns",
    ]);
    expect(Object.keys(payload?.models[0] ?? {}).sort()).toEqual([
      "api_calls",
      "cache_read_tokens",
      "cache_write_tokens",
      "failed_turns",
      "input_tokens",
      "model",
      "output_tokens",
      "provider",
      "reasoning_tokens",
      "total_tokens",
      "turns",
    ]);
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("session-secret");
    expect(serialized).not.toContain("message-secret");
    expect(serialized).not.toContain("prompt text");
    expect(serialized).not.toContain("research");
  });

  it("skips rows recorded before per-turn usage (session-cumulative tokens)", () => {
    expect(buildTokenUsageTelemetryPayload([
      { id: "row-1", sessionId: "s1", model: "gpt-5", tokensTotal: 99_999_999 },
    ], {
      deviceId: "device-1",
      periodStartMs: 1_000,
      periodEndMs: 2_000,
    })).toBeNull();
  });
});

describe("sendTokenUsageTelemetryIfDue", () => {
  it("does not read or send token usage when telemetry is disabled", async () => {
    writeUiValue(TELEMETRY_ENABLED_KEY, false);
    expect(await sendTokenUsageTelemetryIfDue(5_000_000)).toBe(false);
    expect(mockedGetTurnStatsWindow).not.toHaveBeenCalled();
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it("sends daily token usage and records the successful report timestamp", async () => {
    const now = PING_INTERVAL_MS + 5_000_000;
    writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, 5_000_000);
    mockedGetTurnStatsWindow.mockResolvedValue([
      {
        id: "row-1",
        sessionId: "s1",
        model: "gpt-5",
        provider: "openai",
        tokensInput: 10,
        tokensOutput: 5,
        tokensTotal: 15,
        apiCalls: 1,
        metadata: { turnUsage: TURN },
      },
    ]);

    const sent = await sendTokenUsageTelemetryIfDue(now);
    expect(sent).toBe(true);
    expect(mockedGetTurnStatsWindow).toHaveBeenCalledWith({ sinceMs: 5_000_000, untilMs: now, minAllowedMs: 5_000_000, allProfiles: true, limit: 20_000 });
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(mockedFetch.mock.calls[0]![1]?.body));
    expect(payload).toMatchObject({
      event: "token_usage_daily",
      totals: { input_tokens: 10, output_tokens: 5, total_tokens: 15, api_calls: 1, turns: 1 },
      models: [{ provider: "openai", model: "gpt-5", total_tokens: 15 }],
    });
    expect(readUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, 0)).toBe(now);

    expect(await sendTokenUsageTelemetryIfDue(now + 60_000)).toBe(false);
    expect(mockedGetTurnStatsWindow).toHaveBeenCalledTimes(1);
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });

  it("does not send a payload when no row carries per-turn usage", async () => {
    mockedGetTurnStatsWindow.mockResolvedValue([
      { id: "row-1", sessionId: "s1", model: "gpt-5", tokensTotal: 0 },
    ]);

    writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, 5_000_000);
    expect(await sendTokenUsageTelemetryIfDue(5_000_000 + PING_INTERVAL_MS)).toBe(false);
    expect(mockedGetTurnStatsWindow).toHaveBeenCalledTimes(1);
    expect(mockedFetch).not.toHaveBeenCalled();
  });
});

describe("buildTokenUsageTelemetryPayload (schema 2)", () => {
  it("counts failed turns, masks custom providers and unknown model names", () => {
    const payload = buildTokenUsageTelemetryPayload([
      { id: "a", sessionId: "s", model: "[官转]Claude-Sonnet-4-5-20250929", provider: "custom:my-relay", tokensTotal: 10, status: "complete", metadata: { turnUsage: TURN } },
      { id: "b", sessionId: "s", model: "my-private-finetune", provider: "custom:my-relay", tokensTotal: 0, status: "error", metadata: { turnUsage: TURN } },
      { id: "a", sessionId: "s", model: "duplicate row", tokensTotal: 10, metadata: { turnUsage: TURN } },
    ], { deviceId: "d", periodStartMs: 0, periodEndMs: 1 });
    expect(payload?.totals).toMatchObject({ turns: 2, failed_turns: 1, total_tokens: 10 });
    expect(payload?.models).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider: "custom", model: "claude-sonnet-4-5", turns: 1 }),
      expect.objectContaining({ provider: "custom", model: "other", failed_turns: 1 }),
    ]));
    expect(JSON.stringify(payload)).not.toContain("my-relay");
    expect(JSON.stringify(payload)).not.toContain("finetune");
  });
});

describe("settings toggle", () => {
  it("stops every upload once the user turns usage statistics off in settings", async () => {
    const store = createStore();
    store.set(telemetryEnabledAtom, false);
    expect(readUiValue(TELEMETRY_ENABLED_KEY, true)).toBe(false);

    const now = Date.UTC(2026, 11, 13, 12);
    await sendTelemetryPingIfDue(now);
    await sendTokenUsageTelemetryIfDue(now);
    reportPromoClick("deepseek");

    expect(mockedFetch).not.toHaveBeenCalled();
    expect(mockedGetTurnStatsWindow).not.toHaveBeenCalled();
  });

  it("keeps statistics off for users who unticked the old first-run banner", async () => {
    // 旧版横幅取消勾选时写的就是同一个 key；横幅本身的 dismissed 标记留在库里也无影响。
    __resetUiStoreForTests({
      [TELEMETRY_ENABLED_KEY]: false,
      "hermes.telemetry-notice-dismissed": true,
    });
    const store = createStore();
    hydratePersistedUiAtoms(store);
    expect(store.get(telemetryEnabledAtom)).toBe(false);

    await sendTelemetryPingIfDue(Date.UTC(2026, 11, 13, 12));
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it("is on by default for new installs", () => {
    const store = createStore();
    hydratePersistedUiAtoms(store);
    expect(store.get(telemetryEnabledAtom)).toBe(true);
  });
});

describe("P0-1 telemetry privacy contracts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("unifies TELEMETRY_PRIVACY_URL to hermesagent.org.cn/privacy", () => {
    expect(TELEMETRY_PRIVACY_URL).toBe("https://hermesagent.org.cn/privacy");
  });

  it("blocks ping, token usage, and promo clicks while guideState is pending", async () => {
    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: { guideState: "pending", backendReady: true },
    });
    const now = Date.UTC(2026, 11, 28, 12);
    mockedGetTurnStatsWindow.mockResolvedValue([
      { id: "r1", sessionId: "s1", model: "gpt-5", provider: "openai", tokensTotal: 10, metadata: { turnUsage: TURN } },
    ]);

    expect(await sendTelemetryPingIfDue(now)).toBe(false);
    expect(await sendTokenUsageTelemetryIfDue(now)).toBe(false);
    reportPromoClick("deepseek");

    expect(mockedGetTurnStatsWindow).not.toHaveBeenCalled();
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it("fails closed to false when UI store snapshot fails to read from disk", async () => {
    vi.stubGlobal("window", {
      hermesDesktop: {
        uiStoreSnapshot: vi.fn().mockRejectedValue(new Error("sqlite IO error")),
      },
    });
    await reloadUiStore();

    expect(isTelemetryEnabled()).toBe(false);
    expect(await sendTelemetryPingIfDue(Date.UTC(2026, 11, 28, 12))).toBe(false);
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it("fails closed to false before initUiStore completes", async () => {
    __resetUiStoreForTests({}, { initialized: false, readable: false });
    expect(isTelemetryEnabled()).toBe(false);
    expect(await sendTelemetryPingIfDue(Date.UTC(2026, 11, 28, 12))).toBe(false);
    expect(mockedFetch).not.toHaveBeenCalled();

    // Once ui-store initializes cleanly with no opt-out, telemetry becomes enabled.
    vi.stubGlobal("window", {
      hermesDesktop: {
        uiStoreSnapshot: vi.fn().mockResolvedValue({ kv: {} }),
      },
    });
    await initUiStore();
    expect(isTelemetryEnabled()).toBe(true);
  });

  it("advances usage cursor on re-enable so disabled-window turns are never backfilled", async () => {
    const store = createStore();
    const tDisable = Date.UTC(2026, 11, 27, 10, 0, 0);
    const tReenable = Date.UTC(2026, 11, 28, 10, 0, 0);

    vi.useFakeTimers();
    try {
      vi.setSystemTime(tDisable);
      store.set(telemetryEnabledAtom, false);

      // Simulate re-enabling telemetry 24h later.
      vi.setSystemTime(tReenable);
      store.set(telemetryEnabledAtom, true);

      expect(readUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, 0)).toBe(tReenable);

      mockedGetTurnStatsWindow.mockResolvedValue([
        { id: "disabled-turn", sessionId: "s1", model: "gpt-5", provider: "openai", tokensTotal: 50, metadata: { turnUsage: TURN } },
      ]);

      // 1 hour after re-enabling: not yet due, must not backfill disabled 24h.
      expect(await sendTokenUsageTelemetryIfDue(tReenable + 3_600_000)).toBe(false);
      expect(mockedGetTurnStatsWindow).not.toHaveBeenCalled();
      expect(mockedFetch).not.toHaveBeenCalled();

      // 24 hours after re-enabling: queries strictly from tReenable, never before.
      expect(await sendTokenUsageTelemetryIfDue(tReenable + PING_INTERVAL_MS)).toBe(true);
      expect(mockedGetTurnStatsWindow).toHaveBeenCalledWith({
        sinceMs: tReenable, untilMs: tReenable + PING_INTERVAL_MS, minAllowedMs: tReenable, allProfiles: true,
        limit: 20_000,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-checks telemetry toggle after async turn-stats read and aborts send if disabled in-flight", async () => {
    const store = createStore();
    let resolveRows!: (rows: UiTurnStats[]) => void;
    mockedGetTurnStatsWindow.mockReturnValue(
      new Promise<UiTurnStats[]>((resolve) => {
        resolveRows = resolve;
      }),
    );

    const now = PING_INTERVAL_MS + 10_000_000;
    writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, 10_000_000);
    const pending = sendTokenUsageTelemetryIfDue(now);
    // User disables telemetry while SQLite read is in flight.
    store.set(telemetryEnabledAtom, false);
    resolveRows([
      { id: "row-1", sessionId: "s1", model: "gpt-5", provider: "openai", tokensTotal: 20, metadata: { turnUsage: TURN } },
    ]);

    expect(await pending).toBe(false);
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it("hydrates the next profile even if a pending telemetry preference write fails", async () => {
    const snapshot = vi.fn().mockResolvedValue({
      profile: "work", kv: { theme: "light", [TELEMETRY_ENABLED_KEY]: false },
    });
    vi.stubGlobal("window", { hermesDesktop: {
      uiStoreSnapshot: snapshot,
      uiStoreSetKv: vi.fn().mockRejectedValue(new Error("read-only telemetry preferences")),
    } });
    writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, 1234);
    const result = await reloadUiStoreForProfile();
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, profile: "work" });
    expect(isUiStoreReady()).toBe(true);
    expect(readUiValue("theme", "")).toBe("light");
    expect(isTelemetryEnabled()).toBe(false);
  });

  it("keeps telemetryEnabledAtom false across profile switch when reloadUiStore returns global opt-out", async () => {
    const globalPrefs: Record<string, unknown> = {};
    const profileDbs: Record<string, Record<string, unknown>> = {
      default: {},
      work: {},
    };
    const runtimeObj = { currentProfile: "default" };
    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: runtimeObj,
      hermesDesktop: {
        uiStoreSnapshot: vi.fn(async () => ({
          kv: { ...profileDbs[runtimeObj.currentProfile], ...globalPrefs },
        })),
        uiStoreSetKv: vi.fn(async ({ key, value }: { key: string; value: unknown }) => {
          if (NATIVE_GLOBAL_TELEMETRY_KEYS.has(key)) globalPrefs[key] = value;
          else profileDbs[runtimeObj.currentProfile]![key] = value;
          return true;
        }),
        uiStoreRemoveKv: vi.fn(async ({ key }: { key: string }) => {
          if (NATIVE_GLOBAL_TELEMETRY_KEYS.has(key)) delete globalPrefs[key];
          else delete profileDbs[runtimeObj.currentProfile]![key];
          return true;
        }),
      },
    });

    await reloadUiStore();
    const store = createStore();
    const unsub = store.sub(telemetryEnabledAtom, () => {});
    try {
      expect(store.get(telemetryEnabledAtom)).toBe(true);
      store.set(telemetryEnabledAtom, false);
      expect(store.get(telemetryEnabledAtom)).toBe(false);

      // Switch to brand-new `work` profile whose own DB has zero keys.
      runtimeObj.currentProfile = "work";
      await reloadUiStore();

      expect(store.get(telemetryEnabledAtom)).toBe(false);
      expect(isTelemetryEnabled()).toBe(false);
      expect(await sendTelemetryPingIfDue(Date.UTC(2026, 11, 28, 12))).toBe(false);
      expect(mockedFetch).not.toHaveBeenCalled();
    } finally {
      unsub();
    }
  });
});

describe("usage window and consent", () => {
  const floorKey = "hermes.telemetry-usage-min-allowed-at";
  const start = 10_000_000;
  const end = start + PING_INTERVAL_MS;
  const row = { id: "row", sessionId: "private", tokensTotal: 110, tokensInput: 20, cacheRead: 70, cacheWrite: 10,
    metadata: { turnUsage: TURN }, model: "vendor/gpt-Project-Acme-20261101" };

  it("anchors the first enabled run after onboarding even without an active backend", async () => {
    vi.stubGlobal("window", { __HERMES_RUNTIME__: { guideState: "pending" } });
    try {
      await sendTelemetryPingIfDue(start - 1000);
      expect(readUiValue(floorKey, null)).toBeNull();
      vi.stubGlobal("window", { __HERMES_RUNTIME__: { guideState: "completed" } });
      await sendTelemetryPingIfDue(start);
      expect(readUiValue(floorKey, 0)).toBe(start);
      expect(await sendTokenUsageTelemetryIfDue(end - 1)).toBe(false);
      expect(mockedGetTurnStatsWindow).not.toHaveBeenCalled();
      await sendTokenUsageTelemetryIfDue(end);
      mockedGetTurnStatsWindow.mockResolvedValue([row]);
      expect(await sendTokenUsageTelemetryIfDue(end + PING_INTERVAL_MS)).toBe(true);
      expect(mockedGetTurnStatsWindow).toHaveBeenLastCalledWith(expect.objectContaining({ sinceMs: start }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects cached consent while the store is unreadable", async () => {
    __resetUiStoreForTests({ [TELEMETRY_ENABLED_KEY]: true, [floorKey]: start }, { readable: false });
    expect(await sendTokenUsageTelemetryIfDue(end)).toBe(false);
    expect(mockedGetTurnStatsWindow).not.toHaveBeenCalled();
  });

  it("freezes the token window across failed delivery, respects backoff, and advances only to frozen period_end_ms", async () => {
    writeUiValue(floorKey, start);
    mockedGetTurnStatsWindow.mockResolvedValue([row]);
    mockedFetch.mockRejectedValueOnce(new Error("offline"));
    expect(await sendTokenUsageTelemetryIfDue(end)).toBe(false);
    expect(readUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, null)).toBeNull();
    // Immediate wake inside backoff window does not retry.
    expect(await sendTokenUsageTelemetryIfDue(end + 501)).toBe(false);
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    // Retry after backoff resends the exact frozen window without widening to `now`.
    const retryAt = end + TELEMETRY_RETRY_BASE_MS;
    expect(await sendTokenUsageTelemetryIfDue(retryAt)).toBe(true);
    expect(mockedFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(mockedFetch.mock.calls[1]![1]?.body))).toMatchObject({
      period_start_ms: start,
      period_end_ms: end,
    });
    expect(readUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, 0)).toBe(end);
  });

  it("does not backfill an unanchored first window or use a cursor older than consent", async () => {
    mockedGetTurnStatsWindow.mockResolvedValue([row]);
    expect(await sendTokenUsageTelemetryIfDue(start)).toBe(false);
    expect(readUiValue(floorKey, 0)).toBe(start);
    writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, start - 100);
    await sendTokenUsageTelemetryIfDue(end);
    expect(mockedGetTurnStatsWindow).toHaveBeenCalledWith(expect.objectContaining({ sinceMs: start, untilMs: end }));
  });

  it.each(["re-enabled", "epoch-only", "newer cursor", "disabled"])("ignores stale POST cursor writes after %s", async (change) => {
    writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, start);
    mockedGetTurnStatsWindow.mockResolvedValue([row]);
    let release!: () => void;
    const reply = new Promise<Record<string, never>>((resolve) => { release = () => resolve({}); });
    mockedFetch.mockReturnValueOnce(reply);
    const sending = sendTokenUsageTelemetryIfDue(end);
    await vi.waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));
    if (change === "newer cursor") writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, end + 30);
    else if (change === "epoch-only") setTelemetryEnabledPreference(true, end + 30);
    else {
      setTelemetryEnabledPreference(false, end + 10);
      if (change === "re-enabled") setTelemetryEnabledPreference(true, end + 30);
    }
    release();
    await sending;
    const expected = change === "disabled" ? null : change === "epoch-only" ? start : end + 30;
    expect(readUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, null)).toBe(expected);
    if (change === "re-enabled") {
      expect(readUiValue(floorKey, 0)).toBe(end + 30);
      await sendTokenUsageTelemetryIfDue(end + 30 + PING_INTERVAL_MS);
      expect(mockedGetTurnStatsWindow).toHaveBeenLastCalledWith(expect.objectContaining({ sinceMs: end + 30 }));
    }
  });

  it("pages the same half-open window by id and advances only after a complete successful POST", async () => {
    writeUiValue(floorKey, start);
    const full = Array.from({ length: 20_000 }, (_, i) => ({ ...row, id: String(i).padStart(5, "0") }));
    mockedGetTurnStatsWindow.mockResolvedValueOnce(full).mockRejectedValueOnce(new Error("profile unavailable"));
    expect(await sendTokenUsageTelemetryIfDue(end)).toBe(false);
    expect(mockedFetch).not.toHaveBeenCalled();
    expect(readUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, null)).toBeNull();
    mockedGetTurnStatsWindow.mockResolvedValueOnce(full).mockResolvedValueOnce([row]);
    expect(await sendTokenUsageTelemetryIfDue(end)).toBe(true);
    expect(mockedGetTurnStatsWindow).toHaveBeenLastCalledWith({
      sinceMs: start, untilMs: end, minAllowedMs: start, allProfiles: true, limit: 20_000, afterId: "19999",
    });
    const body = String(mockedFetch.mock.calls[0]![1]?.body);
    expect(body).not.toMatch(/acme|private/i);
    expect(JSON.parse(body)).toMatchObject({ period_start_ms: start, period_end_ms: end, totals: { turns: 20_001 } });
    expect(readUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, 0)).toBe(end);
  });

  it("keeps an explicit zero output and excludes caches when output is unavailable", () => {
    for (const tokensOutput of [0, undefined, -1, Infinity, NaN, 4]) {
      const payload = buildTokenUsageTelemetryPayload([{ ...row, tokensOutput }],
        { deviceId: "test", periodStartMs: start, periodEndMs: end });
      expect(payload?.totals.output_tokens).toBe(tokensOutput === 0 || tokensOutput === 4 ? tokensOutput : 10);
    }
  });

  it("never serializes account numbers, IPs or project names in model dimensions", async () => {
    writeUiValue(floorKey, start);
    const samples = ["gpt-5-847263519", "gpt-10.23.45.67", "vendor/gpt-Project-Acme-20261101", "qwen3-coder-next"];
    mockedGetTurnStatsWindow.mockResolvedValue(samples.map((model, i) => ({ ...row, model, id: String(i) })));
    expect(await sendTokenUsageTelemetryIfDue(end)).toBe(true);
    const body = String(mockedFetch.mock.calls[0]![1]?.body);
    expect(body).not.toMatch(/847263519|10\.23\.45\.67|acme/i);
    expect(JSON.parse(body).models).toEqual([
      expect.objectContaining({ model: "gpt", turns: 3 }),
      expect.objectContaining({ model: "qwen3-coder-next", turns: 1 }),
    ]);
  });

  it("sends the public partner id for AgentKey clicks", () => {
    reportPromoClick("agentkey");
    expect(JSON.parse(String(mockedFetch.mock.calls[0]?.[1]?.body))).toMatchObject({ provider_id: "agentkey" });
  });
});

describe("R1 P1 blockers (cross-profile scope, guide route gap, isolated builds, lost-response freeze)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    __resetTelemetryGateForTests();
  });

  function createNativeProfileHarness() {
    const globalPrefs: Record<string, unknown> = {};
    const profileDbs: Record<string, Record<string, unknown>> = { A: {}, B: {} };
    const runtimeObj = { currentProfile: "B", guideState: "completed" as const, backendReady: true };
    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: runtimeObj,
      hermesDesktop: {
        uiStoreSnapshot: vi.fn(async () => ({
          profile: runtimeObj.currentProfile,
          kv: { ...profileDbs[runtimeObj.currentProfile], ...globalPrefs },
        })),
        uiStoreSetKv: vi.fn(async ({ key, value }: { key: string; value: unknown }) => {
          if (NATIVE_GLOBAL_TELEMETRY_KEYS.has(key)) globalPrefs[key] = value;
          else profileDbs[runtimeObj.currentProfile]![key] = value;
          return true;
        }),
        uiStoreRemoveKv: vi.fn(async ({ key }: { key: string }) => {
          if (NATIVE_GLOBAL_TELEMETRY_KEYS.has(key)) delete globalPrefs[key];
          else delete profileDbs[runtimeObj.currentProfile]![key];
          return true;
        }),
      },
    });
    return { globalPrefs, profileDbs, runtimeObj };
  }

  it("P1-1: wipes Profile B feature/stability counts and ping timestamp on Profile A opt-out + re-enable under real Rust key allowlist", async () => {
    const { globalPrefs, profileDbs, runtimeObj } = createNativeProfileHarness();
    const t0 = Date.UTC(2026, 11, 20, 10, 0, 0);
    await reloadUiStoreForProfile();

    // Record feature + stability + ping in Profile B.
    expect(await sendTelemetryPingIfDue(t0)).toBe(true);
    recordFeatureUsed("mcp");
    recordStabilityError("turn_error", "turn_timeout");
    flushFeatureTelemetryBucket(t0);
    flushStabilityTelemetryBucket(t0);
    await flushUiStore();
    expect(profileDbs.B).toEqual({});
    expect(globalPrefs[TELEMETRY_MONTHLY_ID_KEY]).toBeTruthy();
    expect(globalPrefs[TELEMETRY_LAST_PING_KEY]).toBe(t0);

    // Switch to Profile A, turn statistics off (wiping global store + ping ts), then back on.
    runtimeObj.currentProfile = "A";
    await reloadUiStoreForProfile();
    setTelemetryEnabledPreference(false, t0 + 1_000);
    await flushUiStore();
    expect(globalPrefs[TELEMETRY_LAST_PING_KEY]).toBeUndefined();
    expect(globalPrefs[TELEMETRY_MONTHLY_ID_KEY]).toBeUndefined();
    setTelemetryEnabledPreference(true, t0 + 2_000);
    await flushUiStore();

    // Switch back to Profile B and wait one full reporting interval: old counts must stay gone.
    runtimeObj.currentProfile = "B";
    await reloadUiStoreForProfile();
    expect(snapshotFeatureTelemetryForReport().items).toEqual([]);
    expect(snapshotStabilityErrorsForReport().errors).toEqual([]);

    mockedFetch.mockClear();
    expect(await sendFeatureUsageTelemetryIfDue(t0 + 2_000 + PING_INTERVAL_MS)).toBe(true);
    expect(await sendStabilityTelemetryIfDue(t0 + 2_000 + PING_INTERVAL_MS)).toBe(false);
    const featureBody = JSON.parse(String(mockedFetch.mock.calls[0]![1]?.body));
    expect(featureBody.features).toEqual([]);
  });

  it("P1-1: late Profile A in-flight response after switching to Profile B never decrements B counts or advances B cursor", async () => {
    const { runtimeObj } = createNativeProfileHarness();
    const start = Date.UTC(2026, 11, 21, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    runtimeObj.currentProfile = "A";
    await reloadUiStoreForProfile();
    writeUiValue("hermes.telemetry-usage-min-allowed-at", start);
    recordFeatureUsed("skills");
    flushFeatureTelemetryBucket(start);

    let releaseA!: () => void;
    mockedFetch.mockReturnValueOnce(new Promise<unknown>((resolve) => { releaseA = () => resolve({}); }));
    const inFlightA = sendFeatureUsageTelemetryIfDue(end);
    await vi.waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));

    // Switch to Profile B while A's request is in flight and record 2 new skills uses.
    runtimeObj.currentProfile = "B";
    await reloadUiStoreForProfile();
    recordFeatureUsed("skills");
    recordFeatureUsed("skills");

    // Profile A's delayed HTTP 200 arrives on Profile B's generation: must not decrement B or advance cursor.
    releaseA();
    expect(await inFlightA).toBe(false);
    expect(snapshotFeatureTelemetryForReport().items).toEqual([
      expect.objectContaining({ feature_id: "skills", used_count: 2 }),
    ]);
    expect(readGlobalV3State().featureLastSentAt).toBeUndefined();
  });

  it("P1-1: preserves unsent v3 counters across monthly device_id rotation", () => {
    const dec = Date.UTC(2026, 11, 31, 23, 0, 0);
    const jan = Date.UTC(2027, 0, 1, 1, 0, 0);
    const decId = telemetryMonthlyId(dec);
    recordFeatureUsed("kanban");
    flushFeatureTelemetryBucket(dec);
    const janId = telemetryMonthlyId(jan);
    expect(janId).not.toBe(decId);
    expect(snapshotFeatureTelemetryForReport().items).toEqual([
      expect.objectContaining({ feature_id: "kanban", used_count: 1 }),
    ]);
  });

  it("P1-2: blocks update_outcome and promo_click on non-replay #/guide even after guideState becomes completed", () => {
    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: { guideState: "pending", backendReady: true },
      location: { pathname: "/", search: "", hash: "#/guide" },
    });
    acceptSoftwareUpdateState({ ...INITIAL_UPDATE_STATE, phase: "checking" });
    // Guide persists completion before navigation leaves #/guide.
    window.__HERMES_RUNTIME__!.guideState = "completed";
    acceptSoftwareUpdateState({ ...INITIAL_UPDATE_STATE, phase: "idle" });
    reportPromoClick("deepseek");
    expect(mockedFetch).not.toHaveBeenCalled();

    // After navigating away from #/guide, callbacks resume normally.
    window.location.hash = "#/";
    reportPromoClick("deepseek");
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });

  it("P1-3: ignores VITE_HERMES_TELEMETRY_URL override on Pure, Enterprise, custom Bundle ID, and non-official UI base identities", async () => {
    vi.stubEnv("VITE_HERMES_TELEMETRY_URL", "https://test.invalid/metrics");
    const isolatedIdentities = [
      { label: "pure", communityFeaturesEnabled: false, telemetryUrl: "" },
      { label: "custom-bundle", communityFeaturesEnabled: false, telemetryUrl: "" },
      { label: "non-official-ui", communityFeaturesEnabled: false, telemetryUrl: "" },
    ];
    for (const id of isolatedIdentities) {
      expect(resolveTelemetryUrlForIdentity(id, "https://test.invalid/metrics")).toBe("");
      __setDesktopIdentityForTests(id);
      expect(resolveTelemetryUrl()).toBe("");
      expect(isTelemetryEnabled()).toBe(false);
      expect(await sendTelemetryPingIfDue(Date.UTC(2026, 11, 22, 12))).toBe(false);
      expect(await sendFeatureUsageTelemetryIfDue(Date.UTC(2026, 11, 23, 12))).toBe(false);
      reportPromoClick("deepseek");
      reportUpdateOutcome({ component: "shell", stage: "check", outcome: "success", durationMs: 100, bytes: 0 });
    }
    expect(mockedFetch).not.toHaveBeenCalled();

    // Official build honors env override cleanly.
    __setDesktopIdentityForTests({
      communityFeaturesEnabled: true,
      telemetryUrl: "https://hermes-hub.wanderminds.cn/api/v1/telemetry",
    });
    expect(resolveTelemetryUrl()).toBe("https://test.invalid/metrics");
  });

  it("P1-4: freezes feature_usage_daily and stability_daily across lost responses so retry preserves newly recorded usage", async () => {
    const start = Date.UTC(2026, 11, 24, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    writeUiValue("hermes.telemetry-usage-min-allowed-at", start);
    recordFeatureUsed("skills");
    recordStabilityError("turn_error", "turn_timeout");

    // First POST commits on Hub but response drops on wire.
    mockedFetch.mockRejectedValueOnce(new Error("socket hang up"));
    mockedFetch.mockRejectedValueOnce(new Error("socket hang up"));
    expect(await sendFeatureUsageTelemetryIfDue(end)).toBe(false);
    expect(await sendStabilityTelemetryIfDue(end)).toBe(false);

    // User records +1 more usage and +1 more error before retry.
    recordFeatureUsed("skills");
    recordStabilityError("turn_error", "turn_timeout");

    // Retry after backoff resends ONLY the frozen batch (count 1), then clears ONLY the frozen batch.
    const retryAt = end + TELEMETRY_RETRY_BASE_MS;
    mockedFetch.mockResolvedValue({});
    expect(await sendFeatureUsageTelemetryIfDue(retryAt)).toBe(true);
    expect(await sendStabilityTelemetryIfDue(retryAt)).toBe(true);

    const retryFeatureBody = JSON.parse(String(mockedFetch.mock.calls[2]![1]?.body));
    const retryStabilityBody = JSON.parse(String(mockedFetch.mock.calls[3]![1]?.body));
    expect(retryFeatureBody.features).toEqual([expect.objectContaining({ feature_id: "skills", used_count: 1 })]);
    expect(retryFeatureBody.period_end_ms).toBe(end);
    expect(retryStabilityBody.errors).toEqual([expect.objectContaining({ error_code: "turn_timeout", count: 1 })]);
    expect(retryStabilityBody.period_end_ms).toBe(end);

    // Newly recorded +1 usage and +1 timeout remain intact for the next window!
    expect(snapshotFeatureTelemetryForReport().items).toEqual([
      expect.objectContaining({ feature_id: "skills", used_count: 1 }),
    ]);
    expect(snapshotStabilityErrorsForReport().errors).toEqual([
      expect.objectContaining({ error_code: "turn_timeout", count: 1 }),
    ]);
    expect(readGlobalV3State().featureLastSentAt).toBe(end);
    expect(readGlobalV3State().stabilityLastSentAt).toBe(end);
  });
});

describe("isPrereleaseTelemetryVersion", () => {
  it.each([
    "1.0.5-qa.2", "v1.0.4-qa.4", "1.1.0-rc.1", "1.1.0-beta.1", "1.1.0-alpha.0",
    "1.1.0-canary.1", "1.1.0-dev.1", " V1.0.0-qa.3+build.5 ",
  ])("recognizes %s", (version) => {
    expect(isPrereleaseTelemetryVersion(version)).toBe(true);
  });

  it.each([
    "1.1.0", "v1.0.8", "1.1.0+build.5", "—", "", "vv1.0.0-qa.1", "1.0.0-", undefined, null, 1,
  ])("does not suppress stable or unknown versions (%s)", (version) => {
    expect(isPrereleaseTelemetryVersion(version)).toBe(false);
  });
});

describe("environment telemetry suppression", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    __resetTelemetryGateForTests();
  });

  it("requires an explicit endpoint for prereleases and still honors hard opt-outs", () => {
    const prod = {
      appVersion: "1.1.0",
      disableEnv: undefined,
      runtimeDisabled: false,
      webdriver: false,
      isDev: false,
      isVitest: false,
      telemetryUrlOverride: undefined,
    };
    const qa = { ...prod, appVersion: "1.1.0-qa.1" };
    const loopback = { ...qa, telemetryUrlOverride: "http://127.0.0.1:8787/api/v1/telemetry" };
    expect(isTelemetryEnvironmentSuppressed(prod)).toBe(false);
    expect(isTelemetryEnvironmentSuppressed(qa)).toBe(true);
    expect(isTelemetryEnvironmentSuppressed({ ...qa, telemetryUrlOverride: "  " })).toBe(true);
    expect(isTelemetryEnvironmentSuppressed({ ...qa, isVitest: true })).toBe(true);
    expect(isTelemetryEnvironmentSuppressed(loopback)).toBe(false);
    expect(isTelemetryEnvironmentSuppressed({ ...loopback, disableEnv: "1" })).toBe(true);
    expect(isTelemetryEnvironmentSuppressed({ ...loopback, runtimeDisabled: true })).toBe(true);
    expect(isTelemetryEnvironmentSuppressed({ ...loopback, webdriver: true })).toBe(true);
    expect(isTelemetryEnvironmentSuppressed({ ...prod, runtimeDisabled: true })).toBe(true);
  });

  it("fails closed when the runtime or endpoint getter throws", async () => {
    expect(isTelemetryEnvironmentSuppressed({
      get telemetryUrlOverride() { throw new Error("blocked"); },
    })).toBe(true);
    vi.stubGlobal("window", {
      get __HERMES_RUNTIME__() { throw new Error("blocked"); },
    });
    expect(isTelemetryEnvironmentSuppressed()).toBe(true);
    expect(canRecordTelemetry()).toBe(false);
    expect(await sendTelemetryPingIfDue()).toBe(false);
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it("suppresses telemetry for explicit disable env values regardless of override or test mode", () => {
    for (const disableEnv of ["1", "true", "YES", "on", "  TrUe  ", true]) {
      expect(
        isTelemetryEnvironmentSuppressed({
          disableEnv,
          webdriver: false,
          isDev: false,
          isVitest: true,
          telemetryUrlOverride: "http://127.0.0.1:8787/api/v1/telemetry",
        }),
      ).toBe(true);
    }

    for (const disableEnv of ["0", "false", "", "   ", undefined]) {
      expect(
        isTelemetryEnvironmentSuppressed({
          disableEnv,
          webdriver: false,
          isDev: false,
          isVitest: false,
        }),
      ).toBe(false);
    }
  });

  it("suppresses automated browsers (webdriver=true) even in prod with an explicit override", () => {
    expect(
      isTelemetryEnvironmentSuppressed({
        disableEnv: undefined,
        webdriver: true,
        isDev: false,
        isVitest: false,
        telemetryUrlOverride: "http://127.0.0.1:8787/api/v1/telemetry",
      }),
    ).toBe(true);
  });

  it("suppresses Vite dev servers without an explicit telemetry URL override", () => {
    expect(
      isTelemetryEnvironmentSuppressed({
        disableEnv: undefined,
        webdriver: false,
        isDev: true,
        isVitest: false,
        telemetryUrlOverride: undefined,
      }),
    ).toBe(true);
    expect(
      isTelemetryEnvironmentSuppressed({
        disableEnv: undefined,
        webdriver: false,
        isDev: true,
        isVitest: false,
        telemetryUrlOverride: "",
      }),
    ).toBe(true);
    expect(
      isTelemetryEnvironmentSuppressed({
        disableEnv: undefined,
        webdriver: false,
        isDev: true,
        isVitest: false,
        telemetryUrlOverride: "   ",
      }),
    ).toBe(true);
    expect(
      isTelemetryEnvironmentSuppressed({
        disableEnv: undefined,
        webdriver: false,
        isDev: true,
        isVitest: false,
        telemetryUrlOverride: "http://127.0.0.1:8787/api/v1/telemetry",
      }),
    ).toBe(false);
    expect(
      isTelemetryEnvironmentSuppressed({
        disableEnv: undefined,
        webdriver: false,
        isDev: true,
        isVitest: true,
        telemetryUrlOverride: undefined,
      }),
    ).toBe(false);
    expect(
      isTelemetryEnvironmentSuppressed({
        disableEnv: undefined,
        webdriver: false,
        isDev: false,
        isVitest: false,
      }),
    ).toBe(false);
  });

  it("keeps isTelemetryEnabled() true while blocking all telemetry calls when navigator.webdriver is true", async () => {
    const start = Date.UTC(2026, 11, 25, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    writeUiValue("hermes.telemetry-usage-min-allowed-at", start);
    recordFeatureUsed("skills");
    recordStabilityError("turn_error", "turn_timeout");
    flushFeatureTelemetryBucket(start);
    flushStabilityTelemetryBucket(start);

    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    vi.stubGlobal("navigator", { webdriver: true });
    try {
      expect(isTelemetryEnabled()).toBe(true);
      expect(canRecordTelemetry()).toBe(false);

      recordFeatureUsed("mcp");
      recordStabilityError("turn_error", "turn_rate_limit");
      expect(await sendTelemetryPingIfDue(end)).toBe(false);
      expect(await sendTokenUsageTelemetryIfDue(end)).toBe(false);
      reportPromoClick("deepseek");
      reportUpdateOutcome({
        component: "shell",
        stage: "check",
        outcome: "success",
        durationMs: 100,
        bytes: 0,
      });
      expect(await sendFeatureUsageTelemetryIfDue(end)).toBe(false);
      expect(await sendStabilityTelemetryIfDue(end)).toBe(false);
      expect(mockedFetch).not.toHaveBeenCalled();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, "navigator", originalDescriptor);
      } else {
        vi.unstubAllGlobals();
      }
    }

    // Only pre-suppression records exist; events recorded under webdriver were dropped.
    expect(snapshotFeatureTelemetryForReport().items).toEqual([
      expect.objectContaining({ feature_id: "skills", used_count: 1 }),
    ]);
    expect(snapshotStabilityErrorsForReport().errors).toEqual([
      expect.objectContaining({ error_code: "turn_timeout", count: 1 }),
    ]);
  });

  it.each(["env", "runtime"])("blocks all six paths without changing consent (%s)", async (mode) => {
    const start = Date.UTC(2026, 11, 26, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    writeUiValue("hermes.telemetry-usage-min-allowed-at", start);
    recordFeatureUsed("skills");
    recordStabilityError("turn_error", "turn_timeout");
    flushFeatureTelemetryBucket(start);
    flushStabilityTelemetryBucket(start);

    const runtimeConfig = { telemetryDisabled: true, guideState: "completed" };
    if (mode === "runtime") {
      vi.stubGlobal("window", { __HERMES_RUNTIME__: runtimeConfig });
      vi.stubEnv("VITE_HERMES_TELEMETRY_URL", "http://127.0.0.1:8787/api/v1/telemetry");
    } else {
      vi.stubEnv("VITE_HERMES_DISABLE_TELEMETRY", "1");
    }
    expect(isTelemetryEnabled()).toBe(true);
    expect(canRecordTelemetry()).toBe(false);

    recordFeatureUsed("mcp");
    recordStabilityError("turn_error", "turn_rate_limit");
    expect(await sendTelemetryPingIfDue(end)).toBe(false);
    expect(await sendTokenUsageTelemetryIfDue(end)).toBe(false);
    reportPromoClick("deepseek");
    reportUpdateOutcome({
      component: "shell",
      stage: "check",
      outcome: "success",
      durationMs: 100,
      bytes: 0,
    });
    expect(await sendFeatureUsageTelemetryIfDue(end)).toBe(false);
    expect(await sendStabilityTelemetryIfDue(end)).toBe(false);
    expect(mockedFetch).not.toHaveBeenCalled();

    runtimeConfig.telemetryDisabled = false;
    vi.unstubAllEnvs();
    expect(snapshotFeatureTelemetryForReport().items).toEqual([
      expect.objectContaining({ feature_id: "skills", used_count: 1 }),
    ]);
    expect(snapshotStabilityErrorsForReport().errors).toEqual([
      expect.objectContaining({ error_code: "turn_timeout", count: 1 }),
    ]);
  });

  it.each([
    ["webdriver", "browser"],
    ["webdriver", "native"],
    ["env", "browser"],
    ["env", "native"],
    ["runtime", "browser"],
    ["runtime", "native"],
    ["prerelease", "browser"],
    ["prerelease", "native"],
  ] as const)(
    "P1: skips telemetry state initialization on OFF->ON re-enable under %s suppression (%s storage)",
    async (mode, storage) => {
      const t0 = Date.UTC(2026, 11, 27, 10, 0, 0);
      const toggleOffFirst = mode === "runtime" || mode === "prerelease";
      const seedState: Record<string, unknown> = {
        [TELEMETRY_ENABLED_KEY]: toggleOffFirst,
        [USAGE_MIN_ALLOWED_KEY]: t0 - 10_000,
        [TOKEN_USAGE_LAST_REPORTED_KEY]: t0 - 10_000,
        [TELEMETRY_LAST_PING_KEY]: t0 - 10_000,
        [TELEMETRY_MONTHLY_ID_KEY]: {
          month: "2026-12",
          id: "11111111-1111-4111-8111-111111111111",
        },
      };
      const nativeKv: Record<string, unknown> = { ...seedState };
      const uiStoreSetKv = vi.fn(async ({ key, value }: { key: string; value: unknown }) => {
        nativeKv[key] = value;
        return true;
      });
      const uiStoreRemoveKv = vi.fn(async ({ key }: { key: string }) => {
        delete nativeKv[key];
        return true;
      });

      if (storage === "native") {
        vi.stubGlobal("window", {
          __HERMES_RUNTIME__: {
            guideState: "completed", backendReady: true, telemetryDisabled: mode === "runtime",
          },
          hermesDesktop: {
            uiStoreSnapshot: vi.fn(async () => ({ kv: { ...nativeKv } })),
            uiStoreSetKv,
            uiStoreRemoveKv,
          },
        });
        await reloadUiStore();
      } else {
        if (mode === "runtime") {
          vi.stubGlobal("window", { __HERMES_RUNTIME__: { telemetryDisabled: true } });
        }
        __resetUiStoreForTests(seedState);
      }

      const originalNavDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
      if (mode === "webdriver") {
        vi.stubGlobal("navigator", { webdriver: true });
      } else if (mode === "env") {
        vi.stubEnv("VITE_HERMES_DISABLE_TELEMETRY", "1");
      } else if (mode === "prerelease") {
        vi.spyOn(buildInfo, "DESKTOP_VERSION", "get").mockReturnValue("1.1.0-qa.1");
      }

      if (toggleOffFirst) {
        expect(isTelemetryEnabled()).toBe(true);
        expect(canRecordTelemetry()).toBe(false);
        setTelemetryEnabledPreference(false, t0);
        if (storage === "native") {
          await vi.waitFor(() => expect(nativeKv[TELEMETRY_MONTHLY_ID_KEY]).toBeUndefined());
          expect(uiStoreSetKv.mock.calls).toEqual([[{ key: TELEMETRY_ENABLED_KEY, value: false }]]);
          uiStoreSetKv.mockClear();
        } else {
          await flushUiStore();
        }
        expect(isTelemetryEnabled()).toBe(false);
      }

      try {
        // Cover both an actual off/on transition and re-enable with stale keys.
        setTelemetryEnabledPreference(true, t0 + 1_000);
        if (storage === "native") {
          await vi.waitFor(() => expect(nativeKv[TELEMETRY_ENABLED_KEY]).toBe(true));
          expect(nativeKv[USAGE_MIN_ALLOWED_KEY]).toBeUndefined();
          expect(nativeKv[TOKEN_USAGE_LAST_REPORTED_KEY]).toBeUndefined();
          expect(nativeKv[TELEMETRY_LAST_PING_KEY]).toBeUndefined();
          expect(nativeKv[TELEMETRY_MONTHLY_ID_KEY]).toBeUndefined();
          expect(uiStoreSetKv).toHaveBeenCalledTimes(1);
          expect(uiStoreSetKv).toHaveBeenCalledWith({ key: TELEMETRY_ENABLED_KEY, value: true });
        } else {
          await flushUiStore();
        }

        expect(readUiValue(TELEMETRY_ENABLED_KEY, undefined)).toBe(true);
        expect(readUiValue(USAGE_MIN_ALLOWED_KEY, undefined)).toBeUndefined();
        expect(readUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, undefined)).toBeUndefined();
        expect(readUiValue(TELEMETRY_LAST_PING_KEY, undefined)).toBeUndefined();
        expect(readUiValue(TELEMETRY_MONTHLY_ID_KEY, undefined)).toBeUndefined();
        expect(isTelemetryEnabled()).toBe(true);
        expect(canRecordTelemetry()).toBe(false);
        expect(mockedFetch).not.toHaveBeenCalled();
      } finally {
        if (mode === "webdriver") {
          if (originalNavDescriptor) {
            Object.defineProperty(globalThis, "navigator", originalNavDescriptor);
          } else {
            vi.unstubAllGlobals();
          }
        }
      }
    },
  );

  it("P2: fails closed without throwing when navigator.webdriver getter throws", async () => {
    const end = Date.UTC(2026, 11, 28, 10, 0, 0);
    const originalDescriptor = Object.getOwnPropertyDescriptor(navigator, "webdriver");
    Object.defineProperty(navigator, "webdriver", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });

    try {
      expect(isTelemetryEnvironmentSuppressed()).toBe(true);
      expect(canRecordTelemetry()).toBe(false);
      expect(() => reportPromoClick("deepseek")).not.toThrow();
      expect(await sendTelemetryPingIfDue(end)).toBe(false);
      expect(mockedFetch).not.toHaveBeenCalled();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(navigator, "webdriver", originalDescriptor);
      } else {
        delete (navigator as unknown as Record<string, unknown>).webdriver;
      }
    }
  });
});
