import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayClient } from "./gateway-client";
import { runtime } from "./runtime";
import * as webappAuth from "./webapp-auth";
import * as versionCheck from "./version-check";
import * as telemetryStability from "./telemetry-stability";
import { rememberSessionMapping, resolveGatewaySessionId } from "./session-map";

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;

  constructor(public url: string) {
    MockWebSocket.instances.push(this);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
    this.onmessage?.({ data: JSON.stringify({ method: "event", params: { type: "gateway.ready", payload: {} } }) });
  }

  fail() {
    this.onerror?.();
  }

  /** 包括连接握手 client.capabilities 在内的全部写出帧。 */
  all: string[] = [];

  send(data: string) {
    this.all.push(data);
    const frame = JSON.parse(data) as { id?: string; method?: string };
    // 旧非规范内核不实现 runtime.describe，按 JSON-RPC -32601 回复。
    if (frame.method === "runtime.describe" && frame.id) {
      this.onmessage?.({
        data: JSON.stringify({
          jsonrpc: "2.0",
          id: frame.id,
          error: { code: -32601, message: "Method not found" },
        }),
      });
      return;
    }
    // 握手帧单独记，旧用例按「业务帧」数个数。
    if (frame.method !== "client.capabilities") this.sent.push(data);
  }

  close(code?: number, reason?: string) {
    this.readyState = MockWebSocket.CLOSED;
    (this.onclose as ((ev?: { code?: number; reason?: string }) => void) | null)?.(
      code === undefined ? undefined : { code, reason },
    );
  }
}

