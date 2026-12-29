import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayClient } from "./gateway-client";
import { BrowserWsTransport } from "./browser-ws-transport";
import { TauriLinkSocket } from "./tauri-link-socket";
import { deferBackendVersionCheckForOfflineRuntime, resetVersionCheck } from "./version-check";
import { __resetSessionProfilesForTests } from "./session-profile";

const ipc = vi.hoisted(() => ({ invoke: vi.fn(), wake: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, handler: typeof ipc.wake) => { ipc.wake = handler; return () => {}; },
}));

type Packet = { id: string; method: string; params: Record<string, unknown> };
const url = "ws://localhost/api/ws";

afterEach(() => {
  __resetSessionProfilesForTests();
  resetVersionCheck();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(["browser", "tauri"])("%s session protocol", platform => {
  it.each([true, false])("replays, subscribes and rebinds once on a new link, folded=%s", async folded => {
    const calls: Packet[][] = [];
    const ready = JSON.stringify({ method: "event", params: { type: "gateway.ready", payload: { resumed_handshake: folded } } });
    const inbox = new Map<number, string[]>();
    const open = () => {
      const id = calls.push([]);
      inbox.set(id, [ready]);
      return id;
    };
    const reply = (data: string, id: number) => {
      const frame = JSON.parse(data) as Packet;
      calls[id - 1].push(frame);
      const cursor = { session_id: "chat", replay_epoch: "ep", last_sequence: 0, events: [] };
      const result = frame.method === "client.hello" ? { per_session_replay: id === 1 ? [] : [cursor] }
        : frame.method === "runtime.describe" ? { instance_id: "core", authority_epoch: 1, capabilities: [] }
        : frame.method === "session.events.since" ? cursor
        : frame.method === "session.resume" ? { ...cursor, subscription_id: "sub" + id, execution_generation: 0 }
        : { ok: true };
      return JSON.stringify({ id: frame.id, result });
    };
    const status = (id: number) => ({ linkId: id, closed: null, overflowed: false, oldestIdx: 1, latestIdx: inbox.get(id)!.length });
    ipc.invoke.mockImplementation(async (cmd: string, args: { linkId: number; ackIdx: number; data: string }) => {
      if (cmd === "gateway_link_open") return status(open());
      if (cmd === "desktop_outbox") return [];
      const { linkId, ackIdx } = args;
      const spool = inbox.get(linkId)!;
      if (cmd === "gateway_link_poll") {
        return { ...status(linkId), oldestIdx: ackIdx + 1,
          frames: spool.slice(ackIdx).map((data, i) => ({ data, idx: ackIdx + 1 + i })) };
      }
      if (cmd === "gateway_link_send") {
        spool.push(reply(args.data, linkId));
        ipc.wake({ payload: status(linkId) });
        return null;
      }
    });
    class Socket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 0;
      id = open();
      onopen?: () => void;
      onmessage?: (e: { data: string }) => void;
      constructor() {
        queueMicrotask(() => {
          this.readyState = 1;
          this.onopen?.();
          this.onmessage?.({ data: ready });
        });
      }
      send(text: string) {
        const data = reply(text, this.id);
        queueMicrotask(() => this.onmessage?.({ data }));
      }
      close() { this.readyState = 3; }
    }
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("WebSocket", Socket);
    vi.stubGlobal("window", {
      location: { href: "http://localhost/", protocol: "http:" },
      __HERMES_RUNTIME__: { platform: platform === "tauri" ? "tauri" : "web", gatewayUrl: url, nativeGateway: true },
    });
    deferBackendVersionCheckForOfflineRuntime();
    const client = new GatewayClient(() => platform === "tauri" ? new TauriLinkSocket(url) : BrowserWsTransport.connect(url));
    const restored = vi.fn();
    client.on("gateway.restored", restored);
    try {
      await client.connect();
      await client.request("session.resume", { session_id: "chat", profile: "work" });
      expect(client.resolveEventProfile("chat", "ep", "sub1")).toBe("work");
      client.forceReconnect();
      await vi.waitFor(() => expect(restored).toHaveBeenCalledOnce());
      const second = calls[1];
      expect(second[0].method).toBe(folded ? "client.hello" : "client.capabilities");
      if (folded) {
        expect(second[0].params).toMatchObject({ session_profiles: { chat: "work" }, watermarks: { chat: 0 }, session_epochs: { chat: "ep" } });
      }
      expect(second.filter(frame => frame.method.startsWith("session.")).map(frame => frame.method))
        .toEqual(folded ? ["session.resume"] : ["session.events.since", "session.resume"]);
      expect(second.find(frame => frame.method === "session.resume")?.params)
        .toEqual({ session_id: "chat", profile: "work", omit_messages: true });
      expect(client.resolveEventProfile("chat", "ep", "sub1")).toBeUndefined();
      expect(client.resolveEventProfile("chat", "ep", "sub2")).toBe("work");
    } finally {
      client.close();
    }
  });
});
