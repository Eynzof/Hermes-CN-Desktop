import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "./query-client";
import { fetchExternalJSON } from "./transport";
import {
  __resetUiStoreForTests,
  enterDemoUiStore,
  exitDemoUiStore,
  readUiValue,
  writeUiValue,
} from "./ui-store";
import { readGlobalV3State, TELEMETRY_MONTHLY_ID_KEY } from "./telemetry-store";
import { __resetTelemetryGateForTests } from "./telemetry-gate";
import { __resetColdStartBucketForTests, captureColdStartBucketOnce, telemetryColdStartBucket } from "./telemetry-payloads";
import { __resetWebappAccessStatusForTests, fetchWebappAccessStatus } from "./webapp-access-api";
import {
  __resetFeatureTelemetryForTests,
  flushFeatureTelemetryBucket,
  recordFeatureUsed,
  recordFeatureVisit,
  resolveRouteFeatureId,
  setFeatureConfigured,
  snapshotFeatureTelemetryForReport,
  TELEMETRY_FEATURE_BUCKET_KEY,
  TELEMETRY_FEATURE_FLUSH_INTERVAL_MS,
  TELEMETRY_FEATURE_GROUPS,
  TELEMETRY_FEATURE_IDS,
  TELEMETRY_FEATURE_LAST_REPORTED_KEY,
  toItemCountBucket,
  toProfileCountBucket,
  type TelemetryFeatureId,
} from "./telemetry-features";
import { collectReadOnlyCapabilitySnapshot } from "./telemetry-snapshot";
import {
  __resetStabilityTelemetryForTests,
  classifyFrontendBoundaryError,
  classifyMirrorSource,
  classifyTurnError,
  markSoftwareUpdateCheckRequested,
  observeSoftwareUpdateTransition,
  recordStabilityError,
  snapshotStabilityErrorsForReport,
  TELEMETRY_STABILITY_BUCKET_KEY,
} from "./telemetry-stability";
import {
  buildFeatureUsageTelemetryPayload,
  buildStabilityTelemetryPayload,
  buildTelemetryPayload,
  buildUpdateOutcomePayload,
  PING_INTERVAL_MS,
  reportUpdateOutcome,
  sanitizeTelemetryVersion,
  sendFeatureUsageTelemetryIfDue,
  sendStabilityTelemetryIfDue,
  setTelemetryEnabledPreference,
  TELEMETRY_ENABLED_KEY,
  TELEMETRY_SCHEMA_VERSION,
  telemetryConnectionMode,
} from "./telemetry";
import { trackDemoModeEntryClick } from "./telemetry-hooks";
import { INITIAL_UPDATE_STATE } from "./software-update";
import { __resetDemoFlagForTests, setDemoModeSnapshotInternal } from "@/demo/flag";
import { createSessionFolder } from "./session-folders";
import { createWorkspaceProject } from "./workspaces";

vi.mock("./transport", () => ({
  fetchExternalJSON: vi.fn(),
}));

const mockedFetch = vi.mocked(fetchExternalJSON);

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
  __resetDemoFlagForTests();
  __resetUiStoreForTests({});
  __resetTelemetryGateForTests();
  __resetFeatureTelemetryForTests();
  __resetStabilityTelemetryForTests();
  __resetColdStartBucketForTests();
  __resetWebappAccessStatusForTests();
  queryClient.clear();
  mockedFetch.mockReset();
  mockedFetch.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  __resetDemoFlagForTests();
  __resetTelemetryGateForTests();
  __resetFeatureTelemetryForTests();
  __resetStabilityTelemetryForTests();
  __resetColdStartBucketForTests();
  __resetWebappAccessStatusForTests();
  queryClient.clear();
});