describe("GatewayClient", () => {
  it("can reconnect after the version gate was still checking", async () => {
    vi.spyOn(versionCheck, "assertCompatible").mockImplementationOnce(() => {
      throw new Error("backend version check has not completed");
    });
    const client = new GatewayClient();
    await expect(client.connect()).rejects.toThrow("version check");
    const retry = client.connect();
    expect(MockWebSocket.instances).toHaveLength(1);
    MockWebSocket.instances[0].open();
    await expect(retry).resolves.toBeUndefined();
    client.close();
  });
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
    vi.stubGlobal("window", {
      location: {
        href: "http://localhost:9545/tasks/s1",
        protocol: "http:",
      },
      __HERMES_SESSION_TOKEN__: "token with space",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("reuses the in-flight connection promise and encodes the token", async () => {
    const client = new GatewayClient();
    const first = client.connect();
    const second = client.connect();

    expect(first).toBe(second);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances[0].url).toContain("token=token+with+space");

    MockWebSocket.instances[0].open();
    await expect(first).resolves.toBeUndefined();
    client.close();
  });

  it("重连后在写入前重新检查首条消息是否已取消", async () => {
    const client = new GatewayClient();
    const onDispatched = vi.fn();
    let cancelled = false;
    const result = client.request("prompt.submit", { session_id: "s1", text: "hi" }, {
      dispatch: { beforeSend() { if (cancelled) throw Error("已取消"); }, onDispatched },
    });
    cancelled = true;
    const ws = MockWebSocket.instances[0];
    ws.open();
    await expect(result).rejects.toThrow("已取消");
    expect(ws.sent.some((frame) => JSON.parse(frame).method === "prompt.submit")).toBe(false);
    expect(onDispatched).not.toHaveBeenCalled();
    client.close();
  });

  it("超时后仅接受原请求的成功回执一次", async () => {
    vi.useFakeTimers();
    const client = new GatewayClient();
    const acknowledge = vi.fn();
    const result = client.request("prompt.submit", {}, { timeoutMs: 20, dispatch: {
      beforeSend() {}, onDispatched() {}, lateReceipt: { signal: new AbortController().signal, acknowledge },
    } });
    const ws = MockWebSocket.instances[0];
    ws.open();
    const timedOut = expect(result).rejects.toThrow("RPC timeout");
    await vi.advanceTimersByTimeAsync(21);
    await timedOut;
    const { id } = JSON.parse(ws.sent.at(-1)!);
    function reply(replyId: string) {
      ws.onmessage?.({ data: JSON.stringify({ jsonrpc: "2.0", id: replyId, result: {} }) });
    }
    reply("different-request");
    expect(acknowledge).not.toHaveBeenCalled();
    reply(id);
    reply(id);
    expect(acknowledge).toHaveBeenCalledOnce();
    client.close();
  });

  it("套接字接收写入后，即使丢失回执仍记录为已交给传输", async () => {
    vi.useFakeTimers();
    const client = new GatewayClient();
    const onDispatched = vi.fn();
    const result = client.request("prompt.submit", {}, {
      timeoutMs: 20, dispatch: { beforeSend() {}, onDispatched },
    });
    MockWebSocket.instances[0].open();
    const failure = expect(result).rejects.toThrow("RPC timeout");
    await vi.advanceTimersByTimeAsync(21);
    await failure;
    expect(onDispatched).toHaveBeenCalledTimes(1);
    client.close();
  });

  it("times out a stuck WebSocket handshake", async () => {
    vi.useFakeTimers();
    const client = new GatewayClient();
    const connected = client.connect({ timeoutMs: 25 });

    expect(MockWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(25);

    await expect(connected).rejects.toThrow("WebSocket connection timeout");
    expect(client.state).toBe("error");
    expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.CLOSED);
  });

  it("applies request connect timeout before RPC timeout", async () => {
    vi.useFakeTimers();
    const client = new GatewayClient();
    const request = client.request("prompt.submit", { session_id: "s1", text: "hi" }, {
      connectTimeoutMs: 10,
      timeoutMs: 10_000,
    });

    vi.advanceTimersByTime(10);

    await expect(request).rejects.toThrow("WebSocket connection timeout");
    expect(MockWebSocket.instances[0].sent).toHaveLength(0);
  });

  it("rejects all pending requests when the socket closes", async () => {
    const client = new GatewayClient();
    const connected = client.connect();
    MockWebSocket.instances[0].open();
    await connected;

    const request = client.request("prompt.submit", { session_id: "s1", text: "hi" });
    await vi.waitFor(() => {
      expect(MockWebSocket.instances[0].sent).toHaveLength(1);
    });

    client.close();
    await expect(request).rejects.toThrow("WebSocket closed");
  });

  it("moves an established connection to closed when the socket closes", async () => {
    const client = new GatewayClient();
    const connected = client.connect();
    MockWebSocket.instances[0].open();
    await connected;

    MockWebSocket.instances[0].close();

    expect(client.state).toBe("closed");
    client.close();
  });

  it("rejects pending requests and schedules reconnect when an established socket errors", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const client = new GatewayClient();
    client.enableAutoReconnect();
    const events: string[] = [];
    client.on("gateway.disconnected", () => events.push("disconnected"));

    const connected = client.connect();
    MockWebSocket.instances[0].open();
    await connected;

    const request = client.request("some.method", {});
    await Promise.resolve();

    MockWebSocket.instances[0].fail();

    await expect(request).rejects.toThrow("WebSocket connection failed");
    expect(client.state).toBe("error");
    expect(events).toEqual(["disconnected"]);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(MockWebSocket.instances).toHaveLength(2);

    client.close();
  });

  it("parses gateway events before notifying listeners", async () => {
    const client = new GatewayClient();
    const seen: unknown[] = [];
    client.onAny((event) => seen.push(event));

    const connected = client.connect();
    MockWebSocket.instances[0].open();
    await connected;

    MockWebSocket.instances[0].onmessage?.({
      data: JSON.stringify({
        method: "event",
        params: {
          type: "message.complete",
          session_id: "s1",
          payload: { text: "done" },
        },
      }),
    });

    expect(seen).toEqual([
      expect.objectContaining({ type: "gateway.ready" }),
      expect.objectContaining({
        type: "message.complete",
        session_id: "s1",
        payload: { text: "done" },
      }),
    ]);
    client.close();
  });

  it("emits gateway.disconnected on unexpected close", async () => {
    const client = new GatewayClient();
    const events: string[] = [];
    client.on("gateway.disconnected", () => events.push("disconnected"));

    const connected = client.connect();
    MockWebSocket.instances[0].open();
    await connected;

    MockWebSocket.instances[0].close();

    expect(events).toEqual(["disconnected"]);
    expect(client.state).toBe("closed");
  });

  it("suspends reconnect and emits gateway.auth_required on a 4401 close", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const client = new GatewayClient();
    client.enableAutoReconnect();
    const events: string[] = [];
    client.on("gateway.auth_required", () => events.push("auth_required"));

    const connected = client.connect();
    MockWebSocket.instances[0].open();
    await connected;

    MockWebSocket.instances[0].close(4401, "unauthenticated");

    expect(events).toContain("auth_required");
    // No new socket even after well past the backoff — blind reconnect is off.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(MockWebSocket.instances).toHaveLength(1);

    // forceReconnect clears the auth-suspend gate and reconnects.
    client.forceReconnect("relogin");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(MockWebSocket.instances.length).toBeGreaterThan(1);
  });

  it("clears 4401 suspension on a successful direct dial and retries a later transient close", async () => {
    vi.useFakeTimers();
    const client = new GatewayClient();
    client.enableAutoReconnect();
    const initial = client.connect();
    MockWebSocket.instances[0].open();
    await initial;
    MockWebSocket.instances[0].close(4401, "expired");
    expect(client.isAuthSuspended).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(MockWebSocket.instances).toHaveLength(1);

    // An explicit successful connect can follow re-auth without forceReconnect.
    const login = client.connect();
    expect(client.isAuthSuspended).toBe(true);
    MockWebSocket.instances[1].open();
    await login;
    expect(client.isAuthSuspended).toBe(false);
    MockWebSocket.instances[1].close(1006);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(MockWebSocket.instances).toHaveLength(3);
    client.close();
  });

  it("keeps normal backoff on a non-auth (1006-like) close", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const client = new GatewayClient();
    client.enableAutoReconnect();
    const connected = client.connect();
    MockWebSocket.instances[0].open();
    await connected;

    MockWebSocket.instances[0].close(1006, "abnormal");
    // A transient close schedules a reconnect (new socket after backoff).
    await vi.advanceTimersByTimeAsync(1_000);
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it("does not emit gateway.disconnected on intentional close", async () => {
    const client = new GatewayClient();
    const events: string[] = [];
    client.on("gateway.disconnected", () => events.push("disconnected"));

    const connected = client.connect();
    MockWebSocket.instances[0].open();
    await connected;

    client.close();

    expect(events).toEqual([]);
    expect(client.state).toBe("idle");
  });

  it("rejects an in-flight connection when closed intentionally", async () => {
    const client = new GatewayClient();
    const events: string[] = [];
    client.on("gateway.disconnected", () => events.push("disconnected"));

    const connecting = client.connect({ timeoutMs: 1_000 });
    expect(client.state).toBe("connecting");

    client.close();

    await expect(connecting).rejects.toThrow("WebSocket closed");
    expect(events).toEqual([]);
    expect(client.state).toBe("idle");
  });

  it("auto-reconnects when enabled", async () => {
    vi.useFakeTimers();
    const client = new GatewayClient();
    client.enableAutoReconnect();

    const connected = client.connect();
    MockWebSocket.instances[0].open();
    await connected;

    expect(MockWebSocket.instances).toHaveLength(1);
    MockWebSocket.instances[0].close();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(MockWebSocket.instances.length).toBeGreaterThanOrEqual(2);

    client.close();
  });

  it("does not auto-reconnect when disabled", async () => {
    vi.useFakeTimers();
    const client = new GatewayClient();

    const connected = client.connect();
    MockWebSocket.instances[0].open();
    await connected;

    MockWebSocket.instances[0].close();

    await vi.advanceTimersByTimeAsync(5_000);
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it("resets reconnect attempts after successful connection", async () => {
    vi.useFakeTimers();
    const client = new GatewayClient();
    client.enableAutoReconnect();

    const connected = client.connect();
    MockWebSocket.instances[0].open();
    await connected;

    MockWebSocket.instances[0].close();
    await vi.advanceTimersByTimeAsync(2_000);

    const reconnectWs = MockWebSocket.instances[1];
    expect(reconnectWs).toBeDefined();
    reconnectWs.open();
    await vi.advanceTimersByTimeAsync(0);

    expect(client.state).toBe("open");
    client.close();
  });

  describe("reconnect backoff", () => {
    it("uses exponential backoff: 1s, 2s, 4s", async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0);
      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      MockWebSocket.instances[0].close();
      await vi.advanceTimersByTimeAsync(999);
      expect(MockWebSocket.instances).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(MockWebSocket.instances).toHaveLength(2);

      MockWebSocket.instances[1].close();
      await vi.advanceTimersByTimeAsync(1999);
      expect(MockWebSocket.instances).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(MockWebSocket.instances).toHaveLength(3);

      MockWebSocket.instances[2].close();
      await vi.advanceTimersByTimeAsync(3999);
      expect(MockWebSocket.instances).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(MockWebSocket.instances).toHaveLength(4);

      client.close();
    });

    it("caps backoff delay at 15s (official desktop parity)", async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0);
      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      // 1s, 2s, 4s, 8s, then capped: min(1s·2^min(n,4), 15s) = 15s
      for (let i = 0; i < 5; i++) {
        MockWebSocket.instances[i].close();
        await vi.advanceTimersByTimeAsync(Math.min(1000 * Math.pow(2, Math.min(i, 4)), 15_000));
      }
      expect(MockWebSocket.instances).toHaveLength(6);

      MockWebSocket.instances[5].close();
      await vi.advanceTimersByTimeAsync(14_999);
      expect(MockWebSocket.instances).toHaveLength(6);
      await vi.advanceTimersByTimeAsync(1);
      expect(MockWebSocket.instances).toHaveLength(7);

      MockWebSocket.instances[6].close();
      await vi.advanceTimersByTimeAsync(14_999);
      expect(MockWebSocket.instances).toHaveLength(7);
      await vi.advanceTimersByTimeAsync(1);
      expect(MockWebSocket.instances).toHaveLength(8);

      client.close();
    });

    it("close() cancels pending reconnect", async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0);
      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      MockWebSocket.instances[0].close();
      client.close();

      await vi.advanceTimersByTimeAsync(5_000);
      expect(MockWebSocket.instances).toHaveLength(1);
    });

    it("disableAutoReconnect cancels pending timer", async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0);
      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      MockWebSocket.instances[0].close();
      client.disableAutoReconnect();

      await vi.advanceTimersByTimeAsync(5_000);
      expect(MockWebSocket.instances).toHaveLength(1);
    });

    it("connect timeout triggers reconnect when auto-reconnect enabled", async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0);
      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect({ timeoutMs: 50 });
      vi.advanceTimersByTime(50);
      await expect(connected).rejects.toThrow("WebSocket connection timeout");

      await vi.advanceTimersByTimeAsync(1_000);
      expect(MockWebSocket.instances).toHaveLength(2);

      client.close();
    });

    it("concurrent connect() during reconnect reuses in-flight promise", async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0);
      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      MockWebSocket.instances[0].close();
      await vi.advanceTimersByTimeAsync(1_000);

      const p1 = client.connect();
      const p2 = client.connect();
      expect(p1).toBe(p2);

      MockWebSocket.instances[1].open();
      await p1;
      expect(client.state).toBe("open");

      client.close();
    });

    it("successful reconnect resets backoff to 1s", async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0);
      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      MockWebSocket.instances[0].close();
      await vi.advanceTimersByTimeAsync(1_000);
      MockWebSocket.instances[1].close();
      await vi.advanceTimersByTimeAsync(2_000);

      MockWebSocket.instances[2].open();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.state).toBe("open");

      MockWebSocket.instances[2].close();
      await vi.advanceTimersByTimeAsync(999);
      expect(MockWebSocket.instances).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(MockWebSocket.instances).toHaveLength(4);

      client.close();
    });

    it("tracks state transitions through reconnect cycle", async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0);
      const client = new GatewayClient();
      client.enableAutoReconnect();
      const states: string[] = [];
      client.onState((s) => states.push(s));

      expect(states).toEqual(["idle"]);

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;
      expect(states).toEqual(["idle", "connecting", "open"]);

      MockWebSocket.instances[0].close();
      expect(states).toEqual(["idle", "connecting", "open", "closed"]);

      await vi.advanceTimersByTimeAsync(1_000);
      MockWebSocket.instances[1].open();
      await vi.advanceTimersByTimeAsync(0);
      expect(states).toEqual(["idle", "connecting", "open", "closed", "connecting", "open"]);

      client.close();
      expect(states).toEqual(["idle", "connecting", "open", "closed", "connecting", "open", "idle"]);
    });
  });

  describe("explicit reconnect", () => {
    it("publishes the pending dial before notifying state listeners", async () => {
      const client = new GatewayClient();
      let reentrant: Promise<void> | undefined;
      client.onState((state) => {
        if (state === "connecting") reentrant = client.connect();
      });
      const connected = client.connect();
      expect(reentrant).toBe(connected);
      expect(MockWebSocket.instances).toHaveLength(1);
      MockWebSocket.instances[0].open();
      await connected;
      client.close();
    });

    it("retries a synchronous dial failure after forceReconnect without parallel sockets", async () => {
      vi.useFakeTimers();
      let fail = true;
      const client = new GatewayClient((url) => {
        if (fail) {
          fail = false;
          throw new Error("runtime restarting");
        }
        return new MockWebSocket(url) as unknown as WebSocket;
      });
      client.enableAutoReconnect();
      client.forceReconnect();
      expect(client.state).toBe("error");
      await vi.advanceTimersByTimeAsync(1500);
      expect(MockWebSocket.instances).toHaveLength(1);
      MockWebSocket.instances[0].open();
      expect(client.state).toBe("open");
      client.close();
    });

    it("restores a deliberately closed socket and wake listeners when a backend switch fails", async () => {
      const unsubscribe = vi.fn();
      const resume = vi.fn(() => unsubscribe);
      Object.assign(window, { hermesDesktop: { onSystemResume: resume } });
      const client = new GatewayClient();
      client.enableAutoReconnect();
      const initial = client.connect();
      MockWebSocket.instances[0].open();
      await initial;
      client.close();
      client.forceReconnect("connection-switch-failed");
      expect(resume).toHaveBeenCalledTimes(2);
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect(MockWebSocket.instances).toHaveLength(2);
      const connected = client.connect();
      MockWebSocket.instances[1].open();
      await connected;
      expect(client.state).toBe("open");
      client.close();
    });

    it("can manually replace a pending dial with automatic retries disabled", async () => {
      const client = new GatewayClient();
      const initial = client.connect();
      client.forceReconnect();
      await expect(initial).rejects.toThrow("connection lost");
      const active = client.connect();
      expect(MockWebSocket.instances).toHaveLength(2);
      expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.CLOSED);
      MockWebSocket.instances[0].open();
      expect(client.state).toBe("connecting");
      MockWebSocket.instances[1].open();
      await active;
      client.close();
    });

    it.each(["ticket", "version"])("keeps a synchronous retry from the %s error listener", async (gate) => {
      const pending = new Promise<never>(() => {});
      if (gate === "ticket") {
        vi.spyOn(runtime, "isGatewayWebapp").mockReturnValue(true);
        vi.spyOn(webappAuth, "connectWebappWithTicket")
          .mockImplementationOnce(async (_, hooks) => {
            await Promise.resolve();
            hooks.onRetryableError();
            throw new Error("offline");
          })
          .mockReturnValue(pending);
      } else {
        vi.spyOn(runtime, "platform", "get").mockReturnValue("tauri");
        vi.spyOn(versionCheck, "getVersionCheckState").mockReturnValue({ kind: "unavailable", reason: "offline" });
        vi.spyOn(versionCheck, "ensureBackendCompatible")
          .mockRejectedValueOnce(new Error("offline")).mockReturnValue(pending);
      }
      const client = new GatewayClient();
      let retry: Promise<void> | undefined;
      client.onState((state) => {
        if (state === "error") retry = client.connect();
      });
      const first = client.connect();
      await expect(first).rejects.toThrow("offline");
      expect(retry).toBeDefined();
      expect(retry).not.toBe(first);
      expect(client.connect()).toBe(retry);
      client.close();
      await expect(retry).rejects.toThrow();
    });

    it("invalidates an old ticket before a new dial and ignores a late auth rejection", async () => {
      vi.spyOn(runtime, "isGatewayWebapp").mockReturnValue(true);
      let oldHooks!: Parameters<typeof webappAuth.connectWebappWithTicket>[1];
      vi.spyOn(webappAuth, "connectWebappWithTicket")
        .mockImplementationOnce(async (_, hooks) => {
          oldHooks = hooks;
          await new Promise(() => {});
        })
        .mockImplementationOnce(async (_, hooks) => {
          await Promise.resolve();
          return hooks.dial(["new"]);
        });
      const client = new GatewayClient();
      const first = client.connect();
      expect(client.connect()).toBe(first);
      client.forceReconnect("refresh");
      await expect(first).rejects.toThrow("connection lost");
      expect(oldHooks.isClosed()).toBe(true);
      await oldHooks.dial(["old"]);
      oldHooks.onAuthDenied();
      expect(MockWebSocket.instances).toHaveLength(1);
      MockWebSocket.instances[0].open();
      await client.connect();
      expect(client.state).toBe("open");
      client.close();
    });

    it("never redials after close while the backoff timer is refreshing credentials", async () => {
      vi.useFakeTimers();
      let finish!: (url: string) => void;
      const refresh = vi.spyOn(runtime, "refreshGatewayUrl")
        .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      const client = new GatewayClient();
      client.enableAutoReconnect();
      const initial = client.connect();
      MockWebSocket.instances[0].open();
      await initial;
      MockWebSocket.instances[0].close(1006);
      await vi.advanceTimersByTimeAsync(1500);
      expect(refresh).toHaveBeenCalledOnce();
      client.close();
      finish("ws://localhost");
      await vi.advanceTimersByTimeAsync(1);
      expect(MockWebSocket.instances).toHaveLength(1);
      expect(client.state).toBe("idle");
    });
  });

  describe("stale socket isolation", () => {
    it("keeps the active connection promise when an old socket closes late", async () => {
      const client = new GatewayClient();

      const failed = client.connect();
      const stale = MockWebSocket.instances[0];
      stale.fail();
      await expect(failed).rejects.toThrow("WebSocket connection failed");

      const reconnecting = client.connect();
      const sameReconnect = client.connect();
      expect(sameReconnect).toBe(reconnecting);

      stale.close();

      expect(client.connect()).toBe(reconnecting);
      expect(MockWebSocket.instances).toHaveLength(2);

      MockWebSocket.instances[1].open();
      await expect(reconnecting).resolves.toBeUndefined();
      client.close();
    });

    it("does not let an old socket close reject pending RPC on the active socket", async () => {
      const client = new GatewayClient();

      const failed = client.connect();
      const stale = MockWebSocket.instances[0];
      stale.fail();
      await expect(failed).rejects.toThrow("WebSocket connection failed");

      const connected = client.connect();
      const active = MockWebSocket.instances[1];
      active.open();
      await connected;

      const request = client.request<{ ok: boolean }>("some.method", {});
      await Promise.resolve();
      expect(active.sent).toHaveLength(1);
      const { id } = JSON.parse(active.sent[0]!);

      stale.close();
      active.onmessage?.({
        data: JSON.stringify({ jsonrpc: "2.0", id, result: { ok: true } }),
      });

      await expect(request).resolves.toEqual({ ok: true });
      expect(client.state).toBe("open");
      client.close();
    });

    it("ignores RPC frames delivered by stale sockets", async () => {
      const client = new GatewayClient();

      const failed = client.connect();
      const stale = MockWebSocket.instances[0];
      stale.fail();
      await expect(failed).rejects.toThrow("WebSocket connection failed");

      const connected = client.connect();
      const active = MockWebSocket.instances[1];
      active.open();
      await connected;

      const request = client.request<{ ok: boolean }>("some.method", {});
      await Promise.resolve();
      const { id } = JSON.parse(active.sent[0]!);

      stale.onmessage?.({
        data: JSON.stringify({ jsonrpc: "2.0", id, result: { ok: false } }),
      });
      active.onmessage?.({
        data: JSON.stringify({ jsonrpc: "2.0", id, result: { ok: true } }),
      });

      await expect(request).resolves.toEqual({ ok: true });
      client.close();
    });
  });

  describe("idle connection liveness", () => {
    it("does not send synthetic ping frames during long idle periods", async () => {
      vi.useFakeTimers();
      const client = new GatewayClient();
      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      const ws = MockWebSocket.instances[0];
      expect(ws.sent).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(120_000);
      expect(ws.sent).toHaveLength(0);
      expect(client.state).toBe("open");

      client.close();
    });

    it("keeps an idle open socket instead of failing after the old 40s heartbeat window", async () => {
      vi.useFakeTimers();
      const client = new GatewayClient();
      const disconnects: string[] = [];
      client.on("gateway.disconnected", () => disconnects.push("d"));

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      expect(client.state).toBe("open");

      await vi.advanceTimersByTimeAsync(40_000);
      expect(client.state).toBe("open");
      expect(disconnects).toHaveLength(0);

      client.close();
    });

    it("pending requests are rejected by RPC timeout, not heartbeat timeout", async () => {
      vi.useFakeTimers();
      const client = new GatewayClient();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      let settled = false;
      const result = client.request("some.method", {}, { timeoutMs: 120_000 })
        .then(() => null)
        .finally(() => { settled = true; })
        .catch((err: Error) => err);
      await vi.advanceTimersByTimeAsync(0);

      await vi.advanceTimersByTimeAsync(40_000);
      expect(settled).toBe(false);
      expect(client.state).toBe("open");

      await vi.advanceTimersByTimeAsync(80_000);

      const error = await result;
      expect(error).toBeInstanceOf(Error);
      expect(error!.message).toBe("RPC timeout: some.method");
      client.close();
    });
  });

  describe("wake recovery", () => {
    it("watchdog detects clock skew and force-reconnects", async () => {
      vi.useFakeTimers();
      const baseTime = new Date("2026-05-10T12:00:00Z").getTime();
      vi.setSystemTime(baseTime);

      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;
      expect(client.state).toBe("open");
      expect(MockWebSocket.instances).toHaveLength(1);

      // 正常 watchdog tick——gap ≈ 2000ms，不触发 wake
      await vi.advanceTimersByTimeAsync(2_000);
      expect(MockWebSocket.instances).toHaveLength(1);
      expect(client.state).toBe("open");

      // 模拟 macOS 合盖：墙上时间跳了 60s 但 timer queue 被冻结
      vi.setSystemTime(baseTime + 60_000);
      await vi.advanceTimersByTimeAsync(2_000);

      // An open socket gets the Core ping budget before redial.
      expect(MockWebSocket.instances).toHaveLength(1);
      expect(JSON.parse(MockWebSocket.instances[0].sent.at(-1)!).method).toBe("gateway.ping");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(MockWebSocket.instances).toHaveLength(2);
      expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.CLOSED);

      client.close();
    });

    it("visibilitychange to visible does NOT tear down a healthy WS", async () => {
      // Capture the handler so we can fire the event ourselves regardless of jsdom presence.
      const captured: { handler: (() => void) | null } = { handler: null };
      const fakeDocument = {
        visibilityState: "visible" as DocumentVisibilityState,
        addEventListener: (name: string, handler: () => void) => {
          if (name === "visibilitychange") captured.handler = handler;
        },
        removeEventListener: () => {},
      };
      vi.stubGlobal("document", fakeDocument);
      vi.stubGlobal("window", {
        location: { href: "http://localhost:9545/tasks/s1", protocol: "http:" },
        __HERMES_SESSION_TOKEN__: "token",
        addEventListener: () => {},
        removeEventListener: () => {},
      });

      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;
      expect(client.state).toBe("open");
      expect(MockWebSocket.instances).toHaveLength(1);

      const disconnects: string[] = [];
      client.on("gateway.disconnected", () => disconnects.push("d"));

      // 模拟用户 alt-tab 切回 Electron 窗口——visibilityState 仍是 visible，
      // 健康的 WS 不该被 tear down，UI 不该看到 gateway.disconnected。
      captured.handler?.();
      await Promise.resolve();

      expect(MockWebSocket.instances).toHaveLength(1);
      expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.OPEN);
      expect(client.state).toBe("open");
      expect(disconnects).toHaveLength(0);

      client.close();
    });

    it("desktop runtime skips JS watchdog because powerMonitor IPC handles wake", async () => {
      vi.useFakeTimers();
      const baseTime = new Date("2026-05-10T12:00:00Z").getTime();
      vi.setSystemTime(baseTime);

      // Electron preload 注入 hermesDesktop.onSystemResume——表示有真正的
      // OS 唤醒信号源，不需要 setInterval 兜底。
      vi.stubGlobal("window", {
        location: { href: "http://localhost:9545/tasks/s1", protocol: "http:" },
        __HERMES_SESSION_TOKEN__: "token",
        hermesDesktop: { onSystemResume: () => () => {} },
      });

      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;
      expect(MockWebSocket.instances).toHaveLength(1);

      // 即使墙上时间跳了 60s（模拟主线程被长任务/合盖卡住），桌面端也不应
      // 把健康连接 tear down——因为 powerMonitor 才是权威唤醒源。
      vi.setSystemTime(baseTime + 60_000);
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.advanceTimersByTimeAsync(2_000);

      expect(MockWebSocket.instances).toHaveLength(1);
      expect(client.state).toBe("open");

      client.close();
    });

    it("retires self mappings on socket replacement and explicit close", async () => {
      const client = new GatewayClient();
      const first = client.connect();
      const socket = MockWebSocket.instances[0]!;
      socket.open();
      await first;
      rememberSessionMapping("self", "self", "default");
      expect(resolveGatewaySessionId("self")).toBe("self");
      socket.readyState = 2; // CLOSING, the old onclose has not fired
      expect(client.socketOpen).toBe(false);
      const second = client.connect();
      MockWebSocket.instances[1]!.open();
      await second;
      expect(resolveGatewaySessionId("self")).toBeUndefined();
      rememberSessionMapping("self", "self", "default");
      socket.onclose?.();
      expect(resolveGatewaySessionId("self")).toBe("self");
      client.close();
      expect(resolveGatewaySessionId("self")).toBeUndefined();
    });

    it("forceReconnect tears down current socket and reconnects immediately", async () => {
      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;
      expect(MockWebSocket.instances).toHaveLength(1);

      client.forceReconnect("test");

      expect(MockWebSocket.instances[0].readyState).toBe(MockWebSocket.CLOSED);
      expect(MockWebSocket.instances).toHaveLength(2);

      client.close();
    });

    it("wake rejects pending RPCs instead of leaving them to RPC timeout", async () => {
      const client = new GatewayClient();
      client.enableAutoReconnect();

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      const rpc = client.request("some.method", {});
      await Promise.resolve();
      expect(MockWebSocket.instances[0].sent).toHaveLength(1);

      client.forceReconnect("test");

      await expect(rpc).rejects.toThrow(/WebSocket connection lost/);
      client.close();
    });

    it("wake resets reconnect backoff so retries don't sit in the 15s ceiling", async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, "random").mockReturnValue(0);
      const baseTime = new Date("2026-05-10T12:00:00Z").getTime();
      vi.setSystemTime(baseTime);

      const client = new GatewayClient();
      client.enableAutoReconnect();

      // 先连开，再让若干次 close 把 backoff 推到 8s+
      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      MockWebSocket.instances[0].close();
      await vi.advanceTimersByTimeAsync(1_000);
      MockWebSocket.instances[1].close();
      await vi.advanceTimersByTimeAsync(2_000);
      MockWebSocket.instances[2].close();
      // 此时 reconnectAttempts = 3，下次 backoff 会是 8s
      const beforeWake = MockWebSocket.instances.length;

      // 模拟睡过觉
      vi.setSystemTime(Date.now() + 60_000);
      await vi.advanceTimersByTimeAsync(2_000);

      // wake 立刻拉一个新连接，不等 backoff
      expect(MockWebSocket.instances.length).toBe(beforeWake + 1);
      const wokenWs = MockWebSocket.instances[MockWebSocket.instances.length - 1];
      wokenWs.open();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.state).toBe("open");

      // 唤醒后再次断线，下个 backoff 应该回到 1s（attempts 被重置过）
      wokenWs.close();
      await vi.advanceTimersByTimeAsync(999);
      expect(MockWebSocket.instances.length).toBe(beforeWake + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(MockWebSocket.instances.length).toBe(beforeWake + 2);

      client.close();
    });
  });

  describe("listener broadcast", () => {
    it("all onAny listeners receive the same event", async () => {
      const client = new GatewayClient();
      const a: string[] = [];
      const b: string[] = [];
      client.onAny((ev) => a.push(ev.type));
      client.onAny((ev) => b.push(ev.type));

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      MockWebSocket.instances[0].onmessage?.({
        data: JSON.stringify({
          method: "event",
          params: { type: "message.start", session_id: "s1", payload: {} },
        }),
      });

      expect(a).toEqual(["gateway.ready", "message.start"]);
      expect(b).toEqual(["gateway.ready", "message.start"]);
      client.close();
    });

    it("all typed listeners receive matching events", async () => {
      const client = new GatewayClient();
      const a: unknown[] = [];
      const b: unknown[] = [];
      client.on("message.complete", (ev) => a.push(ev));
      client.on("message.complete", (ev) => b.push(ev));

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      MockWebSocket.instances[0].onmessage?.({
        data: JSON.stringify({
          method: "event",
          params: { type: "message.complete", session_id: "s1", payload: { text: "done" } },
        }),
      });

      expect(a).toHaveLength(1);
      expect(b).toHaveLength(1);
      expect(a[0]).toEqual(b[0]);
      client.close();
    });

    it("unsubscribing one listener does not affect others", async () => {
      const client = new GatewayClient();
      const a: string[] = [];
      const b: string[] = [];
      const unsubA = client.onAny((ev) => a.push(ev.type));
      client.onAny((ev) => b.push(ev.type));

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      unsubA();

      MockWebSocket.instances[0].onmessage?.({
        data: JSON.stringify({
          method: "event",
          params: { type: "message.start", session_id: "s1", payload: {} },
        }),
      });

      expect(a).toEqual(["gateway.ready"]);
      expect(b).toEqual(["gateway.ready", "message.start"]);
      client.close();
    });

    it("all onState listeners receive transitions", async () => {
      const client = new GatewayClient();
      const a: string[] = [];
      const b: string[] = [];
      client.onState((s) => a.push(s));
      client.onState((s) => b.push(s));

      const connected = client.connect();
      MockWebSocket.instances[0].open();
      await connected;

      expect(a).toEqual(["idle", "connecting", "open"]);
      expect(b).toEqual(["idle", "connecting", "open"]);
      client.close();
    });

    it("onState fires immediately with current state", () => {
      const client = new GatewayClient();
      const states: string[] = [];
      client.onState((s) => states.push(s));
      expect(states).toEqual(["idle"]);
      client.close();
    });
  });
});

