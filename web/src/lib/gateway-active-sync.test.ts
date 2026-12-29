// @vitest-environment jsdom
import { getDefaultStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { deriveSessionVisualState } from "@/lib/session-activity";
import { scopedSessionKey } from "@/lib/session-key";
import { activeProfileAtom } from "@/stores/ui";
import {
  clearGatewayActiveSessions,
  gatewayActiveSessionsAtom,
  refreshActiveSessionsForProfiles,
} from "@/stores/gateway-active-sessions";

function makeSession(id: string, profile: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    profile,
    source: "feishu",
    model: "gemini-4-neon",
    title: "IM 会话",
    started_at: 1700000000,
    ended_at: null,
    message_count: 3,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    ...overrides,
  };
}

describe("per-profile session.active_list alignment", () => {
  afterEach(() => {
    const store = getDefaultStore();
    clearGatewayActiveSessions(store);
    store.set(activeProfileAtom, "default");
  });

  it("aligns working/waiting/starting statuses per profile without cross-profile bleed", async () => {
    const store = getDefaultStore();
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      expect(method).toBe("session.active_list");
      const profile = (params?.profile as string | undefined) ?? "default";
      if (profile === "default") {
        return {
          sessions: [
            { id: "shared-1", session_key: "shared-1", status: "working" },
            { id: "im-wait", session_key: "im-wait", status: "waiting" },
            { id: "im-idle", session_key: "im-idle", status: "idle" },
          ],
        };
      }
      if (profile === "work") {
        return {
          sessions: [{ id: "shared-1", session_key: "shared-1", status: "idle" }],
        };
      }
      return { sessions: [] };
    });

    await refreshActiveSessionsForProfiles(
      store,
      ["default", "work"],
      request as unknown as <T>(method: string, params?: Record<string, unknown>) => Promise<T>,
    );

    const map = store.get(gatewayActiveSessionsAtom);
    expect(map[scopedSessionKey({ id: "shared-1", profile: "default" })]).toBe("working");
    expect(map[scopedSessionKey({ id: "im-wait", profile: "default" })]).toBe("waiting");
    expect(map[scopedSessionKey({ id: "im-idle", profile: "default" })]).toBeUndefined();
    expect(map[scopedSessionKey({ id: "shared-1", profile: "work" })]).toBeUndefined();

    // deriveSessionVisualState reflects live running/waiting per profile
    expect(
      deriveSessionVisualState(makeSession("shared-1", "default"), { remoteActiveByKey: map }).status,
    ).toBe("running");
    expect(
      deriveSessionVisualState(makeSession("shared-1", "work"), { remoteActiveByKey: map }).status,
    ).toBe("completed");
    expect(
      deriveSessionVisualState(makeSession("im-wait", "default"), { remoteActiveByKey: map }),
    ).toMatchObject({
      status: "needs_human",
      pendingHumanCount: 1,
    });
  });

  it("degrades silently without throwing when old Core does not implement session.active_list", async () => {
    const store = getDefaultStore();
    const request = vi.fn(async () => {
      throw new Error("RPC -32601: unknown method session.active_list");
    });

    await expect(
      refreshActiveSessionsForProfiles(store, ["default", "work"], request),
    ).resolves.toBeUndefined();
    expect(store.get(gatewayActiveSessionsAtom)).toEqual({});
  });
});
