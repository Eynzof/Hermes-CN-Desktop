// @vitest-environment jsdom
// Dedicated R1 P2 regression tests covering transport hardening, safe-int
// quarantine, backoff/oversize failure, Gateway deliberate reconnects, and
// React hook instrumentation boundaries (`useContextInventory`, `useGateway`).
import { createElement, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests, readUiValue, writeUiValue } from "./ui-store";
import {
  buildTelemetryPayload,
  buildTokenUsageTelemetryPayload,
  PING_INTERVAL_MS,
  sendFeatureUsageTelemetryIfDue,
  sendTelemetryPingIfDue,
  TELEMETRY_LAST_PING_KEY,
  TELEMETRY_MONTHLY_ID_KEY,
  TELEMETRY_RATE_LIMIT_BASE_MS,
  TELEMETRY_RETRY_BASE_MS,
  telemetryMonthlyId,
  telemetryMonth,
} from "./telemetry";
import { registerRemoteTelemetryProviderIds } from "./telemetry-dimensions";
import {
  __resetFeatureTelemetryForTests,
  recordFeatureUsed,
  snapshotFeatureTelemetryForReport,
} from "./telemetry-features";
import {
  __resetStabilityTelemetryForTests,
  snapshotStabilityErrorsForReport,
} from "./telemetry-stability";
import { __resetTelemetryGateForTests } from "./telemetry-gate";
import {
  trackChatPromptSubmission,
  trackCompletedTurnProvider,
  trackToolExecutionStart,
  trackToolsetConfigured,
} from "./telemetry-hooks";
import { readGlobalV3State } from "./telemetry-store";
import { queryClient as sharedQueryClient } from "./query-client";
import { useContextInventory } from "@/hooks/use-context-inventory";
import { useGateway } from "@/hooks/use-gateway";
import { fetchContextInventory } from "./context-inventory";
import { GatewayClient } from "./gateway-client";

const hoisted = vi.hoisted(() => ({
  fetchExternalJSON: vi.fn(),
}));

vi.mock("./transport", () => ({
  fetchExternalJSON: hoisted.fetchExternalJSON,
  fetchJSON: vi.fn(),
  putJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  patchJSON: vi.fn(),
  isRemoteConnection: () => false,
}));

vi.mock("./version-check", () => ({
  ensureBackendCompatible: vi.fn().mockResolvedValue(undefined),
  assertCompatible: vi.fn(),
  getVersionCheckState: () => ({ kind: "ok" }),
}));

vi.mock("./context-inventory", () => ({
  fetchContextInventory: vi.fn(),
  fetchContextItemText: vi.fn(),
}));

const mockedFetch = hoisted.fetchExternalJSON;
const mockedFetchContextInventory = vi.mocked(fetchContextInventory);

beforeEach(() => {
  __resetUiStoreForTests({});
  __resetTelemetryGateForTests();
  __resetFeatureTelemetryForTests();
  __resetStabilityTelemetryForTests();
  sharedQueryClient.clear();
  mockedFetch.mockReset();
  mockedFetch.mockResolvedValue({});
  mockedFetchContextInventory.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  __resetTelemetryGateForTests();
  __resetFeatureTelemetryForTests();
  __resetStabilityTelemetryForTests();
  sharedQueryClient.clear();
});

