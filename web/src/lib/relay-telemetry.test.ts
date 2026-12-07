import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchExternalJSON } from "./transport";
import { __resetUiStoreForTests, readUiValue, writeUiValue } from "./ui-store";
import { matchRelay, RELAY_CATALOG } from "./relay-catalog";
import {
  accumulateRelayCalls,
  errorGroup,
  MAX_ROWS_PER_BATCH,
  RELAY_TELEMETRY_ENABLED_KEY,
  recordRelayTurn,
  sendRelayTelemetryIfDue,
  ttftBucket,
  tpsBucket,
} from "./relay-telemetry";
import { RELAY_TELEMETRY_PENDING_KEY, TELEMETRY_ENABLED_KEY, clearTelemetryLocalState } from "./telemetry";

vi.mock("./transport", () => ({ fetchExternalJSON: vi.fn() }));
const mockedFetch = vi.mocked(fetchExternalJSON);

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 6, 10, 15);

beforeEach(() => {
  __resetUiStoreForTests({});
  mockedFetch.mockReset();
  mockedFetch.mockResolvedValue(null);
});

describe("matchRelay", () => {
  it("maps allowlisted hosts and subdomains to the relay id", () => {
    expect(matchRelay("https://www.packyapi.com")).toBe("packycode");
    expect(matchRelay("https://node-hk.sssaicodeapi.com/api")).toBe("sssaicode");
    expect(matchRelay("https://openrouter.ai/api/v1")).toBe("openrouter");
    expect(matchRelay("https://api.deepseek.com")).toBe("deepseek");
    expect(matchRelay("api.z.ai/api/paas/v4")).toBe("zhipu");
  });

  it("folds unknown public hosts to custom without leaking the domain", () => {
    expect(matchRelay("https://my-secret-relay.example.com/v1")).toBe("custom");
    expect(matchRelay("https://notpackyapi.com")).toBe("custom");
  });

  it("folds local, LAN, tailnet and IP-literal endpoints to private", () => {
    for (const url of [
      "http://localhost:11434/v1", "http://127.0.0.1:8080", "http://192.168.1.20:3000/v1", "http://10.0.0.5",
      "http://100.101.102.103", "https://box.tail1234.ts.net", "http://nas.local:8000", "http://[::1]:8000",
      "http://myserver:9000", "http://gpu.lan/v1",
    ]) {
      expect(matchRelay(url)).toBe("private");
    }
    expect(matchRelay("")).toBe("unknown");
  });

  it("has unique ids and lowercase domains", () => {
    const ids = RELAY_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of RELAY_CATALOG) {
      for (const domain of entry.domains) expect(domain).toBe(domain.toLowerCase());
    }
  });
});

describe("buckets", () => {
  it("buckets ttft and throughput", () => {
    expect(ttftBucket(499)).toBe("lt_500ms");
    expect(ttftBucket(1_500)).toBe("1s_2s");
    expect(ttftBucket(20_000)).toBe("gte_15s");
    expect(ttftBucket(null)).toBe("not_streamed");
    // 100 token / (3000 − 1000) ms = 50 tok/s
    expect(tpsBucket({ output_tokens: 100, duration_ms: 3_000, ttft_ms: 1_000 })).toBe("50_100");
    expect(tpsBucket({ output_tokens: 0, duration_ms: 3_000 })).toBeNull();
  });

  it("groups error reasons into a closed set", () => {
    expect(errorGroup("upstream_rate_limit", 429)).toBe("rate_limit");
    expect(errorGroup("overloaded", 529)).toBe("server");
    expect(errorGroup("timeout", null)).toBe("timeout_network");
    expect(errorGroup("billing", 402)).toBe("auth_billing");
    expect(errorGroup("context_overflow", 400)).toBe("client");
    expect(errorGroup("APIConnectionError", undefined)).toBe("timeout_network");
  });
});

