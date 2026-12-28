import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayClient } from "./gateway-client";
import { GatewayRelaySocket } from "./gateway-relay-socket";

type Handler = (event: { payload: Record<string, unknown> }) => void;
const ipc = vi.hoisted(() => ({
  invoke: vi.fn(),
  handlers: new Map<string, Handler>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: Handler) => {
    ipc.handlers.set(name, handler);
    return () => ipc.handlers.delete(name);
  },
}));

const url = "ws://localhost/api/ws";
const sent = () => ipc.invoke.mock.calls
  .filter(([name]) => name === "gateway_ws_send")
  .map(([, args]) => args.input.data);

function emit(name: string, fields: Record<string, unknown>) {
  const connectionId = ipc.invoke.mock.calls.find(([command]) => command === "gateway_ws_open")![1].input.connectionId;
  ipc.handlers.get(name)!({ payload: { connectionId, ...fields } });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { resolve, promise };
}

beforeEach(() => {
  ipc.invoke.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("WebSocket", GatewayRelaySocket);
  vi.stubGlobal("window", { location: { href: "http://localhost/", protocol: "http:" } });
});

afterEach(() => {
  ipc.handlers.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("GatewayRelaySocket", () => {
  it("flushes both directions in order, including an onopen send and early batches", async () => {
    const handshake = deferred();
    const write = deferred();
    ipc.invoke.mockReturnValueOnce(handshake.promise).mockReturnValueOnce(write.promise);
    const socket = new GatewayRelaySocket(url);
    const events: string[] = [];
    socket.send("a");
    socket.send("b");
    socket.onopen = () => { events.push("open"); socket.send("c"); };
    socket.onmessage = ({ data }) => events.push(data);
    await vi.waitFor(() => expect(ipc.invoke).toHaveBeenCalledOnce());
    emit("gateway-ws-message", { connectionId: "old", data: "stale" });
    emit("gateway-ws-message", { data: "ready" });
    emit("gateway-ws-batch", { frames: ["1", "2"] });
    expect(events).toEqual([]);
    handshake.resolve();
    await vi.waitFor(() => expect(events).toEqual(["open", "ready", "1", "2"]));
    expect(sent()).toEqual(["a"]);
    write.resolve();
    await vi.waitFor(() => expect(sent()).toEqual(["a", "b", "c"]));
    socket.close();
    expect(ipc.handlers.size).toBe(0);
  });

  it.each(["local", "peer"])("does not resurrect a socket closed by %s during open", async (source) => {
    const handshake = deferred();
    ipc.invoke.mockReturnValueOnce(handshake.promise);
    const socket = new GatewayRelaySocket(url);
    socket.onopen = vi.fn();
    socket.onmessage = vi.fn();
    socket.onclose = vi.fn();
    socket.send("discard");
    await vi.waitFor(() => expect(ipc.invoke).toHaveBeenCalledOnce());
    emit("gateway-ws-message", { data: "discard" });
    if (source === "peer") {
      emit("gateway-ws-closed", { code: 4403, message: "origin denied" });
      expect(socket.onclose).toHaveBeenCalledWith({ code: 4403, reason: "origin denied" });
    } else socket.close();
    handshake.resolve();
    await handshake.promise;
    expect(socket.readyState).toBe(GatewayRelaySocket.CLOSED);
    expect(socket.onclose).toHaveBeenCalledOnce();
    expect(socket.onopen).not.toHaveBeenCalled();
    expect(socket.onmessage).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
    expect(ipc.handlers.size).toBe(0);
    expect(() => socket.send("late")).toThrow();
  });

  it.each([
    [{ code: "auth_session_expired", kind: "auth", message: "登录已失效" }, 4401, "登录已失效"],
    ["AUTH_SESSION_EXPIRED: expired", 4401, "AUTH_SESSION_EXPIRED: expired"],
    [{ code: 4403, reason: "denied" }, 4403, "denied"],
    [{ code: "4401", message: "invalid ticket" }, 4401, "invalid ticket"],
  ] as const)("delivers IPC rejection %j through GatewayClient without a generic error short circuit", async (error, code, reason) => {
    vi.useFakeTimers();
    const resume = vi.fn();
    Object.assign(window, { hermesDesktop: { onSystemResume: resume } });
    ipc.invoke.mockRejectedValueOnce(error);
    const client = new GatewayClient();
    client.enableAutoReconnect();
    const auth = vi.fn();
    const disconnected = vi.fn();
    client.on("gateway.auth_required", auth);
    client.on("gateway.disconnected", disconnected);
    await expect(client.connect()).rejects.toThrow("WebSocket closed");
    expect(auth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payload: { code, reason } }));
    expect(disconnected).toHaveBeenCalledOnce();
    resume.mock.calls[0]![0]();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ipc.invoke.mock.calls.filter(([cmd]) => cmd === "gateway_ws_open")).toHaveLength(1);
    expect(ipc.handlers.size).toBe(0);
    client.close();
  });

  it("delivers a structured auth error on send as a single 4401 close without onerror", async () => {
    ipc.invoke.mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({ code: "auth_session_expired", message: "expired" });
    const socket = new GatewayRelaySocket(url);
    socket.onerror = vi.fn();
    socket.onclose = vi.fn();
    socket.onopen = () => socket.send("one");
    await vi.waitFor(() => expect(socket.onclose).toHaveBeenCalledOnce());
    expect(socket.onerror).not.toHaveBeenCalled();
    expect(socket.onclose).toHaveBeenCalledWith({ code: 4401, reason: "expired" });
    expect(ipc.invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
      "gateway_ws_open", "gateway_ws_send", "gateway_ws_close",
    ]);
  });

  it("closes once after a failed send even if onerror calls close, clearing remaining frames", async () => {
    ipc.invoke.mockResolvedValueOnce(undefined).mockRejectedValueOnce({ code: 1011, reason: "broken" });
    const socket = new GatewayRelaySocket(url);
    socket.onerror = vi.fn(() => socket.close());
    socket.onclose = vi.fn();
    socket.send("one");
    socket.send("two");
    await vi.waitFor(() => expect(socket.onclose).toHaveBeenCalledOnce());
    expect(socket.onerror).toHaveBeenCalledOnce();
    expect(socket.onclose).toHaveBeenCalledWith({ code: 1011, reason: "broken" });
    expect(sent()).toEqual(["one"]);
    expect(ipc.handlers.size).toBe(0);
  });
});