describe("R1 P2 transport & serialization hardening", () => {
  it("regenerates IP-shaped or oversized restored monthly device_id and folds IP providers to 'other'", () => {
    const now = Date.UTC(2026, 11, 28, 12, 0, 0);
    const month = telemetryMonth(now);
    writeUiValue(TELEMETRY_MONTHLY_ID_KEY, { month, id: "192.0.2.1" });
    const fixed = telemetryMonthlyId(now);
    expect(fixed).not.toBe("192.0.2.1");
    expect(fixed.length).toBeLessThanOrEqual(64);

    writeUiValue(TELEMETRY_MONTHLY_ID_KEY, { month, id: "x".repeat(40_000) });
    const fixed2 = telemetryMonthlyId(now);
    expect(fixed2.length).toBeLessThanOrEqual(64);

    // Even if an IP literal were ever passed to remote provider registry, serialization folds it.
    registerRemoteTelemetryProviderIds(["192.0.2.5", "valid-partner"]);
    const promo = buildTelemetryPayload("promo_click", fixed, "192.0.2.5");
    expect(promo.provider_id).toBe("other");
  });

  it("quarantines safe-integer overflowing token rows while preserving detail <= total invariant", () => {
    const turn = { scope: "delta" };
    const safeBig = Number.MAX_SAFE_INTEGER - 2;
    const payload = buildTokenUsageTelemetryPayload(
      [
        { id: "r1", sessionId: "s", model: "gpt-5", provider: "openai", tokensInput: safeBig, tokensOutput: 0, tokensTotal: safeBig, metadata: { turnUsage: turn } },
        // Second row would overflow MAX_SAFE_INTEGER + 3 -> quarantined!
        { id: "r2", sessionId: "s", model: "gpt-5", provider: "openai", tokensInput: 5, tokensOutput: 0, tokensTotal: 5, metadata: { turnUsage: turn } },
        // Third valid small row for another model still fits safely (sum = MAX_SAFE_INTEGER).
        { id: "r3", sessionId: "s", model: "deepseek-chat", provider: "deepseek", tokensInput: 1, tokensOutput: 1, tokensTotal: 2, metadata: { turnUsage: turn } },
      ],
      { deviceId: "dev-1", periodStartMs: 1_000, periodEndMs: 2_000 },
    );
    expect(payload).not.toBeNull();
    expect(Number.isSafeInteger(payload!.totals.total_tokens)).toBe(true);
    expect(payload!.totals.total_tokens).toBe(Number.MAX_SAFE_INTEGER);
    expect(payload!.totals.turns).toBe(2);
    const detailSum = payload!.models.reduce((acc, m) => acc + m.total_tokens, 0);
    expect(detailSum).toBeLessThanOrEqual(payload!.totals.total_tokens);
  });

  it("separates ping attempt from success and applies bounded backoff after 429/503/network errors", async () => {
    const t0 = Date.UTC(2026, 11, 28, 10, 0, 0);
    mockedFetch.mockRejectedValueOnce(new Error("HTTP 429: rate limited"));
    expect(await sendTelemetryPingIfDue(t0)).toBe(false);
    // Ping failure MUST NOT mark LAST_PING_KEY as succeeded.
    expect(readUiValue(TELEMETRY_LAST_PING_KEY, null)).toBeNull();

    // Wake 501ms later MUST be suppressed by 429 backoff (0 extra requests).
    expect(await sendTelemetryPingIfDue(t0 + 501)).toBe(false);
    expect(mockedFetch).toHaveBeenCalledTimes(1);

    // After 429 rate-limit backoff expires, ping retries and writes LAST_PING_KEY on 200.
    mockedFetch.mockResolvedValueOnce({});
    const retryAt = t0 + TELEMETRY_RATE_LIMIT_BASE_MS;
    expect(await sendTelemetryPingIfDue(retryAt)).toBe(true);
    expect(readUiValue(TELEMETRY_LAST_PING_KEY, 0)).toBe(retryAt);
  });

  it("treats local >32 KiB oversize and HTTP 413 as failed delivery without clearing bucket or repeating unchanged payload", async () => {
    const start = Date.UTC(2026, 11, 25, 10, 0, 0);
    const end = start + PING_INTERVAL_MS;
    writeUiValue("hermes.telemetry-usage-min-allowed-at", start);
    recordFeatureUsed("skills");

    // Simulate local >32 KiB byte length via TextEncoder spy: MUST fail with 0 HTTP calls & preserve live bucket.
    const origEncode = TextEncoder.prototype.encode;
    const encodeSpy = vi.spyOn(TextEncoder.prototype, "encode").mockImplementationOnce(function (this: TextEncoder, input?: string) {
      return new Uint8Array(40_000 + (input?.length ?? 0));
    });
    try {
      expect(await sendFeatureUsageTelemetryIfDue(end)).toBe(false);
    } finally {
      encodeSpy.mockRestore();
      void origEncode;
    }
    expect(mockedFetch).not.toHaveBeenCalled();
    expect(readGlobalV3State().featureLastSentAt).toBeUndefined();
    expect(snapshotFeatureTelemetryForReport().items).toEqual([
      expect.objectContaining({ feature_id: "skills", used_count: 1 }),
    ]);

    // Unchanged body hash is quarantined even after standard 5m backoff.
    expect(await sendFeatureUsageTelemetryIfDue(end + TELEMETRY_RETRY_BASE_MS)).toBe(false);
    expect(mockedFetch).not.toHaveBeenCalled();

    // Once payload changes (new activity recorded), HTTP 413 from server also fails without clearing pending batch.
    recordFeatureUsed("kanban");
    mockedFetch.mockRejectedValueOnce(new Error("HTTP 413: payload too large"));
    expect(await sendFeatureUsageTelemetryIfDue(end + TELEMETRY_RETRY_BASE_MS + 1)).toBe(false);
    expect(readGlobalV3State().featureLastSentAt).toBeUndefined();
    expect(readGlobalV3State().featurePending?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ feature_id: "skills", used_count: 1 }),
        expect.objectContaining({ feature_id: "kanban", used_count: 1 }),
      ]),
    );
    expect(await sendFeatureUsageTelemetryIfDue(end + 2 * TELEMETRY_RETRY_BASE_MS)).toBe(false);
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });
});

