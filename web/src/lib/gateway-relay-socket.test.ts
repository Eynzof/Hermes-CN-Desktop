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

  it.each(["onopen", "onmessage"] as const)("closes Rust after %s throws on opening", async (callback) => {
    const handshake = deferred();
    ipc.invoke.mockReturnValueOnce(handshake.promise);
    const socket = new GatewayRelaySocket(url);
    socket[callback] = () => { throw new Error("callback failed"); };
    socket.onclose = vi.fn();
    await vi.waitFor(() => expect(ipc.invoke).toHaveBeenCalledOnce());
    emit("gateway-ws-message", { data: "ready" });
    handshake.resolve();
    await handshake.promise;
    expect(socket.onclose).toHaveBeenCalledOnce();
    expect(ipc.invoke).toHaveBeenCalledWith("gateway_ws_close", ipc.invoke.mock.calls[0][1]);
    expect(ipc.handlers.size).toBe(0);
  });

  it.each(["incoming", "outgoing"])("fails closed on pre-open %s overflow, even if open resolves late", async (direction) => {
    const handshake = deferred();
    ipc.invoke.mockReturnValueOnce(handshake.promise);
    const socket = new GatewayRelaySocket(url);
    socket.onopen = vi.fn();
    socket.onerror = vi.fn();
    socket.onclose = vi.fn();
    await vi.waitFor(() => expect(ipc.invoke).toHaveBeenCalledOnce());
    const frames = Array<string>(1025).fill("pending");
    if (direction === "incoming") emit("gateway-ws-batch", { frames });
    else expect(() => frames.forEach((data) => socket.send(data))).toThrow(/overflow/);
    expect(socket.readyState).toBe(GatewayRelaySocket.CLOSED);
    handshake.resolve();
    await handshake.promise;
    expect(socket.onerror).toHaveBeenCalledOnce();
    expect(socket.onclose).toHaveBeenCalledOnce();
    expect(socket.onopen).not.toHaveBeenCalled();
    expect(ipc.invoke).toHaveBeenCalledWith("gateway_ws_close", ipc.invoke.mock.calls[0][1]);
    expect(ipc.handlers.size).toBe(0);
    expect(sent()).toEqual([]);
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
    ipc.invoke.mockRejectedValueOnce(error);
    const client = new GatewayClient();
    const auth = vi.fn();
    const disconnected = vi.fn();
    client.on("gateway.auth_required", auth);
    client.on("gateway.disconnected", disconnected);
    await expect(client.connect()).rejects.toThrow("WebSocket closed");
    expect(auth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payload: { code, reason } }));
    expect(disconnected).toHaveBeenCalledOnce();
    expect(ipc.handlers.size).toBe(0);
    client.close();
  });

  it("closes once after a failed send even if onerror calls close, clearing remaining frames", async () => {
    ipc.invoke.mockResolvedValueOnce(undefined).mockRejectedValueOnce({ code: 4401, reason: "expired" });
    const socket = new GatewayRelaySocket(url);
    socket.onerror = vi.fn(() => socket.close());
    socket.onclose = vi.fn();
    socket.send("one");
    socket.send("two");
    await vi.waitFor(() => expect(socket.onclose).toHaveBeenCalledOnce());
    expect(socket.onerror).toHaveBeenCalledOnce();
    expect(socket.onclose).toHaveBeenCalledWith({ code: 4401, reason: "expired" });
    expect(sent()).toEqual(["one"]);
    expect(ipc.handlers.size).toBe(0);
  });
});
