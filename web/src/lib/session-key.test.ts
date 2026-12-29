// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { getDefaultStore } from "jotai";
import { activeProfileAtom } from "@/stores/ui";
import {
  currentConnectionScope,
  groupByProfile,
  parseScopedSessionKey,
  sameScopedSession,
  scopedSessionKey,
} from "./session-key";

describe("P0-6 composite session key (connection, profile, session_id)", () => {
  const originalRuntime = window.__HERMES_RUNTIME__;

  afterEach(() => {
    window.__HERMES_RUNTIME__ = originalRuntime;
    getDefaultStore().set(activeProfileAtom, "default");
  });

  it("distinguishes identical session_id across different profiles", () => {
    const keyA = scopedSessionKey({ id: "same-id", profile: "alpha" });
    const keyB = scopedSessionKey({ id: "same-id", profile: "beta" });

    expect(keyA).not.toBe(keyB);
    expect(parseScopedSessionKey(keyA)).toEqual({
      connection: currentConnectionScope(),
      profile: "alpha",
      sessionId: "same-id",
    });
    expect(sameScopedSession({ id: "same-id", profile: "alpha" }, { id: "same-id", profile: "beta" })).toBe(false);
    expect(sameScopedSession({ id: "same-id", profile: "alpha" }, { id: "same-id", profile: "alpha" })).toBe(true);
  });

  it("distinguishes identical (profile, session_id) across different connections", () => {
    window.__HERMES_RUNTIME__ = { connectionMode: "managed" } as typeof window.__HERMES_RUNTIME__;
    const managedKey = scopedSessionKey({ id: "s1", profile: "default" });

    window.__HERMES_RUNTIME__ = {
      connectionMode: "remote",
      apiBaseUrl: "https://remote-a.example.com",
    } as typeof window.__HERMES_RUNTIME__;
    const remoteKey = scopedSessionKey({ id: "s1", profile: "default" });

    expect(managedKey).not.toBe(remoteKey);
  });

  it("is immune to delimiter collisions in profile names or session IDs", () => {
    const k1 = scopedSessionKey({ id: "b:c", profile: "a", connection: "conn" });
    const k2 = scopedSessionKey({ id: "c", profile: "a:b", connection: "conn" });

    expect(k1).not.toBe(k2);
    expect(parseScopedSessionKey(k1)).toEqual({ connection: "conn", profile: "a", sessionId: "b:c" });
    expect(parseScopedSessionKey(k2)).toEqual({ connection: "conn", profile: "a:b", sessionId: "c" });
  });

  it("groups heterogeneous items strictly by normalized profile", () => {
    const grouped = groupByProfile(
      [
        { id: "s1", profile: "alpha" },
        { id: "s1", profile: "beta" },
        { id: "s2", profile: "alpha" },
      ],
      (item) => item.profile,
    );

    expect(Array.from(grouped.keys())).toEqual(["alpha", "beta"]);
    expect(grouped.get("alpha")?.map((item) => item.id)).toEqual(["s1", "s2"]);
    expect(grouped.get("beta")?.map((item) => item.id)).toEqual(["s1"]);
  });
});
