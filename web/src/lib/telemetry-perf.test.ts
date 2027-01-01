// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetDemoFlagForTests, setDemoModeSnapshotInternal } from "@/demo/flag";
import * as build from "./build-info";
import { fetchExternalJSON } from "./transport";
import * as ui from "./ui-store";
import {
  __resetTelemetryGateForTests, __setDesktopIdentityForTests, setTelemetryRouteContext,
} from "./telemetry-gate";
import {
  readGlobalV3State, TELEMETRY_MONTHLY_ID_KEY, telemetryUtcDay, USAGE_MIN_ALLOWED_KEY,
  TELEMETRY_OVERSIZE_COOLDOWN_MS, TELEMETRY_RETRY_BASE_MS, updateGlobalV3State,
} from "./telemetry-store";
import {
  buildPerfTelemetryPayload, MAX_TELEMETRY_BODY_BYTES, PING_INTERVAL_MS,
  sendPerfTelemetryIfDue, setTelemetryEnabledPreference,
} from "./telemetry";
import {
  B_MEM, B_STARTUP, B_UI, bucketIndex, clearPerfTelemetryState, flushPerfTelemetryBucket,
  measurePerfRequest, normalizePerfApiScope, PERF_METRICS, recordPerf,
} from "./telemetry-perf";
import {
  addPerfSample, validatePendingPerfBatch, validatePerfMetrics, type PerfId, type PerfMetric,
} from "./telemetry-perf-contract";

vi.mock("./transport", () => ({ fetchExternalJSON: vi.fn() }));

const post = vi.mocked(fetchExternalJSON);
const now = Date.UTC(2027, 0, 3, 12);
const floor = now - PING_INTERVAL_MS;
const row: PerfMetric = { m: "frame_jank_ms", s: "active", n: 2, sum: 67, b: [[1, 1], [3, 1]] };
const pending = { batchId: "local", periodStartMs: floor, periodEndMs: now, metrics: [row] };

beforeEach(() => {
  __resetTelemetryGateForTests();
  __resetDemoFlagForTests();
  ui.__resetUiStoreForTests({ [USAGE_MIN_ALLOWED_KEY]: floor });
  clearPerfTelemetryState();
  post.mockReset().mockResolvedValue({});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  __resetDemoFlagForTests();
  __resetTelemetryGateForTests();
  clearPerfTelemetryState();
  delete window.__HERMES_RUNTIME__;
});