describe("51-feature catalog parity with hermes-hub-infra", () => {
  it("contains exact 51 closed-enum feature IDs and 6 group cardinalities", () => {
    expect(TELEMETRY_FEATURE_IDS).toHaveLength(51);
    const counts: Record<string, number> = {};
    for (const id of TELEMETRY_FEATURE_IDS) {
      const group = TELEMETRY_FEATURE_GROUPS[id];
      counts[group] = (counts[group] ?? 0) + 1;
    }
    expect(counts).toEqual({
      workbench: 15,
      collab: 6,
      im: 7,
      extensions: 5,
      capabilities: 10,
      system: 8,
    });
  });

  it("clamps counts to 0..9999, validates buckets, and ignores unknown IDs", () => {
    recordFeatureUsed("unknown_evil_feature" as TelemetryFeatureId);
    for (let i = 0; i < 3; i += 1) recordFeatureUsed("im_feishu", "2-5");
    recordFeatureVisit("im_feishu");
    setFeatureConfigured("im_feishu", true, "1");

    const { items } = snapshotFeatureTelemetryForReport();
    expect(items).toEqual([
      {
        feature_id: "im_feishu",
        feature_group: "im",
        used_count: 3,
        visit_count: 1,
        configured: true,
        item_count_bucket: "1",
      },
    ]);

    const clamped = buildFeatureUsageTelemetryPayload({
      deviceId: "dev-1",
      features: [
        { feature_id: "kanban", feature_group: "collab", used_count: 99_999, visit_count: -5, configured: false },
        { feature_id: "kanban", feature_group: "collab", used_count: 1, visit_count: 1, configured: true },
      ],
    });
    expect(clamped.schema_version).toBe(3);
    expect(clamped.features).toEqual([
      {
        feature_id: "kanban",
        feature_group: "collab",
        used_count: 9999,
        visit_count: 0,
        configured: false,
      },
    ]);
    expect(JSON.stringify(clamped)).not.toContain("null");
  });

  it("maps coarse item & profile buckets accurately", () => {
    expect(toItemCountBucket(0)).toBe("0");
    expect(toItemCountBucket(1)).toBe("1");
    expect(toItemCountBucket(4)).toBe("2-5");
    expect(toItemCountBucket(8)).toBe("6+");
    expect(toProfileCountBucket(0)).toBeUndefined();
    expect(toProfileCountBucket(1)).toBe("1");
    expect(toProfileCountBucket(3)).toBe("2-3");
    expect(toProfileCountBucket(4)).toBe("4+");
  });
});

