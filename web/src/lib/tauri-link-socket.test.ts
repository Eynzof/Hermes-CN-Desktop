import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayClient } from "./gateway-client";
import { openGatewaySocket } from "./gateway-transport";
import { deferBackendVersionCheckForOfflineRuntime, resetVersionCheck } from "./version-check";
import { TauriLinkSocket } from "./tauri-link-socket";

type Handler = (event: { payload: Record<string, unknown> }) => void;
const ipc = vi.hoisted(() => ({
  invoke: vi.fn(), handlers: new Set<Handler>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: Handler) => {
    expect(name).toBe("gateway-link-wake");
    ipc.handlers.add(handler);
    return () => ipc.handlers.delete(handler);
  },
}));

const url = "ws://localhost/api/ws";
const status = (linkId = 1) => ({ linkId, oldestIdx: 1, latestIdx: 0, overflowed: false, closed: null });
const page = (ack: number, data: string[], linkId = 1) => ({
  ...status(linkId), oldestIdx: ack + 1, latestIdx: ack + data.length,
  frames: data.map((data, index) => ({ data, idx: ack + index + 1 })),
});
const calls = (command: string) => ipc.invoke.mock.calls.filter(([cmd]) => cmd === command).map(([, args]) => args);
const wake = (latestIdx: number, linkId = 1, closed = false) => {
  for (const handler of ipc.handlers) handler({ payload: { linkId, latestIdx, closed, overflowed: false } });
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { resolve, promise };
}

