import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests, readUiValue, writeUiValue } from "./ui-store";
import {
  detachGatewaySession,
  invalidateAttachedSessions,
  isGatewaySessionAttached,
  rememberSessionMapping,
  resolveGatewaySessionId,
  resolvePersistentSessionId,
  resolveSessionIdAliases,
} from "./session-map";

describe("session-map", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
    invalidateAttachedSessions();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps persistent history aliases while requiring reattachment after disconnect", () => {
    rememberSessionMapping("gw-before-restart", "history-id");
    expect(isGatewaySessionAttached("gw-before-restart")).toBe(true);
    invalidateAttachedSessions();
    expect(isGatewaySessionAttached("gw-before-restart")).toBe(false);
    expect(resolvePersistentSessionId("gw-before-restart")).toBe("history-id");
    rememberSessionMapping("gw-after-restart", "history-id");
    expect(isGatewaySessionAttached("gw-after-restart")).toBe(true);
    detachGatewaySession("gw-after-restart");
    expect(isGatewaySessionAttached("gw-after-restart")).toBe(false);
    expect(resolvePersistentSessionId("gw-after-restart")).toBe("history-id");
  });

  it("maps gateway session ids to persistent session ids", () => {
    rememberSessionMapping("gw-1", "20260426_000000_abcd");
    expect(resolvePersistentSessionId("gw-1")).toBe("20260426_000000_abcd");
    expect(resolvePersistentSessionId("already-persistent")).toBe("already-persistent");
  });

  it("resolves persistent session ids back to active gateway ids", () => {
    rememberSessionMapping("gw-1", "20260426_000000_abcd");
    expect(resolveGatewaySessionId("20260426_000000_abcd")).toBe("gw-1");
    expect(resolveGatewaySessionId("unknown")).toBeUndefined();
  });

  it("returns both gateway and persistent aliases", () => {
    rememberSessionMapping("gw-1", "20260426_000000_abcd");
    expect(resolveSessionIdAliases("gw-1")).toEqual(["gw-1", "20260426_000000_abcd"]);
    expect(resolveSessionIdAliases("20260426_000000_abcd")).toEqual([
      "20260426_000000_abcd",
      "gw-1",
    ]);
  });

  it("does not re-parse the stored map on every lookup, and still sees later writes", () => {
    for (let i = 0; i < 100; i += 1) rememberSessionMapping(`gw-${i}`, `sess-${i}`);
    resolvePersistentSessionId("gw-0");
    const parse = vi.spyOn(JSON, "parse");
    for (let i = 0; i < 100; i += 1) {
      expect(resolvePersistentSessionId(`gw-${i}`)).toBe(`sess-${i}`);
      expect(resolveSessionIdAliases(`sess-${i}`)).toEqual([`sess-${i}`, `gw-${i}`]);
    }
    expect(parse).not.toHaveBeenCalled();

    rememberSessionMapping("gw-0", "sess-moved");
    expect(resolvePersistentSessionId("gw-0")).toBe("sess-moved");
    rememberSessionMapping("gw-new", "sess-new");
    expect(resolveGatewaySessionId("sess-new")).toBe("gw-new");
    // 切换档案会换成另一份存储。
    __resetUiStoreForTests();
    expect(resolvePersistentSessionId("gw-0")).toBe("gw-0");
  });

  it("expires entries older than 24 hours", () => {
    rememberSessionMapping("gw-old", "sess-old");
    const raw = readUiValue<Record<string, { persistentId: string; ts: number }>>(
      "hermes:gateway-session-map",
      {},
    );
    raw["gw-old"].ts = Date.now() - 25 * 60 * 60 * 1000;
    writeUiValue("hermes:gateway-session-map", raw);

    expect(resolvePersistentSessionId("gw-old")).toBe("gw-old");
    expect(resolveGatewaySessionId("sess-old")).toBeUndefined();
    expect(resolveSessionIdAliases("gw-old")).toEqual(["gw-old"]);
    expect(resolveSessionIdAliases("gw-old", { includeExpired: true })).toEqual([
      "gw-old",
      "sess-old",
    ]);
  });

  it("migrates legacy string-value format", () => {
    writeUiValue("hermes:gateway-session-map", { "gw-legacy": "sess-legacy" });
    expect(resolvePersistentSessionId("gw-legacy")).toBe("sess-legacy");
    expect(resolveGatewaySessionId("sess-legacy")).toBe("gw-legacy");
  });

  it("prunes to 200 entries keeping newest", () => {
    const now = Date.now();
    const map: Record<string, { persistentId: string; ts: number }> = {};
    for (let i = 0; i < 210; i++) {
      map[`gw-${i}`] = { persistentId: `sess-${i}`, ts: now - (210 - i) * 1000 };
    }
    writeUiValue("hermes:gateway-session-map", map);

    rememberSessionMapping("gw-new", "sess-new");

    expect(resolvePersistentSessionId("gw-0")).toBe("gw-0");
    expect(resolvePersistentSessionId("gw-9")).toBe("gw-9");
    expect(resolvePersistentSessionId("gw-209")).toBe("sess-209");
    expect(resolvePersistentSessionId("gw-new")).toBe("sess-new");
  });

  it("handles malformed UI store payloads gracefully", () => {
    writeUiValue("hermes:gateway-session-map", {
      "gw-1": { persistentId: 42, ts: "bad" },
    });
    expect(resolvePersistentSessionId("gw-1")).toBe("gw-1");
    expect(resolveGatewaySessionId("sess-1")).toBeUndefined();
  });

  it("only reverse-resolves a self mapping on the attached connection", () => {
    rememberSessionMapping("same-id", "same-id");
    expect(resolvePersistentSessionId("same-id")).toBe("same-id");
    expect(resolveGatewaySessionId("same-id")).toBe("same-id");
    expect(resolveGatewaySessionId("same-id", () => false)).toBeUndefined();
    invalidateAttachedSessions();
    expect(resolveGatewaySessionId("same-id")).toBeUndefined();
  });

  it("overwrites mapping when same gateway id is re-mapped", () => {
    rememberSessionMapping("gw-1", "sess-old");
    rememberSessionMapping("gw-1", "sess-new");
    expect(resolvePersistentSessionId("gw-1")).toBe("sess-new");
  });

  it("returns undefined for undefined input", () => {
    expect(resolvePersistentSessionId(undefined)).toBeUndefined();
    expect(resolveGatewaySessionId(undefined)).toBeUndefined();
  });

  it("resolves to the most recent gateway id when several map to one session", () => {
    // A resumed session accumulates several gateway ids over time (app relaunch,
    // reconnect, session.busy → interrupt → re-resume). The live one is the
    // newest; resolution must return it, not the first-inserted stale id — else
    // detail renders an empty runtime bucket and a freshly-sent message stays
    // invisible until a REST refetch.
    writeUiValue("hermes:gateway-session-map", {
      "gw-stale": { persistentId: "sess-1", ts: Date.now() - 60_000 },
      "gw-live": { persistentId: "sess-1", ts: Date.now() - 1_000 },
    });
    expect(resolveGatewaySessionId("sess-1")).toBe("gw-live");
  });
});