describe("throttled persistence & privacy/lifecycle guards", () => {
  it("throttles persistence into global monthly-id v3 store at 60s intervals with zero per-profile writes", () => {
    vi.useFakeTimers();
    recordFeatureUsed("skills");
    expect(readGlobalV3State().features).toBeUndefined();
    expect(readUiValue(TELEMETRY_FEATURE_BUCKET_KEY, null)).toBeNull();

    vi.advanceTimersByTime(TELEMETRY_FEATURE_FLUSH_INTERVAL_MS - 1);
    expect(readGlobalV3State().features).toBeUndefined();

    vi.advanceTimersByTime(1);
    expect(readGlobalV3State().features).toEqual({
      skills: { used: 1, visit: 0, configured: false },
    });
    expect(readUiValue(TELEMETRY_FEATURE_BUCKET_KEY, null)).toBeNull();
  });

  it("performs ZERO writes in Demo Mode (H258) while preserving pre-entry demo_mode click and pending timeout across real Demo overlay round-trip", () => {
    // Pending stability timeout + Demo Mode click before entering real Demo overlay.
    recordStabilityError("turn_error", "turn_timeout");
    trackDemoModeEntryClick();
    expect(readGlobalV3State().features).toEqual({
      demo_mode: { used: 1, visit: 0, configured: false },
    });
    expect(readGlobalV3State().stability).toEqual([
      { category: "turn_error", error_code: "turn_timeout", count: 1 },
    ]);

    // Inside real Demo overlay + active flag: all record/set/flush/toggle calls are strict no-ops.
    enterDemoUiStore({}, []);
    const spySetKv = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: { guideState: "completed", backendReady: true },
      hermesDesktop: { uiStoreSetKv: spySetKv },
    });
    setDemoModeSnapshotInternal({ active: true });
    recordFeatureUsed("chat_standard");
    recordFeatureVisit("kanban");
    setFeatureConfigured("mcp", true, "2-5");
    trackDemoModeEntryClick();
    recordStabilityError("frontend_boundary", "render_error");
    setTelemetryEnabledPreference(false);
    flushFeatureTelemetryBucket();

    expect(spySetKv).not.toHaveBeenCalled();
    setDemoModeSnapshotInternal({ active: false });
    exitDemoUiStore();
    expect(snapshotFeatureTelemetryForReport().items).toEqual([
      { feature_id: "demo_mode", feature_group: "system", used_count: 1, visit_count: 0, configured: false },
    ]);
    expect(snapshotStabilityErrorsForReport().errors).toEqual([
      { category: "turn_error", error_code: "turn_timeout", count: 1 },
    ]);
  });

  it("blocks recording while guideState is pending or telemetry is disabled", () => {
    vi.stubGlobal("window", { __HERMES_RUNTIME__: { guideState: "pending" } });
    recordFeatureUsed("chat_standard");
    flushFeatureTelemetryBucket();
    expect(readGlobalV3State().features).toBeUndefined();

    vi.stubGlobal("window", { __HERMES_RUNTIME__: { guideState: "completed" } });
    writeUiValue(TELEMETRY_ENABLED_KEY, false);
    recordFeatureUsed("chat_standard");
    flushFeatureTelemetryBucket();
    expect(readGlobalV3State().features).toBeUndefined();
  });

  it("immediately wipes memory + persisted global feature & stability buckets on opt-out and respects toggleEpoch", async () => {
    const start = 10_000_000;
    const end = start + PING_INTERVAL_MS;
    writeUiValue("hermes.telemetry-usage-min-allowed-at", start);
    recordFeatureUsed("chat_standard");
    recordFeatureVisit("kanban");
    recordStabilityError("ws_disconnect", "ws_connection_lost");
    flushFeatureTelemetryBucket();
    expect(readGlobalV3State().features).toBeTruthy();

    let releasePost!: () => void;
    mockedFetch.mockReturnValueOnce(new Promise<unknown>((resolve) => { releasePost = () => resolve({}); }));
    const inFlight = sendFeatureUsageTelemetryIfDue(end);
    await vi.waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));

    // User opts out while POST is in flight.
    setTelemetryEnabledPreference(false, end + 10);
    expect(readUiValue(TELEMETRY_MONTHLY_ID_KEY, null)).toBeNull();
    expect(readUiValue(TELEMETRY_FEATURE_BUCKET_KEY, null)).toBeNull();
    expect(readUiValue(TELEMETRY_FEATURE_LAST_REPORTED_KEY, null)).toBeNull();
    expect(readUiValue(TELEMETRY_STABILITY_BUCKET_KEY, null)).toBeNull();

    releasePost();
    await inFlight;

    // Must NOT restore cleared buckets or advance cursor after opt-out.
    expect(readUiValue(TELEMETRY_MONTHLY_ID_KEY, null)).toBeNull();
    expect(readGlobalV3State().featureLastSentAt).toBeUndefined();
  });

  it("preserves mid-flight feature counts recorded while POST is pending and clears flushed counts on 200", async () => {
    const start = 20_000_000;
    const end = start + PING_INTERVAL_MS;
    writeUiValue("hermes.telemetry-usage-min-allowed-at", start);
    recordFeatureUsed("skills");
    recordFeatureUsed("skills");
    setFeatureConfigured("skills", true, "2-5");

    let releasePost!: () => void;
    mockedFetch.mockReturnValueOnce(new Promise<unknown>((resolve) => { releasePost = () => resolve({}); }));
    const pending = sendFeatureUsageTelemetryIfDue(end);
    await vi.waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));

    // User triggers another skills action while POST is in flight.
    recordFeatureUsed("skills");

    releasePost();
    expect(await pending).toBe(true);

    const posted = JSON.parse(String(mockedFetch.mock.calls[0]![1]?.body));
    expect(posted.event).toBe("feature_usage_daily");
    expect(posted.schema_version).toBe(TELEMETRY_SCHEMA_VERSION);
    expect(posted.features).toEqual([
      expect.objectContaining({
        feature_id: "skills",
        feature_group: "extensions",
        used_count: 2,
        visit_count: 0,
        configured: true,
        item_count_bucket: "2-5",
      }),
    ]);

    // Mid-flight event (+1) and configured state remain for the next 24h window.
    expect(snapshotFeatureTelemetryForReport().items).toEqual([
      {
        feature_id: "skills",
        feature_group: "extensions",
        used_count: 1,
        visit_count: 0,
        configured: true,
        item_count_bucket: "2-5",
      },
    ]);
    expect(readGlobalV3State().featureLastSentAt).toBe(end);
    expect(readUiValue(TELEMETRY_FEATURE_LAST_REPORTED_KEY, null)).toBeNull();
  });
});

