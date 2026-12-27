// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { createStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatRuntimeBySessionAtom,
  createEmptyChatRuntime,
  EMPTY_CHAT_RUNTIME,
  getSessionRuntimeAtom,
  getSessionStreamStatusAtom,
  pruneIdleSessionRuntimes,
  type ChatRuntimeBySession,
} from "@/stores/chat";
import { activeProfileAtom } from "@/stores/ui";
import {
  __resetGatewayRuntimeForTests,
  acquireGatewayRuntime,
  getGatewayRuntimeLeaseCount,
} from "@/lib/gateway-runtime";
import { getGatewayClient } from "@/lib/gateway-client";
import {
  getRegisteredShortcutIds,
  isEditableTarget,
  isImeComposingEvent,
  registerGlobalShortcut,
} from "@/lib/shortcut-registry";
import { __resetRoutePreloadForTests, routeKeyForPath } from "@/lib/route-preload";
import { GatewayRelaySocket } from "@/lib/gateway-relay-socket";

const mockRelayListeners = new Map<string, (event: { payload: any }) => void>();
const mockRelayInvoke = vi.fn(async (..._args: unknown[]) => undefined);

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockRelayInvoke(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (eventName: string, handler: (event: { payload: any }) => void) => {
    mockRelayListeners.set(eventName, handler);
    return () => {
      if (mockRelayListeners.get(eventName) === handler) {
        mockRelayListeners.delete(eventName);
      }
    };
  }),
}));

afterEach(() => {
  __resetGatewayRuntimeForTests();
  __resetRoutePreloadForTests();
  mockRelayListeners.clear();
  mockRelayInvoke.mockClear();
  vi.restoreAllMocks();
});