describe("perf-contract-v1", () => {
  it("uses every frozen finite edge as an inclusive lower bound", () => {
    expect(B_STARTUP).toEqual([200,500,1000,1500,2000,3000,4000,5000,7000,10000,15000,20000,30000,45000,60000,90000,120000,180000]);
    expect(B_UI).toEqual([16,33,50,100,150,200,300,500,750,1000,1500,1800,2500,4000,7000,15000,30000]);
    expect(B_MEM).toEqual([128,256,384,512,768,1024,1536,2048,3072,4096,6144]);
    for (const scheme of [B_STARTUP, B_UI, B_MEM]) {
      expect(bucketIndex(scheme, 0)).toBe(0);
      scheme.forEach((edge, i) => {
        expect(bucketIndex(scheme, edge - 0.1)).toBe(i);
        expect(bucketIndex(scheme, edge)).toBe(i + 1);
      });
      expect(bucketIndex(scheme, Number.MAX_SAFE_INTEGER)).toBe(scheme.length);
    }
  });

  it("admits exactly the dictionary pairs, sparse sorted counts and bounded wire fields", () => {
    const metrics: PerfMetric[] = [];
    expect(Object.keys(PERF_METRICS)).toHaveLength(14);
    for (const [id, { edges, scopes }] of Object.entries(PERF_METRICS)) {
      for (const s of scopes) {
        for (const edge of [0, ...edges].reverse()) addPerfSample(metrics, id as PerfId, s, edge);
      }
    }
    expect(metrics).toHaveLength(72);
    const payload = buildPerfTelemetryPayload("test", { ...pending, metrics })!;
    expect(payload.metrics).toHaveLength(72);
    expect(new TextEncoder().encode(JSON.stringify(payload)).length).toBeLessThanOrEqual(MAX_TELEMETRY_BODY_BYTES);
    expect(JSON.stringify(payload)).not.toContain("null");
    for (const metric of payload.metrics) {
      expect(metric.b.reduce((total, [, count]) => total + count, 0)).toBe(metric.n);
      expect(metric.b.every(([idx], i) => idx === i)).toBe(true);
      expect(Object.keys(metric)).toEqual(["m", "s", "n", "sum", "b"]);
    }
    expect(Object.keys(payload).sort()).toEqual([
      "app_version", "catalog_version", "connection_mode", "device_id", "event", "install_kind", "locale",
      "metrics", "os", "period_end_ms", "period_start_ms", "schema_version",
    ]);
    expect(payload).toMatchObject({ event: "perf_daily", schema_version: 3, period_start_ms: floor, period_end_ms: now });
  });

  it("rejects corrupted local rows, duplicate pairs, out-of-range counts and batch injection", () => {
    for (const bad of [
      null, [], [row, row], Array(81).fill(row), [{ ...row, path: "secret" }], [{ ...row, s: "main" }],
      [{ ...row, m: "constructor" }], [{ ...row, n: 3 }], [{ ...row, sum: null }], [{ ...row, sum: 10_000_000_001 }],
      [{ ...row, b: [[0, 1], [0, 1]] }], [{ ...row, b: [[3, 1], [1, 1]] }], [{ ...row, b: [[18, 2]] }],
      [{ ...row, b: [[0, 0], [1, 2]] }], [{ ...row, b: [[1, 2, 3]] }], [{ ...row, n: 1_000_001, b: [[1, 1_000_001]] }],
    ]) expect(validatePerfMetrics(bad)).toBeNull();
    expect(validatePendingPerfBatch({ ...pending, secret: "x" })).toBeNull();
    expect(validatePendingPerfBatch({ ...pending, periodStartMs: now + 1 })).toBeNull();
    expect(validatePendingPerfBatch(pending, { minAllowedMs: floor + 1 })).toBeNull();
    expect(validatePendingPerfBatch(pending, { maxEndMs: now - 1 })).toBeNull();
    const metrics = [{ ...row, n: 1_000_000, b: [[0, 1_000_000] as [number, number]] }];
    addPerfSample(metrics, row.m, row.s, 5);
    expect(metrics[0]?.n).toBe(1_000_000);
  });

  it("normalizes only local API groups and never records a cancelled request", async () => {
    for (const group of ["skills","models","memory","mcp","plugins","kanban","artifacts","projects","profiles"]) {
      expect(normalizePerfApiScope(`/api/${group}/private?token=secret`)).toBe(`api_${group}`);
    }
    expect(normalizePerfApiScope("/api/version?x=secret")).toBe("api_version");
    expect(normalizePerfApiScope("/api/sessions/?id=private")).toBe("api_sessions_list");
    expect(normalizePerfApiScope("/api/sessions/private#secret")).toBe("api_session_detail");
    expect(normalizePerfApiScope("/v1/memories/private")).toBe("api_memory");
    expect(normalizePerfApiScope("https://example.org/api/models")).toBe("api_other");
    await expect(measurePerfRequest("/api/sessions/private", null, async () => {
      throw new DOMException("private", "AbortError");
    })).rejects.toMatchObject({ name: "AbortError" });
    await measurePerfRequest("/api/unknown/private?token=secret", null, async () => 42);
    flushPerfTelemetryBucket(now);
    expect(readGlobalV3State().perf).toEqual([expect.objectContaining({ n: 1, s: "api_other" })]);
    expect(JSON.stringify(readGlobalV3State())).not.toMatch(/private|secret|unknown/);
  });
});