describe("R1 P2 instrumentation boundaries & Gateway disconnect attribution", () => {
  it("counts useContextInventory open ONCE even when queryFn polls 4 times while building", async () => {
    vi.useFakeTimers();
    mockedFetchContextInventory.mockResolvedValue({ status: "building", sessionId: "session-1" });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);

    const inspector = {
      key: "session-1",
      resolveSession: async () => "session-1",
    };

    const { rerender, unmount } = renderHook(
      ({ open }: { open: boolean }) => useContextInventory(inspector, open, false),
      { initialProps: { open: false }, wrapper },
    );

    expect(snapshotFeatureTelemetryForReport().items).toEqual([]);

    rerender({ open: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_200);
    });

    // Polling fired multiple times, but opening the inspector counted ONCE.
    expect(mockedFetchContextInventory.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(snapshotFeatureTelemetryForReport().items).toEqual([
      expect.objectContaining({ feature_id: "model_context", used_count: 1 }),
    ]);

    unmount();
    qc.clear();
  });

  it("keeps useGateway tracked wrapper identities stable across re-renders", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    const { result, rerender, unmount } = renderHook(() => useGateway(), { wrapper });
    const first = {
      compressSession: result.current.compressSession,
      execSlashCommand: result.current.execSlashCommand,
      probeProvider: result.current.probeProvider,
      attachImage: result.current.attachImage,
      attachImageBytes: result.current.attachImageBytes,
      attachFile: result.current.attachFile,
    };
    rerender();
    expect(result.current.compressSession).toBe(first.compressSession);
    expect(result.current.execSlashCommand).toBe(first.execSlashCommand);
    expect(result.current.probeProvider).toBe(first.probeProvider);
    expect(result.current.attachImage).toBe(first.attachImage);
    expect(result.current.attachImageBytes).toBe(first.attachImageBytes);
    expect(result.current.attachFile).toBe(first.attachFile);
    unmount();
    qc.clear();
  });

  it("separates toolset config toggles from real tool.start execution, skips prompt retries, and skips OAuth scan when disabled", () => {
    // Disabling or toggling web toolset only sets configured state, never used_count.
    trackToolsetConfigured("web", false);
    trackToolsetConfigured("browser", true);
    expect(snapshotFeatureTelemetryForReport().items).toEqual([
      expect.objectContaining({ feature_id: "browser_auto", used_count: 0, configured: true }),
    ]);

    // Real allowlisted tool.start executions increment used_count cleanly.
    trackToolExecutionStart({ name: "web_search" });
    trackToolExecutionStart({ name: "browser_navigate" });
    trackToolExecutionStart({ name: "image_generate" });
    trackToolExecutionStart({ name: "custom_private_mcp_tool" });

    // Prompt retries do not double-count chat_standard.
    trackChatPromptSubmission("hello", false);
    trackChatPromptSubmission("hello", true);

    const byId = new Map(snapshotFeatureTelemetryForReport().items.map((i) => [i.feature_id, i]));
    expect(byId.get("web_search")?.used_count).toBe(1);
    expect(byId.get("browser_auto")?.used_count).toBe(1);
    expect(byId.get("image_gen")?.used_count).toBe(1);
    expect(byId.get("chat_standard")?.used_count).toBe(1);

    // OAuth provider scan uses status.logged_in + route_slugs and short-circuits when disabled.
    sharedQueryClient.setQueryData(["oauth-providers", "default"], [
      { id: "openai-codex", route_slugs: ["codex"], status: { logged_in: true } },
    ]);
    trackCompletedTurnProvider("codex");
    expect(snapshotFeatureTelemetryForReport().items.find((i) => i.feature_id === "model_oauth_sub")?.used_count).toBe(1);

    writeUiValue("hermes.telemetry-enabled", false);
    const getQueriesSpy = vi.spyOn(sharedQueryClient, "getQueriesData");
    trackCompletedTurnProvider("codex");
    expect(getQueriesSpy).not.toHaveBeenCalled();
    getQueriesSpy.mockRestore();
  });

  it("does not record deliberate forceReconnect('manual') as ws_disconnect while distinguishing pre-ready dial failures from post-ready drops", async () => {
    const sockets: Array<{
      readyState: number;
      send: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
      onopen?: () => void;
      onclose?: (ev?: { code?: number }) => void;
      onmessage?: (ev: { data: string }) => void;
    }> = [];
    const client = new GatewayClient(() => {
      const ws = {
        readyState: 1,
        send: vi.fn(),
        close: vi.fn(),
        onopen: undefined as (() => void) | undefined,
        onclose: undefined as ((ev?: { code?: number }) => void) | undefined,
        onmessage: undefined as ((ev: { data: string }) => void) | undefined,
      };
      sockets.push(ws);
      return ws as unknown as WebSocket;
    });

    void client.connect().catch(() => {});
    await waitFor(() => expect(sockets.length).toBe(1));
    // Deliberate reconnect must NOT increment ws_disconnect!
    client.forceReconnect("manual");
    await waitFor(() => expect(sockets.length).toBe(2));
    expect(snapshotStabilityErrorsForReport().errors).toEqual([]);

    // Ungraceful socket close BEFORE gateway.ready records ws_dial_failed (not ws_connection_lost).
    sockets[1]!.onclose?.({ code: 1006 });
    expect(snapshotStabilityErrorsForReport().errors).toEqual([
      { category: "ws_disconnect", error_code: "ws_dial_failed", count: 1 },
    ]);

    // Ungraceful socket drop AFTER gateway.ready records ws_connection_lost.
    const established = client.connect();
    await waitFor(() => expect(sockets.length).toBe(3));
    sockets[2]!.onopen?.();
    sockets[2]!.onmessage?.({
      data: JSON.stringify({ method: "event", params: { type: "gateway.ready", payload: {} } }),
    });
    await established;
    sockets[2]!.onclose?.({ code: 1006 });
    expect(snapshotStabilityErrorsForReport().errors).toEqual([
      { category: "ws_disconnect", error_code: "ws_connection_lost", count: 1 },
      { category: "ws_disconnect", error_code: "ws_dial_failed", count: 1 },
    ]);
    client.close();
  });
});
