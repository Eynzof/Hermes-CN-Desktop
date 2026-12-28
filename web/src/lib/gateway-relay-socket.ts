// WebSocket-compatible shim over the Rust /api/ws relay (src/commands/ws_proxy.rs).
//
// Packaged webviews (WKWebView / WebView2) may refuse to open ws://127.0.0.1
// from the tauri:// origin. The Rust process has no such origin restriction, so
// it opens the runtime's OFFICIAL /api/ws JSON-RPC socket and relays text
// frames to/from the webview via Tauri commands + events. This class adapts
// that relay to the subset of the WebSocket interface GatewayClient consumes
// (on* handler properties, readyState, send, close), so the protocol layer is
// byte-identical between the native and relay paths.
//
// Wire contract (must match ws_proxy.rs):
//   invoke gateway_ws_open  { connectionId }  → resolves on WS handshake success
//   event  gateway-ws-message { connectionId, data }   → one inbound text frame
//   event  gateway-ws-batch   { connectionId, frames } → micro-batched streaming burst
//   event  gateway-ws-closed  { connectionId, message } → close/error/EOF
//   invoke gateway_ws_send  { connectionId, data }
//   invoke gateway_ws_close { connectionId }
// Every event is tagged with connectionId so a stale relay from a previous
// connection can never deliver into this socket.

import { invokeCommand, safeUnlisten, type TauriIpcError } from "./tauri-bridge-parts/ipc-helpers";

const AUTH_EXPIRED_PREFIX = "AUTH_SESSION_EXPIRED";

interface RelayMessagePayload {
  connectionId: string;
  data: string;
}

interface RelayBatchPayload {
  connectionId: string;
  frames: string[];
}

interface RelayClosedPayload {
  connectionId: string;
  message?: string;
  reason?: string;
  /** WebSocket close code from the peer, when a Close frame was received.
   * 4401 = auth rejected, 4403 = host/origin rejected. */
  code?: number;
}

interface RelayClose {
  code?: number;
  reason: string;
}

// IPC rejects with AppErrorIpc { code, kind, message }, older shells with a
// string. Peer Close events already carry the numeric WebSocket code.
function relayClose(error: unknown): RelayClose {
  // invokeCommand normalizes string AppError codes but preserves numeric
  // WebSocket close codes and reason fields on the original rejection.
  const original = (error as TauriIpcError | undefined)?.raw ?? error;
  const payload = original && typeof original === "object"
    ? original as { code?: unknown; message?: unknown; reason?: unknown }
    : {};
  const reason = [payload.reason, payload.message, error].find(
    (value): value is string => typeof value === "string",
  ) ?? "Gateway relay failed";
  const raw = typeof payload.code === "string" ? payload.code.toLowerCase() : payload.code;
  const code = typeof raw === "number" ? raw
    : raw === "4401" || raw === "auth_session_expired" || reason.includes(AUTH_EXPIRED_PREFIX) ? 4401
    : raw === "4403" || raw === "origin_violation" ? 4403 : undefined;
  return { code, reason };
}

type UnlistenFn = () => void;