describe("Phase 2.1 — GatewayRuntimeController lifecycle", () => {
  it("keeps singleton runtime alive across profile switches and reads activeProfile dynamically", () => {
    vi.useFakeTimers();
    try {
      const store = createStore();
      store.set(activeProfileAtom, "default");
      const qc = new QueryClient();
      const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
      const client = getGatewayClient();
      const anyHandlers: Array<(event: any) => void> = [];
      const enableSpy = vi.spyOn(client, "enableAutoReconnect").mockImplementation(() => {});
      const disableSpy = vi.spyOn(client, "disableAutoReconnect").mockImplementation(() => {});
      vi.spyOn(client, "onState").mockImplementation(() => () => {});
      vi.spyOn(client, "onAny").mockImplementation((cb) => {
        anyHandlers.push(cb);
        return () => {
          const idx = anyHandlers.indexOf(cb);
          if (idx >= 0) anyHandlers.splice(idx, 1);
        };
      });
      vi.spyOn(client, "on").mockImplementation(() => () => {});

      const releaseRoot = acquireGatewayRuntime(store, qc);
      const releaseChild = acquireGatewayRuntime(store, qc);
      expect(getGatewayRuntimeLeaseCount()).toBe(2);
      expect(enableSpy).toHaveBeenCalledTimes(1);

      // Unmounting a child component does not tear down the root lease.
      releaseChild();
      expect(getGatewayRuntimeLeaseCount()).toBe(1);
      expect(disableSpy).not.toHaveBeenCalled();

      // Switching active profile updates analytics invalidation target without re-attaching.
      store.set(activeProfileAtom, "work-profile");
      anyHandlers.forEach((cb) =>
        cb({
          type: "message.complete",
          session_id: "gw-1",
          payload: { content: "done" },
        }),
      );
      vi.advanceTimersByTime(600);
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["analytics", "work-profile"] });
      expect(disableSpy).not.toHaveBeenCalled();

      // Releasing the final lease tears down cleanly.
      releaseRoot();
      expect(getGatewayRuntimeLeaseCount()).toBe(0);
      expect(disableSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Phase 2.1 — Per-session derived atoms & idle LRU eviction", () => {
  it("isolates per-session atom identity while unrelated sessions stream", () => {
    const store = createStore();
    const idleAtom = getSessionRuntimeAtom("sess-idle");
    const statusAtom = getSessionStreamStatusAtom("sess-idle");
    const idleCalls = vi.fn();
    const unsub = store.sub(idleAtom, idleCalls);

    expect(store.get(idleAtom)).toBe(EMPTY_CHAT_RUNTIME);
    expect(store.get(statusAtom)).toBe("idle");

    // Streaming updates to another session must not notify sess-idle subscribers.
    store.set(chatRuntimeBySessionAtom, {
      "sess-other": { ...createEmptyChatRuntime(100), streamStatus: "streaming" },
    });
    store.set(chatRuntimeBySessionAtom, (prev) => ({
      ...prev,
      "sess-other": { ...prev["sess-other"]!, updatedAt: 200 },
    }));
    expect(idleCalls).not.toHaveBeenCalled();
    expect(store.get(idleAtom)).toBe(EMPTY_CHAT_RUNTIME);

    unsub();
  });

  it("evicts oldest idle background runtimes while protecting pinned, active, approval, and error sessions", () => {
    const state: ChatRuntimeBySession = {
      "idle-old": { ...createEmptyChatRuntime(10), streamStatus: "complete" },
      "idle-mid": { ...createEmptyChatRuntime(20), streamStatus: "idle" },
      "idle-new": { ...createEmptyChatRuntime(30), streamStatus: "complete" },
      "pinned-old": { ...createEmptyChatRuntime(1), streamStatus: "idle" },
      "streaming-old": { ...createEmptyChatRuntime(2), streamStatus: "streaming" },
      "approval-old": {
        ...createEmptyChatRuntime(3),
        streamStatus: "idle",
        pendingApprovals: [{ requestId: "r1", sessionId: "approval-old", command: "rm -rf" }],
      },
      "error-old": {
        ...createEmptyChatRuntime(4),
        streamStatus: "error",
        messages: [
          {
            id: "err-1",
            sessionId: "error-old",
            role: "system",
            status: "error",
            createdAt: 4,
            parts: [{ type: "notice", level: "error", text: "boom" }],
          },
        ],
      },
    };

    const pruned = pruneIdleSessionRuntimes(state, ["pinned-old"], 5);
    expect(Object.keys(pruned).sort()).toEqual([
      "approval-old",
      "error-old",
      "idle-new",
      "pinned-old",
      "streaming-old",
    ]);
  });
});

describe("Phase 2.1 — GatewayRelaySocket micro-batch ingress", () => {
  it("delivers gateway-ws-batch frames in strict FIFO order and ignores wrong connectionId", async () => {
    const received: string[] = [];
    const sock = new GatewayRelaySocket("ws://127.0.0.1:9120/api/ws");
    sock.onmessage = (ev) => received.push(ev.data);

    // Wait for async open() to attach listeners and resolve gateway_ws_open.
    await vi.waitFor(() => expect(sock.readyState).toBe(GatewayRelaySocket.OPEN));

    const openCall = mockRelayInvoke.mock.calls.find((args) => args[0] === "gateway_ws_open") as
      | [string, { input: { connectionId: string } }]
      | undefined;
    expect(openCall).toBeTruthy();
    const connectionId = openCall![1].input.connectionId;

    const batchListener = mockRelayListeners.get("gateway-ws-batch");
    expect(batchListener).toBeTypeOf("function");

    // Wrong connectionId is ignored.
    batchListener!({ payload: { connectionId: "stale-id", frames: ["stale-1"] } });
    // Matching connectionId delivers all frames in exact order.
    batchListener!({ payload: { connectionId, frames: ["f1", "f2", "f3"] } });

    expect(received).toEqual(["f1", "f2", "f3"]);

    sock.close();
    expect(mockRelayListeners.has("gateway-ws-batch")).toBe(false);
  });
});

describe("Phase 2.1 — IME-safe ShortcutRegistry & route preloading", () => {
  it("blocks IME composing events, enforces priority ordering, and detects editable targets", () => {
    const log: string[] = [];
    const unsubLow = registerGlobalShortcut({
      id: "test.low",
      priority: 10,
      handler: (event) => {
        if (event.key === "k" && event.metaKey) {
          log.push("low");
          return true;
        }
      },
    });
    const unsubHigh = registerGlobalShortcut({
      id: "test.high",
      priority: 50,
      handler: (event) => {
        if (event.key === "k" && event.metaKey) {
          log.push("high");
          return true;
        }
      },
    });

    expect(getRegisteredShortcutIds()).toEqual(["test.high", "test.low"]);

    // IME composing event must be ignored completely.
    const imeEvent = new KeyboardEvent("keydown", { key: "k", metaKey: true, isComposing: true });
    expect(isImeComposingEvent(imeEvent)).toBe(true);
    window.dispatchEvent(imeEvent);
    expect(log).toEqual([]);

    // Non-IME event goes to highest priority and stops propagation to lower priority.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
    expect(log).toEqual(["high"]);

    // Editable target detection covers native inputs and CodeMirror surfaces.
    const input = document.createElement("input");
    const cm = document.createElement("div");
    cm.className = "cm-content";
    const child = document.createElement("span");
    cm.appendChild(child);
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(child)).toBe(true);
    expect(isEditableTarget(document.createElement("div"))).toBe(false);

    unsubHigh();
    unsubLow();
    expect(getRegisteredShortcutIds()).toEqual([]);
  });

  it("resolves route loader keys across workbench, settings, memory, and chat paths", () => {
    expect(routeKeyForPath("/")).toBe("panel");
    expect(routeKeyForPath("/tasks/abc?profile=work")).toBe("detail");
    expect(routeKeyForPath("/models")).toBe("models");
    expect(routeKeyForPath("/im/feishu")).toBe("imOnboarding");
    expect(routeKeyForPath("/memory")).toBe("memory");
    expect(routeKeyForPath("/health")).toBe("health");
    expect(routeKeyForPath("/common")).toBe("advanced");
    expect(routeKeyForPath("/unknown-route")).toBeNull();
  });
});