describe("GatewayClient 服务端请求（新内核）", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
    vi.stubGlobal("window", {
      location: { href: "http://localhost:9545/tasks/s1", protocol: "http:" },
      __HERMES_SESSION_TOKEN__: "t",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function connected() {
    const client = new GatewayClient();
    const events: Array<{ type: string; session_id?: string; payload?: any }> = [];
    client.onAny((event) => { if (event.type !== "gateway.ready") events.push(event as any); });
    const ready = client.connect();
    const ws = MockWebSocket.instances[0];
    ws.open();
    await ready;
    const deliver = (frame: unknown) => ws.onmessage?.({ data: JSON.stringify(frame) });
    const sent = () => ws.all.map((frame) => JSON.parse(frame));
    return { client, ws, events, deliver, sent };
  }

  it("连上后第一帧声明 server_requests", async () => {
    const { client, sent, deliver } = await connected();
    const [first] = sent();
    expect(first).toMatchObject({ method: "client.capabilities", params: { server_requests: true } });
    expect(client.serverRequestsSupported).toBeNull();
    deliver({ jsonrpc: "2.0", id: first.id, result: { server_requests: ["clarify"] } });
    expect(client.serverRequestsSupported).toBe(true);
    client.close();
  });

  it("旧内核拒绝 client.capabilities 时退回旧协议", async () => {
    const { client, sent, deliver } = await connected();
    deliver({ jsonrpc: "2.0", id: sent()[0].id, error: { code: -32601, message: "unknown method" } });
    expect(client.serverRequestsSupported).toBe(false);
    // 旧协议的 request_id 照旧走 *.respond。
    const answer = client.request("sudo.respond", { request_id: "abcd1234", password: "pw" });
    await Promise.resolve();
    const frame = sent().at(-1);
    expect(frame).toMatchObject({ method: "sudo.respond", params: { request_id: "abcd1234", password: "pw" } });
    deliver({ jsonrpc: "2.0", id: frame.id, result: { status: "ok" } });
    await expect(answer).resolves.toEqual({ status: "ok" });
    client.close();
  });

  it("clarify 请求翻成 clarify.request，逐题锁定走 clarify.lock", async () => {
    const { client, events, deliver, sent } = await connected();
    deliver({
      jsonrpc: "2.0", id: "srq-000000000001", method: "clarify",
      params: { session_id: "s1", questions: [{ qid: "q1", question: "选哪个？", choices: ["A", "B"], multi_select: false }] },
    });
    expect(events.at(-1)).toMatchObject({
      type: "clarify.request", session_id: "s1",
      payload: { request_id: "srq-000000000001", questions: [{ qid: "q1", question: "选哪个？" }] },
    });

    const locked = client.request("clarify.respond", {
      session_id: "s1", profile: "reviewer", request_id: "srq-000000000001", question_id: "q1", answer: "A",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const frame = sent().at(-1);
    // 契约里 clarify.lock 没有 session_id：带上会被新网关以 4000 拒绝。
    expect(frame).toMatchObject({ method: "clarify.lock", params: { request_id: "srq-000000000001", question_id: "q1", answer: "A" } });
    expect(frame.params).not.toHaveProperty("session_id");
    deliver({ jsonrpc: "2.0", id: frame.id, result: { status: "ok", remaining: [] } });
    expect(frame.params.profile).toBe("reviewer");
    await expect(locked).resolves.toEqual({ status: "ok", remaining: [] });
    client.close();
  });

  it("已结束的提问锁定返回 expired 时卡片收起", async () => {
    const { client, deliver, sent } = await connected();
    const locked = client.request("clarify.respond", { request_id: "srq-000000000009", question_id: "q1", answer: "A" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    deliver({ jsonrpc: "2.0", id: sent().at(-1).id, result: { status: "expired" } });
    await expect(locked).resolves.toEqual({ status: "expired", remaining: [] });
    client.close();
  });

  it("跳过整组提问、sudo、密钥都以 response 帧作答", async () => {
    const { client, deliver, sent, events } = await connected();
    deliver({ jsonrpc: "2.0", id: "srq-0000000000a1", method: "sudo", params: { session_id: "s1", command: "sudo ls" } });
    deliver({ jsonrpc: "2.0", id: "srq-0000000000a2", method: "secret", params: { session_id: "s1", env_var: "API_KEY", prompt: "填一下" } });
    expect(events.map((event) => event.type)).toEqual(["sudo.request", "secret.request"]);
    expect(events[0].payload).toEqual({ request_id: "srq-0000000000a1", command: "sudo ls" });
    expect(events[1].payload).toEqual({ request_id: "srq-0000000000a2", env_var: "API_KEY", prompt: "填一下" });

    await expect(client.request("sudo.respond", { request_id: "srq-0000000000a1", password: "pw" })).resolves.toEqual({ status: "ok" });
    await expect(client.request("secret.respond", { request_id: "srq-0000000000a2", value: "sk" })).resolves.toEqual({ status: "ok" });
    await expect(client.request("clarify.respond", { session_id: "s1", request_id: "srq-0000000000a3", answer: "" })).resolves.toEqual({ status: "ok" });
    expect(sent().slice(-3)).toEqual([
      { jsonrpc: "2.0", id: "srq-0000000000a1", result: { value: "pw" } },
      { jsonrpc: "2.0", id: "srq-0000000000a2", result: { value: "sk" } },
      { jsonrpc: "2.0", id: "srq-0000000000a3", result: { outcome: "cancelled" } },
    ]);
    client.close();
  });

  it("approval 请求翻成 approval.request，撤回时按审批 id 收起卡片", async () => {
    const { client, deliver, events } = await connected();
    deliver({
      jsonrpc: "2.0", id: "srq-0000000000b1", method: "approval",
      params: { session_id: "s1", request_id: "ap-1", command: "rm -rf /tmp/x", description: "危险命令", choices: ["once", "deny"] },
    });
    expect(events.at(-1)).toMatchObject({
      type: "approval.request", session_id: "s1",
      payload: { request_id: "ap-1", command: "rm -rf /tmp/x", description: "危险命令" },
    });
    expect(events.at(-1)!.payload).not.toHaveProperty("session_id");
    deliver({ method: "event", params: { type: "request.cancel", session_id: "s1", payload: { id: "srq-0000000000b1", method: "approval", reason: "resolved" } } });
    expect(events.map((event) => event.type)).toContain("approval.expire");
    expect(events.find((event) => event.type === "approval.expire")!.payload).toEqual({ request_id: "ap-1" });
    client.close();
  });

  it("request.cancel 收起提问与 sudo 卡片", async () => {
    const { client, deliver, events } = await connected();
    deliver({ jsonrpc: "2.0", id: "srq-0000000000c1", method: "sudo", params: { session_id: "s1" } });
    deliver({ method: "event", params: { type: "request.cancel", session_id: "s1", payload: { id: "srq-0000000000c1", method: "sudo", reason: "timeout" } } });
    deliver({ method: "event", params: { type: "request.cancel", session_id: "s1", payload: { id: "srq-0000000000c2", method: "clarify", reason: "interrupted" } } });
    const expires = events.filter((event) => event.type.endsWith(".expire"));
    expect(expires).toEqual([
      expect.objectContaining({ type: "sudo.expire", session_id: "s1", payload: { request_id: "srq-0000000000c1" } }),
      expect.objectContaining({ type: "clarify.expire", session_id: "s1", payload: { request_id: "srq-0000000000c2" } }),
    ]);
    client.close();
  });

  it("没有界面的服务端请求立刻回 -32601", async () => {
    const { client, deliver, sent, events } = await connected();
    for (const method of ["terminal.read", "preview.read", "preview.act", "window.read", "tour", "theme.pick", "setup_beat", "vault.code", "display.install.sudo"]) {
      deliver({ jsonrpc: "2.0", id: `srq-${method}`, method, params: { session_id: "s1" } });
      expect(sent().at(-1)).toMatchObject({ id: `srq-${method}`, error: { code: -32601 } });
    }
    expect(events).toEqual([]);
    client.close();
  });

  it("首次 resume 识别 Canonical 并按最新 prompt_id、generation 应答，保留旧协议", async () => {
    const { client, deliver, sent, events } = await connected();
    const legacy = { session_id: "s1", request_id: "old", choice: "approve" };
    const before = client.request("approval.respond", legacy);
    await Promise.resolve();
    expect(sent().at(-1).params).toEqual(legacy);
    deliver({ id: sent().at(-1).id, result: { resolved: 1 } });
    await before;

    const resumed = client.request("session.resume", { session_id: "s1" });
    await Promise.resolve();
    const prompt = { kind: "approval", prompt_id: "a", execution_generation: 7, choices: ["once", "deny"] };
    deliver({ id: sent().at(-1).id, result: {
      session_id: "s1", prompts: [prompt], execution_generation: 7, info: { desktop_protocol: "hermes-gateway-v1" },
    } });
    expect(await resumed).toMatchObject({ pending_prompts: [{ ...prompt, request_id: "a" }] });
    const event = { kind: "clarify", prompt_id: "c", execution_generation: 7, question: "Q?", choices: [] };
    deliver({ method: "event", params: { type: "clarify.request", session_id: "s1", payload: event } });
    expect(events.at(-1)?.payload).toEqual({ ...event, request_id: "c" });
    for (const [method, id, input, expected] of [
      ["approval.respond", "a", { choice: "approve" }, { choice: "once" }],
      ["clarify.respond", "c", { answer: "A" }, { answer: "A" }],
    ] as const) {
      const reply = client.request(method, { session_id: "s1", request_id: id, ...input });
      await Promise.resolve();
      const frame = sent().at(-1);
      expect(frame.method).toBe(method);
      expect(frame.params).toEqual({ session_id: "s1", prompt_id: id, execution_generation: 7, ...expected });
      deliver({ id: frame.id, result: { status: "resolved", prompt_id: id } });
      await reply;
    }
    client.close();
  });

  it("同 ID 未绑定 epoch 暂存至对应 resume，混用其他订阅的帧不分发", async () => {
    const { client, deliver, sent, events } = await connected();
    const resume = async (profile: string) => {
      const promise = client.request("session.resume", { session_id: "same", profile });
      await Promise.resolve();
      deliver({ id: sent().at(-1).id, result: {
        session_id: "same", replay_epoch: "ep-" + profile, subscription_id: "sub-" + profile,
        last_sequence: 0, execution_generation: 3,
      } });
      await promise;
    };
    await resume("chief");
    const push = (epoch: string, subscription: string) => deliver({ method: "event", params: {
      session_id: "same", type: "message.delta", replay_epoch: epoch, subscription_id: subscription,
      session_seq: 1, payload: { text: subscription },
    } });
    push("ep-cfo", "sub-chief");
    expect(events.map(event => event.type)).toEqual(["session.replay_gap"]);
    const before = sent().at(-1);
    expect(before).toMatchObject({ method: "session.resume", params: { profile: "chief", omit_messages: true } });
    const fence = { session_id: "same", replay_epoch: "ep-chief", subscription_id: "sub-chief", last_sequence: 0 };
    deliver({ id: before.id, result: fence });
    await vi.waitFor(() => expect(sent().at(-1).method).toBe("session.transcript"));
    deliver({ id: sent().at(-1).id, result: { session_id: "same", rows: [] } });
    await vi.waitFor(() => expect(sent().at(-1).method).toBe("session.resume"));
    deliver({ id: sent().at(-1).id, result: fence });
    await vi.waitFor(() => expect(events.map(event => event.type)).toEqual(["session.replay_gap", "gateway.restored"]));
    events.length = 0;
    push("ep-cfo", "sub-cfo");
    expect(events).toHaveLength(0);
    expect(client.resolveEventProfile("same", "ep-cfo", "sub-chief")).toBeUndefined();
    await resume("cfo");
    expect(events.map((event) => event.payload.text)).toEqual(["sub-cfo"]);
    expect(client.resolveEventProfile("same", "ep-cfo")).toBe("cfo");
    expect(client.resolveEventProfile("same", "ep-chief")).toBe("chief");
    client.close();
  });

  it("resume 返回前已到达的同代新事件覆盖旧快照，不复活已结算卡片", async () => {
    const { client, deliver, sent } = await connected();
    const resumed = client.request<Record<string, unknown>>("session.resume", { session_id: "s1" });
    await Promise.resolve();
    const a = { kind: "approval", prompt_id: "a", execution_generation: 7, choices: ["once", "deny"] };
    const c = { kind: "clarify", prompt_id: "c", execution_generation: 7, question: "Q?", choices: [] };
    const push = (seq: number, type: string, payload: unknown, replay_epoch = "ep") =>
      deliver({ method: "event", params: { type, session_id: "s1", seq, session_seq: seq, replay_epoch, payload } });
    push(10, "approval.request", { ...a, prompt_id: "old-epoch" }, "other");
    push(2, "approval.request", { ...a, prompt_id: "old" });
    push(4, "approval.settled", { prompt_id: "a", execution_generation: 7 });
    push(5, "clarify.request", c);
    deliver({ id: sent().at(-1).id, result: {
      session_id: "s1", prompts: [a], execution_generation: 7, info: { desktop_protocol: "hermes-gateway-v1" },
      replay_epoch: "ep", last_sequence: 3,
    } });
    expect((await resumed).pending_prompts).toEqual([{ ...c, request_id: "c" }]);
    client.close();
  });

  it("registers first-resume questions when a non-native server identifies as canonical", async () => {
    const { client, sent, deliver, events } = await connected();
    expect(client.isCanonicalGateway).toBe(false);
    const request = { id: "srq-first", method: "sudo", params: { session_id: "s", command: "whoami" } };
    const resumed = client.request("session.resume", { session_id: "s", profile: "work" });
    await Promise.resolve();
    deliver({ id: sent().at(-1).id, result: {
      session_id: "s", replay_epoch: "e", subscription_id: "sub", execution_generation: 1, last_sequence: 2,
      info: { desktop_protocol: "hermes-gateway-v1" }, open_requests: [request],
    } });
    await resumed;
    expect(client.isCanonicalGateway).toBe(true);
    await vi.waitFor(() => expect(events.filter(e => e.type === "sudo.request")).toHaveLength(1));
    await expect(client.request("sudo.respond", { session_id: "s", profile: "other", request_id: request.id, password: "" }))
      .rejects.toThrow();
    await expect(client.request("sudo.respond", { session_id: "s", profile: "work", request_id: request.id, password: "" }))
      .resolves.toMatchObject({ status: "ok" });
    expect(sent().filter(f => f.id === request.id)).toHaveLength(1);
    client.close();
  });

  it("session.resume 的 open_requests 重新交给界面，并补上 pending_clarify", async () => {
    vi.useFakeTimers();
    const { client, deliver, sent, events } = await connected();
    const resumed = client.request<Record<string, unknown>>("session.resume", { session_id: "p1" });
    await vi.advanceTimersByTimeAsync(0);
    deliver({
      jsonrpc: "2.0", id: sent().at(-1).id,
      result: {
        session_id: "s2",
        open_requests: [
          { id: "srq-0000000000d1", method: "clarify", params: { session_id: "s2", questions: [{ qid: "q1", question: "a?" }, { qid: "q2", question: "b?" }], answers: { q1: "x" } } },
          { id: "srq-0000000000d2", method: "sudo", params: { session_id: "s2", command: "" } },
        ],
      },
    });
    const result = await resumed;
    expect(result.pending_clarify).toEqual({
      request_id: "srq-0000000000d1",
      questions: [{ qid: "q1", question: "a?" }, { qid: "q2", question: "b?" }],
      answers: { q1: "x" },
    });
    expect(events.filter((event) => event.type !== "gateway.disconnected")).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(events.map((event) => event.type)).toEqual(["clarify.request", "sudo.request"]);
    // 回放的请求能直接作答。
    await expect(client.request("sudo.respond", { request_id: "srq-0000000000d2", password: "pw" })).resolves.toEqual({ status: "ok" });
    client.close();
  });

  it("没连上时作答报错，卡片可重试", async () => {
    const { client, ws } = await connected();
    ws.readyState = MockWebSocket.CLOSED;
    vi.spyOn(client, "connect").mockResolvedValue(undefined);
    await expect(client.request("sudo.respond", { request_id: "srq-0000000000e1", password: "pw" })).rejects.toThrow("not connected");
    client.close();
  });
});

describe("GatewayClient ws_disconnect stability telemetry attribution (H361 Fix 3)", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
    vi.stubGlobal("window", {
      location: {
        href: "http://localhost:9545/tasks/s1",
        protocol: "http:",
      },
      __HERMES_SESSION_TOKEN__: "token",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("emits ws_dial_failed (not ws_connection_lost) when socket closes before gateway.ready", async () => {
    const spy = vi.spyOn(telemetryStability, "recordStabilityError").mockImplementation(() => {});
    const client = new GatewayClient();

    // Case 1: close before ws.onopen
    const dial1 = client.connect();
    MockWebSocket.instances[0]!.close(1006, "boot failed");
    await expect(dial1).rejects.toThrow("WebSocket closed");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith("ws_disconnect", "ws_dial_failed");

    // Case 2: ws.onopen fired, but socket closes before gateway.ready arrives
    const dial2 = client.connect();
    const ws2 = MockWebSocket.instances[1]!;
    ws2.readyState = MockWebSocket.OPEN;
    ws2.onopen?.();
    ws2.close(1006, "closed before ready");
    await expect(dial2).rejects.toThrow("WebSocket closed");
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenLastCalledWith("ws_disconnect", "ws_dial_failed");

    client.close();
  });

  it("emits ws_dial_failed once without double-counting when onerror fails before gateway.ready", async () => {
    const spy = vi.spyOn(telemetryStability, "recordStabilityError").mockImplementation(() => {});
    const client = new GatewayClient();

    // Subcase A: onerror fires while CONNECTING, then gateway-client calls ws.close() -> triggers onclose synchronously.
    const dial1 = client.connect();
    MockWebSocket.instances[0]!.fail();
    await expect(dial1).rejects.toThrow("WebSocket connection failed");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith("ws_disconnect", "ws_dial_failed");

    // Subcase B: browser sets readyState=CLOSED then dispatches onerror followed by onclose.
    const dial2 = client.connect();
    const ws2 = MockWebSocket.instances[1]!;
    ws2.readyState = MockWebSocket.CLOSED;
    ws2.onerror?.();
    ws2.close(1006, "terminal error");
    await expect(dial2).rejects.toThrow("WebSocket closed");
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenLastCalledWith("ws_disconnect", "ws_dial_failed");

    client.close();
  });

  it("emits ws_connection_lost when an established connection drops via onclose or onerror", async () => {
    const spy = vi.spyOn(telemetryStability, "recordStabilityError").mockImplementation(() => {});
    const client = new GatewayClient();

    // Drop after ready via onclose
    const conn1 = client.connect();
    MockWebSocket.instances[0]!.open();
    await conn1;
    MockWebSocket.instances[0]!.close(1006, "dropped");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith("ws_disconnect", "ws_connection_lost");

    // Drop after ready via onerror (must not double-count on synchronous ws.close())
    const conn2 = client.connect();
    MockWebSocket.instances[1]!.open();
    await conn2;
    MockWebSocket.instances[1]!.fail();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenLastCalledWith("ws_disconnect", "ws_connection_lost");

    client.close();
  });

  it("preserves ws_auth_failed on 4401 and 4403 closes both before and after gateway.ready", async () => {
    const spy = vi.spyOn(telemetryStability, "recordStabilityError").mockImplementation(() => {});
    const client = new GatewayClient();

    // 4401 during handshake (before ready)
    const dial = client.connect();
    MockWebSocket.instances[0]!.close(4401, "unauthenticated");
    await expect(dial).rejects.toThrow("WebSocket closed");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith("ws_disconnect", "ws_auth_failed");

    // 4403 after ready
    const conn = client.connect();
    MockWebSocket.instances[1]!.open();
    await conn;
    MockWebSocket.instances[1]!.close(4403, "origin_mismatch");
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenLastCalledWith("ws_disconnect", "ws_auth_failed");

    client.close();
  });
});
