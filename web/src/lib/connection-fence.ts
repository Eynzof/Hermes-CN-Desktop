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
  /** True if captured while a connection transition or post-switch reload was already active. */
  transitioning: boolean;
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
let activeTransitionCount = 0;
let reloadPending = false;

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
 * Advance the frontend backend-switch epoch immediately. Kept as a compatibility
 * alias for callers/tests; UI switch entry points should use
 * `beginConnectionTransition` / `endConnectionTransition`.
 */
export function bumpBackendConnectionEpoch(): number {
  backendSwitchEpoch += 1;
  return backendSwitchEpoch;
}

/**
 * Acquire the shared frontend connection transition lock before initiating any
 * backend switch (`/settings` connection apply or `/kernel` switch to managed).
 * Immediately increments the switch epoch so in-flight work aborts AND marks
 * `isConnectionTransitioning() === true` so no new session writes can start
 * until either the switch fails and recovers or the renderer reloads.
 */
export function beginConnectionTransition(): number {
  backendSwitchEpoch += 1;
  activeTransitionCount += 1;
  return backendSwitchEpoch;
}

/**
 * Complete a connection transition started with `beginConnectionTransition()`.
 * - `succeeded === true`: keeps the lock engaged (`reloadPending = true`) through
 *   the post-apply reload window so newly triggered writes cannot cross into the
 *   newly adopted backend before `window.location.reload()`.
 * - `succeeded === false`: releases this transition attempt so the user can
 *   recover after a failed switch.
 */
export function endConnectionTransition(succeeded: boolean): void {
  activeTransitionCount = Math.max(0, activeTransitionCount - 1);
  if (succeeded) {
    reloadPending = true;
  }
}

export function isConnectionTransitioning(): boolean {
  return activeTransitionCount > 0 || reloadPending;
}

/** Test-only helper to clear transition lock between isolated unit tests. */
export function __resetConnectionFenceForTests(): void {
  activeTransitionCount = 0;
  reloadPending = false;
}

export function captureConnectionFence(): BackendConnectionFence {
  return {
    connectionScope: currentConnectionScope(),
    mode: safeConnectionMode(),
    fingerprint: currentBackendFingerprint(),
    switchEpoch: backendSwitchEpoch,
    uiStoreGen: uiStoreGeneration(),
    attachmentGen: attachmentGeneration(),
    transitioning: isConnectionTransitioning(),
  };
}

export function isConnectionFenceValid(
  fence: BackendConnectionFence | null | undefined,
  options: ConnectionFenceCheckOptions = {},
): boolean {
  if (isConnectionTransitioning()) return false;
  if (!fence) return true;
  if (fence.transitioning) return false;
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

const fenceByPayload = new WeakMap<object, BackendConnectionFence>();

/** Associate a captured connection fence with a mutation payload without altering its enumerable fields. */
export function attachConnectionFence<T extends object>(payload: T, fence: BackendConnectionFence): T {
  fenceByPayload.set(payload, fence);
  return payload;
}

/** Resolve the single shared connection fence for a payload (capturing once if not already bound). */
export function resolveAttachedConnectionFence(payload: object): BackendConnectionFence {
  let fence = fenceByPayload.get(payload);
  if (!fence) {
    fence = captureConnectionFence();
    fenceByPayload.set(payload, fence);
  }
  return fence;
}
