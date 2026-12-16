import { beforeEach, describe, expect, it } from "vitest";
import { createStore } from "jotai/vanilla";
import type { HermesUIMessage } from "@hermes/protocol";
import {
  createEmptyChatRuntime,
  chatRuntimeBySessionAtom,
  gwSessionIdAtom,
  resetGatewaySessionsAtom,
  type ChatRuntimeBySession,
  type ChatSessionRuntime,
} from "@/stores/chat";
import { __resetUiStoreForTests, writeUiValue } from "@/lib/ui-store";
import { rememberSessionMapping } from "@/lib/session-map";
import { __resetSessionProfilesForTests, rememberSessionProfiles } from "@/lib/session-profile";
import { resolveSessionRuntime } from "./use-session-resolution";

const MAP_KEY = "hermes:gateway-session-map";

function userMessage(sessionId: string, text: string): HermesUIMessage {
  return {
    id: `u-${text}`,
    sessionId,
    role: "user",
    createdAt: 1,
    status: "complete",
    parts: [{ type: "text", text }],
  };
}

function runtimeWith(sessionId: string, text: string): ChatSessionRuntime {
  return { ...createEmptyChatRuntime(1), messages: [userMessage(sessionId, text)] };
}

function firstText(runtime: ChatSessionRuntime): string | undefined {
  const part = runtime.messages[0]?.parts[0];
  return part && part.type === "text" ? part.text : undefined;
}