describe("canonical route visit mapper & read-only capability snapshot", () => {
  it("maps canonical routes without retaining dynamic IDs, paths, or query params", () => {
    expect(resolveRouteFeatureId("/")).toBe("chat_standard");
    expect(resolveRouteFeatureId("/tasks/secret-session-123?panel=files")).toBe("chat_standard");
    expect(resolveRouteFeatureId("/projects/%2FUsers%2Fsecret%2Frepo")).toBe("projects");
    expect(resolveRouteFeatureId("/groups/room-private-99")).toBe("groups_chat");
    expect(resolveRouteFeatureId("/kanban")).toBe("kanban");
    expect(resolveRouteFeatureId("/im/feishu?tab=advanced")).toBe("im_feishu");
    expect(resolveRouteFeatureId("/im/weixin")).toBe("im_weixin");
    expect(resolveRouteFeatureId("/im/dingtalk")).toBe("im_dingtalk");
    expect(resolveRouteFeatureId("/im/wecom")).toBe("im_wecom");
    expect(resolveRouteFeatureId("/im/qq")).toBe("im_qq");
    expect(resolveRouteFeatureId("/mobile-access")).toBe("mobile_web_access");
    expect(resolveRouteFeatureId("/openviking")).toBe("memory_external");
    expect(resolveRouteFeatureId("/unknown-page")).toBeNull();
  });

  it("extracts coarse configured flags & 24h IM usage from cached stores with zero PII", () => {
    const now = Date.UTC(2026, 11, 30, 8, 0, 0);
    createSessionFolder({ name: "My Secret Folder" });
    createWorkspaceProject("Top Secret Repo", ["/Users/alice/secret-repo"]);
    queryClient.setQueryData(["profiles"], [{ name: "default" }, { name: "work-secret" }]);
    queryClient.setQueryData(["skills", "default"], [{ name: "my-private-skill", enabled: true }]);
    queryClient.setQueryData(["mcp-servers-full", "default"], [{ name: "corp-internal-mcp", enabled: true }]);
    queryClient.setQueryData(["status", "default"], {
      gateway_platforms: { "default:feishu": { connected: true } },
    });
    queryClient.setQueryData(["sessions", "default"], {
      sessions: [
        { id: "s-feishu-1", source: "feishu", ended_at: now - 3_600_000 },
        { id: "s-mobile-1", source: "local", last_client_kind: "mobile", ended_at: now - 1_800_000 },
      ],
    });

    const { profileCountBucket } = collectReadOnlyCapabilitySnapshot(now);
    expect(profileCountBucket).toBe("2-3");

    const payload = buildFeatureUsageTelemetryPayload({
      deviceId: "dev-monthly-id",
      features: snapshotFeatureTelemetryForReport().items,
      profileCountBucket,
    });
    const rawJson = JSON.stringify(payload);
    expect(rawJson).not.toMatch(/Secret|alice|work-secret|my-private-skill|corp-internal-mcp|s-feishu-1/i);
    expect(rawJson).not.toContain("null");
    expect(payload.features).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ feature_id: "chat_folders", configured: true }),
        expect.objectContaining({ feature_id: "projects", configured: true }),
        expect.objectContaining({ feature_id: "profiles_multi", configured: true, item_count_bucket: "2-5" }),
        expect.objectContaining({ feature_id: "skills", configured: true, item_count_bucket: "1" }),
        expect.objectContaining({ feature_id: "mcp", configured: true, item_count_bucket: "1" }),
        expect.objectContaining({ feature_id: "im_feishu", configured: true, used_count: 1 }),
        expect.objectContaining({ feature_id: "mobile_web_access", used_count: 1 }),
      ]),
    );
  });
});