describe("perf_daily lifecycle", () => {
  it("skips empty batches and waits for persistence before the only POST", async () => {
    expect(await sendPerfTelemetryIfDue(now)).toBe(false);
    recordPerf("route_load_ms", "memory", 501);
    const write = vi.spyOn(ui, "writeUiValueDurable").mockResolvedValueOnce(false);
    expect(await sendPerfTelemetryIfDue(now)).toBe(false);
    expect(post).not.toHaveBeenCalled();
    write.mockRestore();
    post.mockImplementationOnce(async () => {
      expect(readGlobalV3State().perfPending?.metrics[0]?.s).toBe("memory");
      recordPerf("route_load_ms", "skills", 123);
      flushPerfTelemetryBucket(now);
      return {};
    });
    expect(await Promise.all([sendPerfTelemetryIfDue(now), sendPerfTelemetryIfDue(now)])).toEqual([true, true]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![1]).toMatchObject({ expectedStatus: 200, method: "POST" });
    const posted = JSON.parse(String(post.mock.calls[0]![1]?.body));
    expect(posted.metrics).toEqual([{ m: "route_load_ms", s: "memory", n: 1, sum: 501, b: [[8, 1]] }]);
    const state = readGlobalV3State();
    expect(state.perf).toEqual([expect.objectContaining({ s: "skills" })]);
    expect(state.perfLastSentAt).toBe(now);
    expect(state.perfLastReceiptUtcDay).toBe(telemetryUtcDay(now));
    expect(state.perfPending).toBeUndefined();
    expect(await sendPerfTelemetryIfDue(now + 1)).toBe(false);
  });

  it("keeps a failed batch immutable and honors the receipt day across midnight", async () => {
    const end = now + 12 * 3600_000 - 10;
    const clock = vi.spyOn(Date, "now").mockReturnValue(end);
    recordPerf(row.m, row.s, 19);
    post.mockResolvedValueOnce({ ok: true });
    expect(await sendPerfTelemetryIfDue(end)).toBe(false);
    const frozen = readGlobalV3State().perfPending;
    expect(frozen).toBeDefined();
    expect(readGlobalV3State().perfLastSentAt).toBeUndefined();
    recordPerf(row.m, row.s, 55);
    expect(await sendPerfTelemetryIfDue(end + 1)).toBe(false);
    expect(readGlobalV3State().perfPending).toEqual(frozen);
    clock.mockReturnValue(end + TELEMETRY_RETRY_BASE_MS);
    expect(await sendPerfTelemetryIfDue(end + TELEMETRY_RETRY_BASE_MS)).toBe(true);
    expect(readGlobalV3State().perfLastReceiptUtcDay).toBe(telemetryUtcDay(end + PING_INTERVAL_MS));
    expect(await sendPerfTelemetryIfDue(end + PING_INTERVAL_MS)).toBe(false);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("compacts 413 by frequency after cooldown and carries omitted metrics forward", async () => {
    recordPerf("route_load_ms", "panel", 100);
    recordPerf(row.m, row.s, 17);
    recordPerf(row.m, row.s, 50);
    post.mockRejectedValueOnce(new Error("HTTP 413"));
    expect(await sendPerfTelemetryIfDue(now)).toBe(false);
    expect(readGlobalV3State().perfRetry?.oversizeHash).toBeTruthy();
    expect(await sendPerfTelemetryIfDue(now + 10)).toBe(false);
    expect(await sendPerfTelemetryIfDue(now + TELEMETRY_OVERSIZE_COOLDOWN_MS)).toBe(true);
    expect(JSON.parse(String(post.mock.calls[1]![1]?.body)).metrics).toEqual([row]);
    expect(readGlobalV3State().perf?.[0]?.s).toBe("panel");
  });

  it("clears pending and live samples even if an ACK arrives after opt-out", async () => {
    updateGlobalV3State(state => ({ ...state, perfPending: pending }), now);
    post.mockImplementationOnce(async () => {
      recordPerf(row.m, row.s, 20);
      setTelemetryEnabledPreference(false, now);
      return {};
    });
    expect(await sendPerfTelemetryIfDue(now)).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
    expect(ui.readUiValue(TELEMETRY_MONTHLY_ID_KEY, null)).toBeNull();
    recordPerf(row.m, row.s, 22);
    flushPerfTelemetryBucket(now);
    expect(readGlobalV3State()).toEqual({ version: 1 });
    setTelemetryEnabledPreference(true, now);
    flushPerfTelemetryBucket(now);
    expect(readGlobalV3State().perf).toBeUndefined();
    expect(readGlobalV3State().perfPending).toBeUndefined();
  });

  it.each(["demo", "guide", "pending", "qa", "rc", "webdriver", "disabled", "isolated", "dev", "opt-out"])(
    "does not sample or POST in %s", async mode => {
      if (mode === "demo") setDemoModeSnapshotInternal({ active: true });
      if (mode === "guide") setTelemetryRouteContext("/guide");
      if (mode === "pending") window.__HERMES_RUNTIME__ = { platform: "tauri", guideState: "pending" };
      if (mode === "qa" || mode === "rc") vi.spyOn(build, "DESKTOP_VERSION", "get").mockReturnValue(`1.0.0-${mode}.1`);
      if (mode === "webdriver") vi.stubGlobal("navigator", { webdriver: true });
      if (mode === "disabled") window.__HERMES_RUNTIME__ = { platform: "tauri", telemetryDisabled: true };
      if (mode === "isolated") __setDesktopIdentityForTests({ communityFeaturesEnabled: false, telemetryUrl: "" });
      if (mode === "dev") { vi.stubEnv("DEV", true); vi.stubEnv("VITEST", ""); }
      if (mode === "opt-out") setTelemetryEnabledPreference(false);
      recordPerf(row.m, row.s, 20);
      flushPerfTelemetryBucket(now);
      expect(await sendPerfTelemetryIfDue(now)).toBe(false);
      expect(readGlobalV3State().perf).toBeUndefined();
      expect(post).not.toHaveBeenCalled();
    },
  );
});
