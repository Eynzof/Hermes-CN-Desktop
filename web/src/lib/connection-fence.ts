import { currentConnectionScope } from "@/lib/session-key";
import { attachmentGeneration } from "@/lib/session-map";
import { runtime } from "@/lib/runtime";
import { uiStoreGeneration } from "@/lib/ui-store";

export interface BackendConnectionFence {
  connectionScope: string;
  mode: string;
  fingerprint: string;
  switchEpoch: number;
  uiStoreGen: number;
  attachmentGen: number;
}

export interface ConnectionFenceCheckOptions {
  /** Also require the gateway WS attachment generation to remain unchanged. */
  checkAttachmentGen?: boolean;
  /** Also require the UI store generation (profile/backend store load) to remain unchanged. */
  checkUiStoreGen?: boolean;
}

export class ConnectionSwitchedError extends Error {
  constructor(message = "connection_switched") {
    super(message);
    this.name = "ConnectionSwitchedError";
  }
}

let backendSwitchEpoch = 0;

function safeConnectionMode(): string {
  return typeof window === "undefined" ? "managed" : runtime.getConnectionMode();
}

function currentBackendFingerprint(): string {
  const cfg = typeof window === "undefined" ? undefined : window.__HERMES_RUNTIME__;
  return JSON.stringify([
    currentConnectionScope(),
    safeConnectionMode(),
    cfg?.apiBaseUrl ?? "",
    cfg?.dashboardApiBaseUrl ?? "",
    cfg?.gatewayUrl ?? "",
    cfg?.principal ?? "",
  ]);
}

/**
 * Advance the frontend backend-switch fence immediately before initiating a
 * connection change (e.g. `applyConnectionConfig`), closing the pre-reload
 * window so in-flight batch queues and delayed mutations abort before crossing
 * into the newly selected backend.
 */
export function bumpBackendConnectionEpoch(): number {
  backendSwitchEpoch += 1;
  return backendSwitchEpoch;
}

export function captureConnectionFence(): BackendConnectionFence {
  return {
    connectionScope: currentConnectionScope(),
    mode: safeConnectionMode(),
    fingerprint: currentBackendFingerprint(),
    switchEpoch: backendSwitchEpoch,
    uiStoreGen: uiStoreGeneration(),
    attachmentGen: attachmentGeneration(),
  };
}

export function isConnectionFenceValid(
  fence: BackendConnectionFence | null | undefined,
  options: ConnectionFenceCheckOptions = {},
): boolean {
  if (!fence) return true;
  if (backendSwitchEpoch !== fence.switchEpoch) return false;
  if (currentBackendFingerprint() !== fence.fingerprint) return false;
  if (options.checkAttachmentGen && attachmentGeneration() !== fence.attachmentGen) return false;
  if (options.checkUiStoreGen && uiStoreGeneration() !== fence.uiStoreGen) return false;
  return true;
}

export function assertConnectionFence(
  fence: BackendConnectionFence | null | undefined,
  options: ConnectionFenceCheckOptions = {},
): void {
  if (!isConnectionFenceValid(fence, options)) {
    throw new ConnectionSwitchedError();
  }
}

export function isConnectionSwitchedError(error: unknown): boolean {
  if (error instanceof ConnectionSwitchedError) return true;
  return /connection_switched/.test(error instanceof Error ? error.message : String(error ?? ""));
}