function nextConnectionId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {}
  return `relay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export class GatewayRelaySocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readyState: number = GatewayRelaySocket.CONNECTING;

  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;

  private readonly connectionId = nextConnectionId();
  private unlistenMessage: UnlistenFn | null = null;
  private unlistenBatch: UnlistenFn | null = null;
  private unlistenClosed: UnlistenFn | null = null;
  private readonly outgoing: string[] = [];
  private readonly incoming: string[] = [];
  private writing = false;
  private opening = false;

  // The factory signature is synchronous (`(url) => WebSocket`), so the async
  // open handshake runs detached; GatewayClient assigns its on* handlers right
  // after construction, well before the first dynamic import resolves.
  constructor(url: string) {
    // The Rust side builds the real URL from AppState (and refreshes the token
    // on auth failure); the argument is kept only for factory compatibility.
    this.url = url;
    void this.open();
  }

  private async open(): Promise<void> {
    try {
      const { listen } = await import("@tauri-apps/api/event");

      if (this.readyState !== GatewayRelaySocket.CONNECTING) return;
      this.unlistenMessage = await listen<RelayMessagePayload>("gateway-ws-message", ({ payload }) => {
        if (payload.connectionId === this.connectionId) this.receive(payload.data);
      });
      this.unlistenBatch = await listen<RelayBatchPayload>("gateway-ws-batch", ({ payload }) => {
        if (payload.connectionId !== this.connectionId) return;
        for (const frame of payload.frames) this.receive(frame);
      });
      this.unlistenClosed = await listen<RelayClosedPayload>("gateway-ws-closed", ({ payload }) => {
        if (payload.connectionId === this.connectionId) this.settleClosed(relayClose(payload));
      });
      if (this.readyState !== GatewayRelaySocket.CONNECTING) return;

      this.opening = true;
      await invokeCommand<void>("gateway_ws_open", { input: { connectionId: this.connectionId } });
      if (this.readyState !== GatewayRelaySocket.CONNECTING) {
        this.closeRelay();
        return;
      }
      this.readyState = GatewayRelaySocket.OPEN;
      void this.flush();
      this.onopen?.({});
      // Rust may emit gateway.ready while the open reply is still in transit.
      for (const data of this.incoming.splice(0)) this.receive(data);
    } catch (error) {
      this.settleClosed(relayClose(error), true);
    } finally {
      this.opening = false;
      // A close can race any one of the asynchronous listener registrations.
      if (this.readyState !== GatewayRelaySocket.OPEN) this.detachListeners();
    }
  }

  private receive(data: string) {
    if (this.readyState === GatewayRelaySocket.CONNECTING) this.incoming.push(data);
    else if (this.readyState === GatewayRelaySocket.OPEN) this.onmessage?.({ data });
  }

  send(data: string): void {
    if (this.readyState >= GatewayRelaySocket.CLOSING) throw new Error("Relay socket is not open");
    this.outgoing.push(data);
    if (this.readyState === GatewayRelaySocket.OPEN) void this.flush();
  }

  private async flush() {
    if (this.writing) return;
    this.writing = true;
    try {
      // Serialize IPC calls so a later send cannot overtake a queued frame.
      while (this.readyState === GatewayRelaySocket.OPEN && this.outgoing.length) {
        const data = this.outgoing.shift()!;
        await invokeCommand<void>("gateway_ws_send", { input: { connectionId: this.connectionId, data } });
      }
    } catch (error) {
      if (this.readyState === GatewayRelaySocket.OPEN) this.closeRelay();
      this.settleClosed(relayClose(error), true);
    } finally {
      this.writing = false;
    }
  }

  private closeRelay() {
    void invokeCommand<void>("gateway_ws_close", { input: { connectionId: this.connectionId } }).catch(() => {});
  }

  close(): void {
    if (this.readyState >= GatewayRelaySocket.CLOSING) return;
    if (this.opening || this.readyState === GatewayRelaySocket.OPEN) this.closeRelay();
    this.settleClosed({ reason: "closed" });
  }

  private settleClosed(event: RelayClose, failed = false): void {
    if (this.readyState === GatewayRelaySocket.CLOSED) return;
    this.readyState = GatewayRelaySocket.CLOSED;
    this.outgoing.length = this.incoming.length = 0;
    this.detachListeners();
    try {
      // onerror detaches the current socket. Auth failures must reach onclose
      // with their code intact to suspend automatic reconnect.
      if (failed && event.code !== 4401 && event.code !== 4403) this.onerror?.(event);
    } finally {
      this.onclose?.(event);
    }
  }

  private detachListeners(): void {
    safeUnlisten(this.unlistenMessage);
    safeUnlisten(this.unlistenBatch);
    safeUnlisten(this.unlistenClosed);
    this.unlistenMessage = null;
    this.unlistenBatch = null;
    this.unlistenClosed = null;
  }
}