describe("resolveSessionRuntime", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
  });

  it("同一个持久 id 在两个档案里：只用这个档案那一份的网关会话，不显示、不接着用另一份的", () => {
    // 先打开恢复出来的那份（restored-a）聊了一轮，它的网关会话还连着。
    rememberSessionMapping("gw-restored", "s1");
    rememberSessionProfiles([["s1", "restored-a"], ["gw-restored", "restored-a"]]);
    const runtimes = { "gw-restored": runtimeWith("gw-restored", "restored turn") };

    // 再打开当前档案（default）的那份：不能拿 restored-a 的运行时和网关会话。
    const own = resolveSessionRuntime("s1", "gw-restored", runtimes, "default");
    expect(own.activeMappedGatewaySessionId).toBeUndefined();
    expect(own.runtimeSessionId).toBeUndefined();
    expect(own.isGatewayLinked).toBe(false);
    expect(own.runtime.messages).toEqual([]);

    // 回到 restored-a 那份：照旧用它的。
    const restored = resolveSessionRuntime("s1", "gw-restored", runtimes, "restored-a");
    expect(restored.activeMappedGatewaySessionId).toBe("gw-restored");
    expect(firstText(restored.runtime)).toBe("restored turn");

    // default 那份恢复出自己的网关会话后，各用各的。
    rememberSessionMapping("gw-default", "s1");
    rememberSessionProfiles([["gw-default", "default"]]);
    const both = { ...runtimes, "gw-default": runtimeWith("gw-default", "default turn") };
    expect(resolveSessionRuntime("s1", "gw-restored", both, "default").activeMappedGatewaySessionId).toBe("gw-default");
    expect(resolveSessionRuntime("s1", "gw-default", both, "restored-a").activeMappedGatewaySessionId).toBe("gw-restored");
  });

  it("resumes old deep links after a profile round trip replaces the Core process", () => {
    const store = createStore();
    rememberSessionMapping("gw-default", "saved-default");
    rememberSessionMapping("gw-other", "saved-other");
    store.set(gwSessionIdAtom, "gw-other");
    store.set(chatRuntimeBySessionAtom, {
      "gw-default": runtimeWith("gw-default", "old default history"),
      "gw-other": runtimeWith("gw-other", "other profile history"),
    });

    store.set(resetGatewaySessionsAtom);
    const resolved = resolveSessionRuntime(
      "gw-default", store.get(gwSessionIdAtom), store.get(chatRuntimeBySessionAtom),
    );
    expect(resolved.restSessionId).toBe("saved-default");
    expect(resolved.activeMappedGatewaySessionId).toBeUndefined();
    expect(resolved.isGatewayLinked).toBe(false);
    expect(resolved.runtime.messages).toEqual([]);

    rememberSessionMapping("gw-resumed", "saved-default");
    store.set(gwSessionIdAtom, "gw-resumed");
    expect(resolveSessionRuntime(
      "gw-default", store.get(gwSessionIdAtom), store.get(chatRuntimeBySessionAtom),
    ).activeMappedGatewaySessionId).toBe("gw-resumed");
  });

  it("reads the live runtime when the persisted map still holds a stale duplicate", () => {
    // Regression for the invisible-reply bug: a resumed session accumulated two
    // gateway ids for one persistent id (e.g. a map persisted across an app
    // relaunch). The route id is the persistent id; the optimistic send wrote
    // into the *live* gateway bucket. Resolution must land on that bucket, not
    // the empty runtimeBySession[persistentId] fallback.
    writeUiValue(MAP_KEY, {
      "gw-stale": { persistentId: "sess-1", ts: Date.now() - 60_000 },
      "gw-live": { persistentId: "sess-1", ts: Date.now() - 1_000 },
    });
    const runtimeBySession: ChatRuntimeBySession = {
      "gw-live": runtimeWith("gw-live", "just sent"),
    };

    const resolved = resolveSessionRuntime("sess-1", "gw-live", runtimeBySession);

    expect(resolved.runtimeSessionId).toBe("gw-live");
    expect(firstText(resolved.runtime)).toBe("just sent");
    expect(resolved.isLiveSession).toBe(true);
    expect(resolved.restSessionId).toBe("sess-1");
  });

  it("does not bleed a different background-streaming session into the current view", () => {
    // Session B is the live gateway session (streaming in the background) while
    // the route is showing session A. Preferring the live gwSessionId must be
    // gated on it mapping to the *same* persistent session, or detail would
    // render B's transcript under A.
    rememberSessionMapping("gw-A", "persistent-A");
    rememberSessionMapping("gw-B", "persistent-B");
    const runtimeBySession: ChatRuntimeBySession = {
      "gw-A": runtimeWith("gw-A", "from A"),
      "gw-B": runtimeWith("gw-B", "from B"),
    };

    const resolved = resolveSessionRuntime("persistent-A", "gw-B", runtimeBySession);

    expect(resolved.runtimeSessionId).toBe("gw-A");
    expect(firstText(resolved.runtime)).toBe("from A");
  });

  it("resolves a fresh new-task session keyed directly by its gateway id", () => {
    const runtimeBySession: ChatRuntimeBySession = {
      "gw-new": runtimeWith("gw-new", "hi"),
    };

    const resolved = resolveSessionRuntime("gw-new", "gw-new", runtimeBySession);

    expect(resolved.runtimeSessionId).toBe("gw-new");
    expect(firstText(resolved.runtime)).toBe("hi");
    expect(resolved.isGatewayLinked).toBe(true);
    expect(resolved.isLiveSession).toBe(true);
  });

  it("falls back to an empty idle runtime for an unknown session", () => {
    const resolved = resolveSessionRuntime("unknown", null, {});

    expect(resolved.runtime.messages).toHaveLength(0);
    expect(resolved.runtimeIsBusy).toBe(false);
    expect(resolved.isLiveSession).toBe(false);
  });

  it("follows the resumed runtime even when the route and old transcript use the previous gateway id", () => {
    rememberSessionMapping("gw-old", "persistent-A");
    rememberSessionMapping("gw-resumed", "persistent-A");
    const resolved = resolveSessionRuntime("gw-old", "gw-resumed", {
      "gw-old": runtimeWith("gw-old", "before restart"),
      "gw-resumed": runtimeWith("gw-resumed", "after restart"),
    });

    expect(resolved.restSessionId).toBe("persistent-A");
    expect(resolved.activeMappedGatewaySessionId).toBe("gw-resumed");
    expect(resolved.runtimeSessionId).toBe("gw-resumed");
    expect(firstText(resolved.runtime)).toBe("after restart");
  });
});