beforeEach(() => {
  ipc.invoke.mockReset();
  vi.stubGlobal("window", {
    location: { href: "http://localhost/", protocol: "http:" },
    __HERMES_RUNTIME__: { platform: "tauri", gatewayUrl: url },
  });
  // Provide the browser constants only. A fallback to new WebSocket must fail.
  vi.stubGlobal("WebSocket", { CONNECTING: 0, OPEN: 1, CLOSED: 3 });
  deferBackendVersionCheckForOfflineRuntime();
});
afterEach(() => {
  resetVersionCheck();
  ipc.handlers.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("TauriLinkSocket", () => {
  it("pulls an early ready, serializes wakes and ACKs only reduced frames, including a closed tail", async () => {
    const handshake = deferred<ReturnType<typeof status>>();
    const first = deferred<ReturnType<typeof page>>();
    const received: string[] = [];
    ipc.invoke.mockImplementation((command, args) => {
      if (command === "gateway_link_open") return handshake.promise;
      if (command !== "gateway_link_poll") return;
      if (args.ackIdx === 0) return first.promise;
      expect(received).toEqual(["open", "gateway.ready", "1"]);
      return { ...page(2, ["2"]), closed: { linkId: 1, code: 1011, reason: "peer", origin: "peer", retryable: true, terminalAuth: false } };
    });
    const socket = new TauriLinkSocket(url);
    socket.onopen = () => received.push("open");
    socket.onmessage = ({ data }) => received.push(data);
    socket.onclose = vi.fn();
    await vi.waitFor(() => expect(calls("gateway_link_open")).toHaveLength(1));
    wake(1);
    expect(received).toEqual([]);
    handshake.resolve(status());
    await vi.waitFor(() => expect(calls("gateway_link_poll")).toHaveLength(1));
    wake(2, 7);
    wake(3);
    wake(3, 1, true);
    expect(calls("gateway_link_poll")).toHaveLength(1);
    first.resolve(page(0, ["gateway.ready", "1"]));
    await vi.waitFor(() => expect(socket.onclose).toHaveBeenCalledOnce());
    expect(received).toEqual(["open", "gateway.ready", "1", "2"]);
    expect(calls("gateway_link_poll").map((a) => a.ackIdx)).toEqual([0, 2]);
    expect(socket.onclose).toHaveBeenCalledWith(expect.objectContaining({ code: 1011, reason: "peer" }));
    expect(ipc.handlers.size).toBe(0);
  });

  it("repairs a lost wake by polling while idle, commits the last ACK and ignores stale hints", async () => {
    vi.useFakeTimers();
    let available = false;
    ipc.invoke.mockImplementation((command, args) => {
      if (command === "gateway_link_open") return status();
      if (command === "gateway_link_poll") return page(args.ackIdx, available && !args.ackIdx ? ["ready"] : []);
    });
    const socket = new TauriLinkSocket(url);
    socket.onmessage = vi.fn();
    await vi.waitFor(() => expect(calls("gateway_link_poll")).toHaveLength(1));
    available = true;
    wake(1, 42);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.onmessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(socket.onmessage).toHaveBeenCalledExactlyOnceWith({ data: "ready" });
    expect(calls("gateway_link_poll").map((a) => a.ackIdx)).toEqual([0, 0, 1]);
    socket.close();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls("gateway_link_poll")).toHaveLength(3);
  });

  it("recovers a lost poll reply with the same ACK and ignores the late reply", async () => {
    vi.useFakeTimers();
    const lost = deferred<ReturnType<typeof page>>();
    let pulls = 0;
    ipc.invoke.mockImplementation((command, args) => {
      if (command === "gateway_link_open") return status();
      if (command === "gateway_link_status") return { ...status(), latestIdx: 1 };
      if (command === "gateway_link_poll") {
        if (++pulls === 1) return lost.promise;
        return page(args.ackIdx, args.ackIdx === 0 ? ["only"] : []);
      }
    });
    const socket = new TauriLinkSocket(url);
    socket.onmessage = vi.fn();
    await vi.waitFor(() => expect(pulls).toBe(1));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls("gateway_link_status")).toEqual([{ linkId: 1 }]);
    expect(calls("gateway_link_poll").map((a) => a.ackIdx)).toEqual([0, 0, 1]);
    lost.resolve(page(0, ["late"]));
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.onmessage).toHaveBeenCalledExactlyOnceWith({ data: "only" });
    socket.close();
  });

  it("never replays a send when the acknowledgment is lost", async () => {
    vi.useFakeTimers();
    ipc.invoke.mockImplementation((command) => {
      if (command === "gateway_link_open") return status();
      if (command === "gateway_link_poll") return page(0, []);
      if (command === "gateway_link_send") return new Promise(() => {});
    });
    const socket = new TauriLinkSocket(url);
    socket.onclose = vi.fn();
    socket.send("one");
    socket.send("two");
    await vi.waitFor(() => expect(calls("gateway_link_send")).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls("gateway_link_send")).toEqual([{ linkId: 1, data: "one" }]);
    expect(socket.onclose).toHaveBeenCalledWith(expect.objectContaining({ origin: "ipc_timeout" }));
  });

  it("selects TauriLinkSocket and closes without ACK when GatewayClient rejects malformed JSON", async () => {
    ipc.invoke.mockImplementation((command, args) => {
      if (command === "gateway_link_open") return status();
      if (command === "gateway_link_poll") return page(args.ackIdx, args.ackIdx ? [] : ["{"]);
    });
    const factory = vi.fn(openGatewaySocket);
    const client = new GatewayClient(factory);
    const protocolError = vi.fn();
    client.on("gateway.protocol_error", protocolError);
    await expect(client.connect()).rejects.toThrow("WebSocket closed");
    expect(factory.mock.results[0]?.value).toBeInstanceOf(TauriLinkSocket);
    await vi.waitFor(() => expect(client.state).toBe("closed"));
    expect(protocolError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      payload: { message: "Malformed gateway frame" },
    }));
    expect(calls("gateway_link_poll").map((a) => a.ackIdx)).toEqual([0]);
    expect(calls("gateway_link_close")).toEqual([{ linkId: 1 }]);
    client.close();
  });

  it("does not ACK a failed reduction", async () => {
    ipc.invoke.mockResolvedValueOnce(status()).mockResolvedValueOnce(page(0, ["first", "bad", "last"]));
    const socket = new TauriLinkSocket(url);
    socket.onmessage = vi.fn(({ data }) => { if (data === "bad") throw new Error("reducer failed"); });
    socket.onclose = vi.fn();
    await vi.waitFor(() => expect(socket.onclose).toHaveBeenCalledOnce());
    expect(socket.onmessage).toHaveBeenCalledTimes(2);
    expect(calls("gateway_link_poll").map((a) => a.ackIdx)).toEqual([0]);
  });

  it("closes a late open by its own id and drops all queued frames", async () => {
    const opening = deferred<ReturnType<typeof status>>();
    ipc.invoke.mockReturnValueOnce(opening.promise);
    const socket = new TauriLinkSocket(url);
    socket.onopen = vi.fn();
    socket.onclose = vi.fn();
    socket.send("discard");
    await vi.waitFor(() => expect(calls("gateway_link_open")).toHaveLength(1));
    socket.close();
    opening.resolve(status(41));
    await vi.waitFor(() => expect(calls("gateway_link_close")).toEqual([{ linkId: 41 }]));
    expect(socket.onopen).not.toHaveBeenCalled();
    expect(socket.onclose).toHaveBeenCalledOnce();
    expect(calls("gateway_link_send")).toEqual([]);
    expect(ipc.handlers.size).toBe(0);
    expect(() => socket.send("late")).toThrow();
  });

  it("serializes sends and stops the queue on asynchronous IPC rejection", async () => {
    const write = deferred<null>();
    ipc.invoke.mockImplementation((command, args) => {
      if (command === "gateway_link_open") return status();
      if (command === "gateway_link_poll") return page(0, []);
      if (command === "gateway_link_send") {
        if (args.data === "one") return write.promise;
        throw { code: "auth_session_expired", message: "login" };
      }
    });
    const socket = new TauriLinkSocket(url);
    socket.onclose = vi.fn();
    socket.onerror = vi.fn();
    socket.send("one");
    socket.send("two");
    socket.onopen = () => socket.send("three");
    await vi.waitFor(() => expect(calls("gateway_link_send")).toEqual([{ linkId: 1, data: "one" }]));
    write.resolve(null);
    await vi.waitFor(() => expect(socket.onclose).toHaveBeenCalledOnce());
    expect(calls("gateway_link_send").map((a) => a.data)).toEqual(["one", "two"]);
    expect(socket.onerror).not.toHaveBeenCalled();
    expect(socket.onclose).toHaveBeenCalledWith(expect.objectContaining({ code: 4401, terminalAuth: true }));
  });

  it.each([4401, 4403])("suspends GatewayClient on terminal peer close %i, even across wake", async (code) => {
    vi.useFakeTimers();
    const peer = { linkId: 1, code, reason: "denied", origin: "peer", terminalAuth: true, retryable: false };
    ipc.invoke.mockImplementation((command) => {
      if (command === "gateway_link_open") return status();
      if (command === "gateway_link_poll") return { ...page(0, []), closed: peer };
    });
    const resume = vi.fn();
    Object.assign(window, { hermesDesktop: { onSystemResume: resume } });
    const client = new GatewayClient();
    const auth = vi.fn();
    client.on("gateway.auth_required", auth);
    client.enableAutoReconnect();
    await expect(client.connect()).rejects.toThrow("WebSocket closed");
    await vi.waitFor(() => expect(client.isAuthSuspended).toBe(true));
    resume.mock.calls[0]![0]();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls("gateway_link_open")).toHaveLength(1);
    expect(auth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payload: { code, reason: "denied" } }));
    client.close();
  });

  it.each([
    [{ code: "auth_session_expired", message: "expired" }, 4401],
    ["AUTH_SESSION_EXPIRED: expired", 4401],
    [{ code: 4403, reason: "denied" }, 4403],
    [{ code: "4401", message: "expired" }, 4401],
  ] as const)("preserves structured or legacy IPC auth rejection %j", async (error, code) => {
    ipc.invoke.mockRejectedValueOnce(error);
    const client = new GatewayClient();
    const auth = vi.fn();
    client.on("gateway.auth_required", auth);
    await expect(client.connect()).rejects.toThrow("WebSocket closed");
    expect(auth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payload: expect.objectContaining({ code }) }));
    expect(client.isAuthSuspended).toBe(true);
    client.close();
  });

  it.each(["closed", "overflowed"])("short-circuits the wake probe when the link status is %s", async condition => {
    let id = 0;
    ipc.invoke.mockImplementation((command, args) => {
      if (command === "gateway_link_open") return status(++id);
      if (command === "gateway_link_poll") return page(args.ackIdx, args.ackIdx ? [] :
        [JSON.stringify({ method: "event", params: { type: "gateway.ready" } })], id);
      if (command === "gateway_link_status") return {
        ...status(id), latestIdx: 1, overflowed: condition === "overflowed",
        closed: condition === "closed" ? { linkId: id, code: 1006, origin: "peer", retryable: true } : null,
      };
    });
    const resume = vi.fn();
    Object.assign(window, { hermesDesktop: { onSystemResume: resume } });
    const client = new GatewayClient();
    client.enableAutoReconnect();
    try {
      await client.connect();
      resume.mock.calls[0]![0]();
      await vi.waitFor(() => expect(id).toBe(2));
      expect(calls("gateway_link_status")).toHaveLength(1);
      expect(calls("gateway_link_send").some(args => JSON.parse(args.data).method === "gateway.ping")).toBe(false);
    } finally {
      client.close();
    }
  });

  it("rejects all uncertain RPCs on overflow and redials with a fresh link and cursor", async () => {
    vi.useFakeTimers();
    let id = 0, overflow = false;
    ipc.invoke.mockImplementation((command, args) => {
      if (command === "gateway_link_open") return status(++id);
      if (command === "gateway_link_poll") {
        if (!args.ackIdx) return page(0, [JSON.stringify({ method: "event", params: { type: "gateway.ready" } })], id);
        const result = page(args.ackIdx, [], id);
        if (overflow && id === 1) return { ...result, overflowed: true,
          closed: { linkId: id, code: 1009, origin: "spool_overflow", reason: "unknown_delivery", terminalAuth: false, retryable: true } };
        return result;
      }
    });
    const client = new GatewayClient();
    client.enableAutoReconnect();
    await client.connect();
    const pending = Promise.allSettled([client.request("session.list", {}), client.request("session.list", {})]);
    await vi.waitFor(() =>
      expect(calls("gateway_link_send").filter(args => JSON.parse(args.data).method === "session.list")).toHaveLength(2),
    );
    overflow = true;
    wake(2, 1, true);
    const results = await pending;
    for (const result of results) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") expect(result.reason.message).toBe("unknown_delivery");
    }
    await vi.advanceTimersByTimeAsync(1_300);
    expect(id).toBe(2);
    expect(client.socketOpen).toBe(true);
    expect(calls("gateway_link_poll").at(-1)).toMatchObject({ linkId: 2, ackIdx: 1 });
    client.close();
  });
});
