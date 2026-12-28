import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayClient } from "./gateway-client";
import { openGatewaySocket } from "./gateway-transport";
import { BrowserWsTransport } from "./browser-ws-transport";

const calls = vi.fn();
class BrowserSocket {
  static readonly OPEN = 1;
  static current: BrowserSocket;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(url: string, protocols?: string[]) {
    BrowserSocket.current = this;
    calls(url, protocols);
    queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
  }
  send() {}
  close() { this.readyState = 3; }
}

describe("BrowserWsTransport", () => {
  beforeEach(() => {
    calls.mockClear();
    vi.stubGlobal("WebSocket", BrowserSocket);
    vi.stubGlobal("window", { location: { href: "https://lan.example/ui/webapp", protocol: "https:" } });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("uses a browser socket for dev and forwards subprotocols unchanged", () => {
    const url = "ws://localhost:9545/api/ws";
    expect(openGatewaySocket(url)).toBeInstanceOf(BrowserSocket);
    expect(calls).toHaveBeenCalledWith(url, undefined);
    const protocols = ["hermes-gateway-v1", "hermes-gateway-ticket.123"];
    BrowserWsTransport.connect(url, protocols);
    expect(calls.mock.calls.at(-1)?.[1]).toBe(protocols);
  });

  it("passes terminal browser auth closes to the reconnect policy", async () => {
    const client = new GatewayClient();
    const auth = vi.fn();
    client.on("gateway.auth_required", auth);
    await client.connect();
    BrowserSocket.current.onclose?.({ code: 4401 });
    expect(client.isAuthSuspended).toBe(true);
    expect(auth).toHaveBeenCalledOnce();
    client.close();
  });

  it("mints a new LAN ticket per dial and keeps credentials out of the URL", async () => {
    Object.assign(window, { __HERMES_UI_SURFACE__: "webapp", __HERMES_AUTH_REQUIRED__: true, __HERMES_BASE_PATH__: "/ui" });
    let tickets = 0;
    const mint = vi.fn(async () => Response.json({ ticket: "token" + (++tickets), ttl_seconds: 30 }));
    vi.stubGlobal("fetch", mint);
    for (const n of [1, 2]) {
      const client = new GatewayClient();
      await client.connect();
      expect(mint).toHaveBeenLastCalledWith(expect.stringContaining("/ui/api/webapp/socket-ticket?socket=gateway"),
        expect.objectContaining({ method: "POST", credentials: "same-origin" }));
      expect(calls).toHaveBeenLastCalledWith("wss://lan.example/ui/api/ws",
        ["hermes-gateway-v1", "hermes-gateway-ticket.token" + n]);
      client.close();
    }
    expect(mint).toHaveBeenCalledTimes(2);
  });
});
