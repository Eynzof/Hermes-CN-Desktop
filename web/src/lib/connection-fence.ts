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
const transitionRecoveryCallbacks = new Set<{ fingerprint: string; callback: () => void }>();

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

function normalizeEndpointUrl(url: string | null | undefined): string {
  const trimmed = (url ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    // Align with connection-scope.ts & Rust src/connection.rs:430-452:
    // lowercase protocol & host (origin) only; strictly preserve pathname & search case.
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin.toLowerCase()}${cleanPath}${parsed.search}`;
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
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
 * - `succeeded === false`: releases this transition attempt (only after verifying
 *   native still serves the original backend) and runs any queued retained-host
 *   reconciliation callbacks so pre-write optimistic state does not linger.
 */
export function endConnectionTransition(succeeded: boolean): void {
  activeTransitionCount = Math.max(0, activeTransitionCount - 1);
  if (succeeded) {
    reloadPending = true;
    transitionRecoveryCallbacks.clear();
    return;
  }
  if (activeTransitionCount === 0 && !reloadPending && transitionRecoveryCallbacks.size > 0) {
    const currentFp = currentBackendFingerprint();
    const pending = Array.from(transitionRecoveryCallbacks);
    transitionRecoveryCallbacks.clear();
    for (const entry of pending) {
      if (entry.fingerprint === currentFp) {
        try {
          entry.callback();
        } catch {
          // Best-effort cache reconciliation on retained host.
        }
      }
    }
  }
}

export function isConnectionTransitioning(): boolean {
  return activeTransitionCount > 0 || reloadPending;
}

/**
 * True when no transition is active and the renderer still targets the exact
 * same backend host/mode as `fence` (even if a failed switch bumped the epoch
 * or a transient WS disconnect bumped `attachmentGeneration`).
 */
export function isSameBackendHost(fence: BackendConnectionFence | null | undefined): boolean {
  if (isConnectionTransitioning()) return false;
  if (!fence) return true;
  return currentBackendFingerprint() === fence.fingerprint;
}

/**
 * Queue a one-shot cleanup callback to run ONLY if the currently active
 * connection transition fails and confirms retention of `fence`'s original host.
 */
export function onConnectionTransitionRecovered(
  fence: BackendConnectionFence,
  callback: () => void,
): void {
  if (!isConnectionTransitioning()) {
    if (currentBackendFingerprint() === fence.fingerprint) callback();
    return;
  }
  transitionRecoveryCallbacks.add({ fingerprint: fence.fingerprint, callback });
}

export interface VerifyFailedSwitchOptions {
  originMode: string;
  originUrl?: string;
  targetMode: string;
  targetUrl?: string;
  /** True when `applyConnectionConfig` threw rather than returning structured `{ ok: false }`. */
  threw: boolean;
  getConnectionConfig?: () => Promise<{
    effectiveMode?: string;
    remoteUrl?: string;
    localUrl?: string;
  } | null | undefined>;
}

/**
 * Fail-closed verification after a failed or rejected `applyConnectionConfig`:
 * returns `true` ONLY when `getConnectionConfig()` succeeds and proves native
 * still serves the original `(mode, endpoint)`. If native already adopted the
 * new destination, if the endpoint switch is ambiguous after an IPC throw, or if
 * querying native fails, returns `false` so callers keep the transition lock
 * engaged and force a reload.
 */
export async function verifyRetainedOriginAfterFailedSwitch(
  options: VerifyFailedSwitchOptions,
): Promise<boolean> {
  if (typeof options.getConnectionConfig !== "function") return false;
  let live: { effectiveMode?: string; remoteUrl?: string; localUrl?: string } | null | undefined;
  try {
    live = await options.getConnectionConfig();
  } catch {
    return false;
  }
  if (!live || !live.effectiveMode) return false;
  if (live.effectiveMode !== options.originMode) return false;

  if (
    options.threw &&
    options.targetMode === options.originMode &&
    (options.originMode === "remote" || options.originMode === "local")
  ) {
    const originUrl = normalizeEndpointUrl(options.originUrl);
    const targetUrl = normalizeEndpointUrl(options.targetUrl);
    const liveUrl = normalizeEndpointUrl(
      options.originMode === "remote" ? live.remoteUrl : live.localUrl,
    );
    if (!originUrl || (targetUrl && targetUrl !== originUrl && liveUrl !== originUrl)) {
      return false;
    }
  }
  return true;
}

export interface RunConnectionSwitchOutcome<T extends { ok: boolean; error?: string }> {
  outcome: "switched" | "retained_origin_failed" | "ambiguous_reload";
  result?: T;
  error?: unknown;
}

/**
 * Shared transition-lock wrapper for `/settings` and `/kernel` connection switches.
 * Acquires the transition lock before invoking `apply`, verifies live native state
 * via `getConnectionConfig` on any failure/throw before unlocking, and keeps the
 * lock engaged on success or ambiguous native state until page reload.
 */
export async function runVerifiedConnectionSwitch<T extends { ok: boolean; error?: string }>(options: {
  targetMode: string;
  targetUrl?: string;
  keepLockedOnSuccess?: boolean;
  apply: () => Promise<T>;
  getConnectionConfig?: VerifyFailedSwitchOptions["getConnectionConfig"];
}): Promise<RunConnectionSwitchOutcome<T>> {
  const originMode = safeConnectionMode();
  const originUrl =
    typeof window === "undefined"
      ? undefined
      : (window.__HERMES_RUNTIME__?.apiBaseUrl ?? window.__HERMES_RUNTIME__?.dashboardApiBaseUrl);
  let keepLocked = true;
  beginConnectionTransition();
  try {
    const result = await options.apply();
    if (result.ok) {
      keepLocked = options.keepLockedOnSuccess !== false;
      return { outcome: "switched", result };
    }
    const retained = await verifyRetainedOriginAfterFailedSwitch({
      originMode,
      originUrl,
      targetMode: options.targetMode,
      targetUrl: options.targetUrl,
      threw: false,
      getConnectionConfig: options.getConnectionConfig,
    });
    if (retained) {
      keepLocked = false;
      return { outcome: "retained_origin_failed", result };
    }
    return { outcome: "ambiguous_reload", result };
  } catch (error) {
    const retained = await verifyRetainedOriginAfterFailedSwitch({
      originMode,
      originUrl,
      targetMode: options.targetMode,
      targetUrl: options.targetUrl,
      threw: true,
      getConnectionConfig: options.getConnectionConfig,
    });
    if (retained) {
      keepLocked = false;
      return { outcome: "retained_origin_failed", error };
    }
    return { outcome: "ambiguous_reload", error };
  } finally {
    endConnectionTransition(keepLocked);
  }
}

/** Test-only helper to clear transition lock between isolated unit tests. */
export function __resetConnectionFenceForTests(): void {
  activeTransitionCount = 0;
  reloadPending = false;
  transitionRecoveryCallbacks.clear();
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