describe("update_outcome, stability_daily, and server protocol sanitization", () => {
  it("sanitizes versions and rejects IP literals and arbitrary custom labels", () => {
    expect(sanitizeTelemetryVersion("1.0.9")).toBe("1.0.9");
    expect(sanitizeTelemetryVersion("runtime-v1.0.3-cn.17")).toBe("v1.0.3-cn.17");
    expect(sanitizeTelemetryVersion("2026.12.29.1")).toBe("2026.12.29.1");
    expect(sanitizeTelemetryVersion("10.1.2.3")).toBe("unknown");
    expect(sanitizeTelemetryVersion("1.0.9-10.0.0.1")).toBe("unknown");
    expect(sanitizeTelemetryVersion("private-build")).toBe("unknown");
    expect(sanitizeTelemetryVersion("—")).toBe("unknown");
  });

  it("maps desktop managed connectionMode to server closed-enum 'local'", () => {
    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: { platform: "tauri", connectionMode: "managed", hostArch: "arm64", kernelVersion: "runtime-v1.0.3-cn.17", backendReady: true },
    });
    expect(telemetryConnectionMode()).toBe("local");
    const ping = buildTelemetryPayload("ping", "dev-1", undefined, {
      install_kind: "installed",
      connection_mode: telemetryConnectionMode(),
      arch: "arm64",
      core_version: "runtime-v1.0.3-cn.17",
      cold_start_bucket: "1_3s",
      bootstrap_outcome: "success",
    });
    expect(ping).toMatchObject({
      event: "ping",
      schema_version: 3,
      install_kind: "installed",
      connection_mode: "local",
      arch: "arm64",
      core_version: "v1.0.3-cn.17",
      cold_start_bucket: "1_3s",
      bootstrap_outcome: "success",
    });
  });

  it("observes software update transitions and emits closed-enum update_outcome payloads", () => {
    const downloading = {
      ...INITIAL_UPDATE_STATE,
      phase: "downloading" as const,
      currentComponent: "runtime",
      downloadSource: "https://cnb.cool/Eynzof/release.tar.gz",
      downloadedBytes: 5_242_880,
    };
    expect(observeSoftwareUpdateTransition(INITIAL_UPDATE_STATE, downloading, 1_000)).toBeNull();
    const ready = { ...downloading, phase: "ready" as const, downloadedBytes: 10_485_760 };
    const outcome = observeSoftwareUpdateTransition(downloading, ready, 6_500);
    expect(outcome).toEqual({
      component: "runtime",
      stage: "download",
      outcome: "success",
      mirrorSource: "https://cnb.cool/Eynzof/release.tar.gz",
      durationMs: 5_500,
      bytes: 10_485_760,
    });
    expect(classifyMirrorSource("https://cnb.cool/x")).toBe("cnb");
    expect(classifyMirrorSource("https://desktop.hermesagent.org.cn/x")).toBe("r2");
    expect(classifyMirrorSource("https://github.com/Eynzof/x")).toBe("github");
    expect(classifyMirrorSource("https://hermes-hub.wanderminds.cn/x")).toBe("hub");

    const wire = buildUpdateOutcomePayload(outcome!, "dev-1");
    expect(wire).toMatchObject({
      event: "update_outcome",
      schema_version: 3,
      component: "runtime",
      stage: "download",
      outcome: "success",
      mirror_source: "cnb",
      duration_ms: 5_500,
      bytes: 10_485_760,
    });
    expect("error_code" in (wire ?? {})).toBe(false);

    reportUpdateOutcome(outcome!);
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });

  it("caps stability_daily at 16 closed-enum error codes with zero stack traces or raw messages", async () => {
    expect(classifyFrontendBoundaryError(new TypeError("Cannot read user secret token"))).toBe("type_error");
    expect(classifyTurnError("HTTP 429 rate limit exceeded for sk-secret")).toBe("turn_rate_limit");

    recordStabilityError("frontend_boundary", "TypeError: /Users/alice/secret.ts:12");
    recordStabilityError("ws_disconnect", "ws_connection_lost");
    recordStabilityError("ws_disconnect", "ws_connection_lost");
    recordStabilityError("ws_disconnect", "ws_dial_failed");

    const snap = snapshotStabilityErrorsForReport();
    expect(snap.errors).toEqual([
      { category: "ws_disconnect", error_code: "ws_connection_lost", count: 2 },
      { category: "frontend_boundary", error_code: "unknown_error", count: 1 },
      { category: "ws_disconnect", error_code: "ws_dial_failed", count: 1 },
    ]);

    const start = 30_000_000;
    const end = start + PING_INTERVAL_MS;
    writeUiValue("hermes.telemetry-usage-min-allowed-at", start);
    expect(await sendStabilityTelemetryIfDue(end)).toBe(true);
    const posted = JSON.parse(String(mockedFetch.mock.calls[0]![1]?.body));
    expect(posted).toMatchObject({
      event: "stability_daily",
      schema_version: 3,
      errors: [
        { category: "ws_disconnect", error_code: "ws_connection_lost", count: 2 },
        { category: "frontend_boundary", error_code: "unknown_error", count: 1 },
        { category: "ws_disconnect", error_code: "ws_dial_failed", count: 1 },
      ],
    });
    expect(JSON.stringify(posted)).not.toMatch(/alice|secret/i);

    // Flushed errors cleared after 200.
    expect(snapshotStabilityErrorsForReport().errors).toEqual([]);
    expect(buildStabilityTelemetryPayload({ deviceId: "d", errors: [] })).toBeNull();
  });

  it("reads real typed caches, resets removed IM flags, includes old-started active sessions, skips undated sessions, and never migrates legacy folders", () => {
    const now = Date.UTC(2026, 11, 30, 12, 0, 0);
    // Legacy workspace present without sessionFolders key: snapshot must NOT write sessionFolders!
    createWorkspaceProject("Legacy Project", ["/Users/alice/legacy"]);
    expect(readUiValue("hermes-cn-ui.sessionFolders.v1", null)).toBeNull();

    setFeatureConfigured("im_weixin", true, "1");
    queryClient.setQueryData(["agents", "roster"], [
      { name: "default", uiMeta: {} },
      { name: "writer-bot", uiMeta: { "hermes-bots": { title: "Writer" } } },
    ]);
    queryClient.setQueryData(["oauth-providers", "default"], [
      { id: "openai-codex", status: { logged_in: true } },
    ]);
    queryClient.setQueryData(["plugins-hub", "default"], {
      plugins: [{ id: "p1", runtime_status: "enabled" }, { id: "p2", runtime_status: "disabled" }],
    });
    queryClient.setQueryData(["status", "default"], {
      gateway_platforms: { "default:feishu": { connected: true } },
    });
    queryClient.setQueryData(["sessions", "default"], {
      sessions: [
        // Started 3 days ago, active 1 minute ago -> MUST be counted!
        { id: "s-feishu-old-active", source: "feishu", started_at: Math.floor((now - 3 * 86_400_000) / 1000), last_active: Math.floor((now - 60_000) / 1000) },
        // Undated DingTalk session -> MUST be skipped!
        { id: "s-dingtalk-undated", source: "dingtalk" },
      ],
    });

    collectReadOnlyCapabilitySnapshot(now);
    // Zero migration write side effects!
    expect(readUiValue("hermes-cn-ui.sessionFolders.v1", null)).toBeNull();

    const byId = new Map(snapshotFeatureTelemetryForReport().items.map((i) => [i.feature_id, i]));
    expect(byId.get("agents_multi")).toMatchObject({ configured: true, item_count_bucket: "1" });
    expect(byId.get("model_oauth_sub")).toMatchObject({ configured: true, item_count_bucket: "1" });
    expect(byId.get("plugins")).toMatchObject({ configured: true, item_count_bucket: "1" });
    expect(byId.get("im_feishu")).toMatchObject({ configured: true, used_count: 1 });
    // Removed Weixin flag was reset on authoritative status snapshot!
    expect(byId.get("im_weixin")).toBeUndefined();
    // Undated DingTalk session was skipped!
    expect(byId.get("im_dingtalk")).toBeUndefined();
  });

  it("carries requested check component, follows same-phase switches, enforces eligible start & closed update error_code, captures cold_start once, and survives partial window", () => {
    // Requested runtime check attributes cleanly even when native state has empty targets.
    markSoftwareUpdateCheckRequested("runtime");
    const checking = { ...INITIAL_UPDATE_STATE, phase: "checking" as const };
    expect(observeSoftwareUpdateTransition(INITIAL_UPDATE_STATE, checking, 1_000)).toBeNull();
    expect(observeSoftwareUpdateTransition(checking, { ...INITIAL_UPDATE_STATE, phase: "idle" }, 1_800)).toMatchObject({
      component: "runtime",
      stage: "check",
      outcome: "success",
      durationMs: 800,
    });

    // Same-phase component switch: downloading runtime -> downloading ui -> error on ui.
    const dlRuntime = { ...INITIAL_UPDATE_STATE, phase: "downloading" as const, currentComponent: "runtime", downloadedBytes: 100 };
    const dlUi = { ...dlRuntime, currentComponent: "ui", downloadedBytes: 50 };
    const errUi = { ...dlUi, phase: "error" as const, error: { code: "sha256_mismatch", message: "bad", detail: "" } };
    expect(observeSoftwareUpdateTransition(INITIAL_UPDATE_STATE, dlRuntime, 2_000)).toBeNull();
    expect(observeSoftwareUpdateTransition(dlRuntime, dlUi, 3_000)).toMatchObject({
      component: "runtime",
      stage: "download",
      outcome: "success",
      durationMs: 1_000,
    });
    expect(observeSoftwareUpdateTransition(dlUi, errUi, 4_000)).toMatchObject({
      component: "ui",
      stage: "download",
      outcome: "failed",
      errorCode: "update_verify_failed",
    });

    // Opt-out invalidates active stage so re-enable cannot emit stale terminal outcome.
    expect(observeSoftwareUpdateTransition(INITIAL_UPDATE_STATE, dlRuntime, 5_000)).toBeNull();
    setTelemetryEnabledPreference(false, 5_100);
    setTelemetryEnabledPreference(true, 5_200);
    expect(observeSoftwareUpdateTransition(dlRuntime, { ...dlRuntime, phase: "ready" }, 6_000)).toBeNull();

    // Closed update_outcome error_code allowlist rejects arbitrary project slugs.
    const wire = buildUpdateOutcomePayload(
      { component: "ui", stage: "download", outcome: "failed", durationMs: 10, bytes: 0, errorCode: "project_acme_secret_slug" },
      "dev-1",
    );
    expect(wire?.error_code).toBe("update_unknown_error");

    // Cold-start bucket captured once at readiness (does not change on day-2 performance.now()).
    const perfSpy = vi.spyOn(performance, "now").mockReturnValueOnce(1_500).mockReturnValueOnce(90_000_000);
    try {
      expect(captureColdStartBucketOnce()).toBe("1_3s");
      expect(captureColdStartBucketOnce()).toBe("1_3s");
      expect(telemetryColdStartBucket()).toBe("1_3s");
    } finally {
      perfSpy.mockRestore();
    }

    // Partial window without addEventListener must not throw synchronously.
    vi.stubGlobal("window", { __HERMES_RUNTIME__: { guideState: "completed" } });
    expect(() => recordFeatureUsed("kanban")).not.toThrow();
    expect(() => recordStabilityError("ws_disconnect", "ws_connection_lost")).not.toThrow();
    expect(typeof fetchWebappAccessStatus).toBe("function");
  });
});
