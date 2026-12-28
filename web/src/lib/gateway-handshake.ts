import type { CanonicalSessionTracker } from "./gateway-canonical-tracker";
import { GatewayRpcError, type GatewaySocket } from "./gateway-client-types";
import { METHOD_NOT_FOUND } from "./gateway-server-requests";
import { setExplicitProfileRouting } from "./session-profile";

export interface HandshakePendingEntry {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface HandshakeHost {
  ws: GatewaySocket;
  isCurrentSocket: () => boolean;
  nextFrameId: () => string;
  timeoutMs: number;
  pending: Map<string, HandshakePendingEntry>;
  onServerRequestsSupport: (supported: boolean | null) => void;
  canonical: CanonicalSessionTracker;
}

export function sendCapabilityAdvertisement(host: HandshakeHost): void {
  host.onServerRequestsSupport(null);
  const id = host.nextFrameId();
  const timer = setTimeout(() => host.pending.delete(id), host.timeoutMs);
  host.pending.set(id, {
    resolve: () => {
      if (host.isCurrentSocket()) host.onServerRequestsSupport(true);
    },
    reject: () => {
      if (host.isCurrentSocket()) host.onServerRequestsSupport(false);
    },
    timer,
  });
  try {
    host.ws.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "client.capabilities",
        params: { server_requests: true },
      }),
    );
  } catch {
    clearTimeout(timer);
    host.pending.delete(id);
  }
}

export function sendCanonicalDescribeProbe(
  host: HandshakeHost,
  onClear: (promise: Promise<void>) => void,
): Promise<void> {
  const id = host.nextFrameId();
  let finishDescribe!: () => void;
  const promise = new Promise<void>((resolve) => {
    finishDescribe = resolve;
  });
  const clearDescribe = () => {
    onClear(promise);
    finishDescribe();
  };
  const timer = setTimeout(() => {
    host.pending.delete(id);
    if (host.isCurrentSocket()) host.canonical.noteDescribeFailed();
    clearDescribe();
  }, host.timeoutMs);
  host.pending.set(id, {
    resolve: (result) => {
      if (host.isCurrentSocket()) {
        host.canonical.noteDescribe(result);
        if (host.canonical.isCanonicalGateway) {
          setExplicitProfileRouting(true);
        }
      }
      clearDescribe();
    },
    reject: (err) => {
      if (host.isCurrentSocket()) {
        // H192 P1-1: ONLY an explicit JSON-RPC -32601 (METHOD_NOT_FOUND) confirms a legacy
        // non-canonical runtime. Any other RPC/HTTP 500 error (even with "unknown method"
        // in its message text) MUST fail closed instead of stripping expected_route.
        const isMethodNotFound = err instanceof GatewayRpcError && err.code === METHOD_NOT_FOUND;
        if (isMethodNotFound) {
          host.canonical.noteNotCanonical();
        } else {
          host.canonical.noteDescribeFailed();
        }
      }
      clearDescribe();
    },
    timer,
  });
  try {
    host.ws.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "runtime.describe",
        params: {},
      }),
    );
  } catch {
    clearTimeout(timer);
    host.pending.delete(id);
    if (host.isCurrentSocket()) host.canonical.noteDescribeFailed();
    clearDescribe();
  }
  return promise;
}
