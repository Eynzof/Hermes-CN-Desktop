// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { createStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatewayEvent, HermesUIMessage, SessionsResponse } from "@hermes/protocol";
import { ErrorBoundary } from "@/components/error-boundary";
import { hermesUIMessageToChatMessage } from "@/components/chat/message-adapter";
import { mergeProfileSessionLists } from "@/hooks/use-sessions";
import { createDeltaCoalescer } from "@/lib/gateway-delta-coalescer";
import { GatewayClient } from "@/lib/gateway-client";
import { chatSessionSummaryMapAtom } from "@/lib/session-activity";
import {
  __resetUiStoreForTests,
  flushUiStore,
  readUiValue,
  subscribeUiKey,
  writeUiValueDebounced,
} from "@/lib/ui-store";
import {
  activeGwStreamStatusAtom,
  applyGatewayEventAtom,
  chatRuntimeBySessionAtom,
  gwSessionIdAtom,
  terminateSessionStreamAtom,
} from "@/stores/chat";
import { composerQueueStorageKey } from "@/stores/composer-queue";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Phase 1 frontend architecture regression suite", () => {
  it("P0-2: composerQueueStorageKey isolates equal session IDs across profiles and targets", () => {
    (globalThis as any).window = (globalThis as any).window ?? {};
    window.__HERMES_RUNTIME__ = {
      connectionMode: "managed",
      apiBaseUrl: "http://127.0.0.1:9120",
      currentProfile: "default",
    };

    const keyA = composerQueueStorageKey("s1", "profile-a");
    const keyB = composerQueueStorageKey("s1", "profile-b");
    expect(keyA).toBeTruthy();
    expect(keyB).toBeTruthy();
    expect(keyA).not.toBe(keyB);
    expect(keyA).not.toBe("s1");

    window.__HERMES_RUNTIME__ = {
      connectionMode: "remote",
      apiBaseUrl: "https://remote.example",
      currentProfile: "default",
    };
    const keyRemoteA = composerQueueStorageKey("s1", "profile-a");
    expect(keyRemoteA).not.toBe(keyA);
  });

  it("P0-2: mergeProfileSessionLists preserves equal session IDs with explicitly distinct profiles", () => {
    const mk = (id: string, profile: string | undefined, last_active: number) => ({
      id,
      source: "gateway",
      user_id: null,
      model: "test",
      title: `${profile ?? "own"}-${id}`,
      started_at: last_active,
      ended_at: null,
      end_reason: null,
      message_count: 2,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: null,
      last_active,
      ...(profile ? { profile } : {}),
    });

    const own: SessionsResponse = {
      sessions: [mk("shared-id", "default", 30)],
      total: 1,
      limit: 50,
      offset: 0,
    };
    const work: SessionsResponse = {
      sessions: [mk("shared-id", "work", 20)],
      total: 1,
      limit: 50,
      offset: 0,
    };

    const merged = mergeProfileSessionLists([own, work], 50);
    expect(merged?.sessions).toHaveLength(2);
    expect(merged?.sessions.map((s) => `${s.profile}:${s.id}`)).toEqual([
      "default:shared-id",
      "work:shared-id",
    ]);
  });

  it("P0-3: forceReconnect during CONNECTING settles prior connect() and pre-dispatch request()", async () => {
    class FakeWS {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 3;
      static instances: FakeWS[] = [];
      readyState = FakeWS.CONNECTING;
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      constructor(public url: string) {
        FakeWS.instances.push(this);
      }
      open() {
        this.readyState = FakeWS.OPEN;
        this.onopen?.();
        this.onmessage?.({ data: JSON.stringify({ method: "event", params: { type: "gateway.ready" } }) });
      }
      send() {}
      close() {
        this.readyState = FakeWS.CLOSED;
      }
    }

    vi.stubGlobal("WebSocket", FakeWS);
    vi.stubGlobal("window", {
      location: { href: "http://localhost:9545/", protocol: "http:" },
      __HERMES_SESSION_TOKEN__: "tok",
      addEventListener: () => {},
      removeEventListener: () => {},
    });

    const client = new GatewayClient();
    client.enableAutoReconnect();

    const firstConnect = client.connect(5_000);
    const firstRequest = client.request("session.info", {}, { timeoutMs: 5_000, connectTimeoutMs: 5_000 });
    expect(FakeWS.instances).toHaveLength(1);

    client.forceReconnect("wake-while-connecting");

    await expect(firstConnect).rejects.toThrow(/WebSocket connection lost/);
    await expect(firstRequest).rejects.toThrow(/WebSocket connection lost/);
    expect(FakeWS.instances).toHaveLength(2);

    FakeWS.instances[1]!.open();
    expect(client.state).toBe("open");
    client.close();
  });

  it("P0-5: chatSessionSummaryMapAtom and activeGwStreamStatusAtom keep stable identity across streaming deltas", () => {
    const store = createStore();
    store.set(gwSessionIdAtom, "s1");
    store.set(applyGatewayEventAtom, {
      type: "message.start",
      session_id: "s1",
      payload: {},
    } as GatewayEvent);
    store.set(applyGatewayEventAtom, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "Hello " },
    } as GatewayEvent);

    const summaryBefore = store.get(chatSessionSummaryMapAtom);
    const statusBefore = store.get(activeGwStreamStatusAtom);
    expect(statusBefore).toBe("streaming");

    let summaryNotifications = 0;
    let statusNotifications = 0;
    const unsubSummary = store.sub(chatSessionSummaryMapAtom, () => { summaryNotifications += 1; });
    const unsubStatus = store.sub(activeGwStreamStatusAtom, () => { statusNotifications += 1; });

    try {
      for (let i = 0; i < 20; i += 1) {
        store.set(applyGatewayEventAtom, {
          type: "message.delta",
          session_id: "s1",
          payload: { text: `tok${i} ` },
        } as GatewayEvent);
      }

      expect(store.get(chatSessionSummaryMapAtom)).toBe(summaryBefore);
      expect(summaryNotifications).toBe(0);
      expect(statusNotifications).toBe(0);
    } finally {
      unsubSummary();
      unsubStatus();
    }
  });

  it("P0-5: hermesUIMessageToChatMessage caches stable display identity for settled messages", () => {
    const settled: HermesUIMessage = {
      id: "m-settled-1",
      sessionId: "s1",
      role: "assistant",
      createdAt: 1000,
      status: "complete",
      parts: [{ type: "text", text: "Completed answer" }],
    };

    const first = hermesUIMessageToChatMessage(settled);
    const second = hermesUIMessageToChatMessage(settled);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
  });

  it("P0-7: ui-store key-scoped subscription ignores unrelated keys and coalesces debounced writes", async () => {
    vi.useFakeTimers();
    const setKv = vi.fn().mockResolvedValue(true);
    (globalThis as any).window = Object.assign((globalThis as any).window ?? {}, {
      hermesDesktop: { uiStoreSetKv: setKv, uiStoreRemoveKv: vi.fn().mockResolvedValue(true) },
    });
    __resetUiStoreForTests({ "hermes.assistant-avatar-data-url": "data:image/png;base64,AAA" });

    let avatarCalls = 0;
    const unsub = subscribeUiKey("hermes.assistant-avatar-data-url", () => { avatarCalls += 1; });
    try {
      writeUiValueDebounced("draft:s1", "h", 250);
      writeUiValueDebounced("draft:s1", "he", 250);
      writeUiValueDebounced("draft:s1", "hello", 250);

      expect(readUiValue("draft:s1", "")).toBe("hello");
      expect(avatarCalls).toBe(0);
      expect(setKv).toHaveBeenCalledTimes(0);

      await flushUiStore();
      expect(setKv).toHaveBeenCalledTimes(1);
      expect(setKv).toHaveBeenCalledWith(
        expect.objectContaining({ key: "draft:s1", value: "hello" }),
      );
    } finally {
      unsub();
      delete (window as any).hermesDesktop;
    }
  });

  it("P1-1: ErrorBoundary resets when resetKey changes across route navigation", () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    function Explode(): never {
      throw new Error("boom");
    }

    const { rerender } = render(
      <ErrorBoundary resetKey="/analytics">
        <Explode />
      </ErrorBoundary>,
    );
    expect(screen.getByText("页面出错了")).toBeTruthy();

    rerender(
      <ErrorBoundary resetKey="/skills">
        <div>skills page ok</div>
      </ErrorBoundary>,
    );
    expect(screen.getByText("skills page ok")).toBeTruthy();
    expect(screen.queryByText("页面出错了")).toBeNull();
    consoleErr.mockRestore();
  });

  it("P1-3: coalescer breaks batch on non-contiguous session_seq and batches reasoning.delta", () => {
    const applied: GatewayEvent[] = [];
    const frames: Array<() => void> = [];
    const flushFrame = () => {
      while (frames.length > 0) frames.shift()?.();
    };
    const coalescer = createDeltaCoalescer((ev) => applied.push(ev), {
      requestFrame: (cb) => { frames.push(cb); return frames.length; },
      cancelFrame: () => { frames.length = 0; },
    });

    // Non-contiguous seq 10 -> 12 must NOT merge into 10..12 (gap 11 must remain detectable)
    coalescer.dispatch({ type: "message.delta", session_id: "s1", turn_id: "t1", session_seq: 10, payload: { text: "A" } } as GatewayEvent);
    coalescer.dispatch({ type: "message.delta", session_id: "s1", turn_id: "t1", session_seq: 12, payload: { text: "B" } } as GatewayEvent);
    flushFrame();

    expect(applied).toHaveLength(2);
    expect(applied[0]).toMatchObject({ session_seq: 10, session_seq_from: 10, payload: { text: "A" } });
    expect(applied[1]).toMatchObject({ session_seq: 12, session_seq_from: 12, payload: { text: "B" } });

    applied.length = 0;
    // Contiguous reasoning.delta batches together and flushes when switching to message.delta
    coalescer.dispatch({ type: "reasoning.delta", session_id: "s1", turn_id: "t1", session_seq: 13, payload: { text: "think " } } as GatewayEvent);
    coalescer.dispatch({ type: "reasoning.delta", session_id: "s1", turn_id: "t1", session_seq: 14, payload: { text: "hard" } } as GatewayEvent);
    coalescer.dispatch({ type: "message.delta", session_id: "s1", turn_id: "t1", session_seq: 15, payload: { text: "answer" } } as GatewayEvent);
    flushFrame();

    expect(applied).toHaveLength(2);
    expect(applied[0]).toMatchObject({ type: "reasoning.delta", session_seq_from: 13, session_seq: 14, payload: { text: "think hard" } });
    expect(applied[1]).toMatchObject({ type: "message.delta", session_seq_from: 15, session_seq: 15, payload: { text: "answer" } });
  });

  it("P1-4: terminateSessionStreamAtom only terminates the targeted session", () => {
    const store = createStore();
    store.set(applyGatewayEventAtom, { type: "message.delta", session_id: "s-missing", payload: { text: "a" } } as GatewayEvent);
    store.set(applyGatewayEventAtom, { type: "message.delta", session_id: "s-healthy", payload: { text: "b" } } as GatewayEvent);

    store.set(terminateSessionStreamAtom, "s-missing");

    const map = store.get(chatRuntimeBySessionAtom);
    expect(map["s-missing"]?.streamStatus).toBe("error");
    expect(map["s-healthy"]?.streamStatus).toBe("streaming");
  });
});