describe("accumulateRelayCalls", () => {
  it("aggregates per hour × relay × normalized model", () => {
    let pending = accumulateRelayCalls({}, {
      baseUrl: "https://api.cubence.com/v1", model: "anthropic/claude-sonnet-4-5", now: T0,
      calls: [
        { ok: true, ttft_ms: 800, duration_ms: 4_000, output_tokens: 300, stream_drops: 0 },
        { ok: false, reason: "server_error", status_code: 502, stream_drops: 1 },
      ],
    });
    pending = accumulateRelayCalls(pending, {
      baseUrl: "https://api.cubence.com/v1", model: "claude-sonnet-4-5", now: T0 + 60_000,
      calls: [{ ok: true, ttft_ms: null, duration_ms: 1_000 }],
    });
    const rows = Object.values(pending);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      hour_start_ms: Date.UTC(2026, 11, 6, 10), relay: "cubence", model: "claude-sonnet-4-5",
      requests: 3, success: 2, stream_drops: 1,
    });
    expect(rows[0]!.ttft).toMatchObject({ "500ms_1s": 1, not_streamed: 1 });
    expect(rows[0]!.tps["50_100"]).toBe(1);
    expect(rows[0]!.errors.server).toBe(1);
    expect(JSON.stringify(rows)).not.toContain("api.cubence.com");
  });
});

describe("recordRelayTurn / sendRelayTelemetryIfDue", () => {
  const turn = {
    model: "deepseek-v4", base_url: "https://my-private-relay.example.org/v1",
    api_calls: [{ ok: true, ttft_ms: 300, duration_ms: 900, output_tokens: 40 }],
  };

  it("records only when both switches are on", () => {
    writeUiValue(RELAY_TELEMETRY_ENABLED_KEY, false);
    recordRelayTurn(turn, undefined, T0);
    expect(readUiValue(RELAY_TELEMETRY_PENDING_KEY, null)).toBeNull();
    writeUiValue(RELAY_TELEMETRY_ENABLED_KEY, true);
    writeUiValue(TELEMETRY_ENABLED_KEY, false);
    recordRelayTurn(turn, undefined, T0);
    expect(readUiValue(RELAY_TELEMETRY_PENDING_KEY, null)).toBeNull();
  });

  it("sends only closed hours, never the base_url, and keeps the open hour", async () => {
    recordRelayTurn(turn, undefined, T0);
    recordRelayTurn(turn, undefined, T0 + HOUR);
    expect(await sendRelayTelemetryIfDue(T0 + HOUR + 60_000)).toBe(true);
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(mockedFetch.mock.calls[0]![1]?.body));
    expect(body).toMatchObject({ event: "relay_stats_daily", schema_version: 2 });
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]).toMatchObject({ relay: "custom", model: "deepseek-v4", requests: 1, success: 1 });
    expect(JSON.stringify(body)).not.toContain("my-private-relay");
    const left = Object.values(readUiValue<Record<string, any>>(RELAY_TELEMETRY_PENDING_KEY, {}));
    expect(left).toHaveLength(1);
    // 一天内不再发
    expect(await sendRelayTelemetryIfDue(T0 + 3 * HOUR)).toBe(false);
  });

  it("splits large backlogs into batches Analytics Engine accepts and keeps rows on failure", async () => {
    for (let h = 0; h < MAX_ROWS_PER_BATCH + 5; h += 1) {
      recordRelayTurn({ ...turn, model: `qwen-${h}` }, undefined, T0 - 2 * HOUR);
    }
    mockedFetch.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("offline"));
    expect(await sendRelayTelemetryIfDue(T0)).toBe(true);
    expect(mockedFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(mockedFetch.mock.calls[0]![1]?.body)).rows).toHaveLength(MAX_ROWS_PER_BATCH);
    expect(Object.keys(readUiValue<Record<string, any>>(RELAY_TELEMETRY_PENDING_KEY, {}))).toHaveLength(5);
  });

  it("clears pending rows when telemetry is turned off", () => {
    recordRelayTurn(turn, undefined, T0);
    clearTelemetryLocalState();
    expect(readUiValue(RELAY_TELEMETRY_PENDING_KEY, null)).toBeNull();
  });
});
