/**
 * Shared guard for intentional desktop kernel transitions (profile switching,
 * active kernel/gateway restarts, YOLO toggle, backup/migration, updates).
 *
 * Framework-agnostic so both non-React IPC callers (`tauri-bridge.ts`) and
 * React hooks (`use-profiles.ts`, `use-gateway-restart.ts`, `use-yolo-mode.ts`,
 * `app.tsx`) share a single consistent transition truth with:
 * - reference-counted nested tokens (outer UI intent + inner IPC guard)
 * - bounded timeout safety net (never trapped in infinite loading)
 * - structured failure & retry recovery when a transition fails while online
 */

export type RuntimeTransitionKind =
  | "profile-switch"
  | "kernel-restart"
  | "yolo-toggle"
  | "backup-import"
  | "config-migration"
  | "runtime-update";

export type RuntimeTransitionOverlayMode = "always" | "when-offline";

export interface RuntimeTransitionOptions {
  kind: RuntimeTransitionKind;
  /** Target profile slug or label when `kind === "profile-switch"`. */
  targetName?: string;
  /** Optional explicit overlay heading. */
  title?: string;
  /** Optional explicit overlay description. */
  body?: string;
  /**
   * "always": raise the transition card immediately (e.g. profile switch).
   * "when-offline": stay silent while backend stays reachable; raise the card
   * only if backendReady transiently dips during the operation (e.g. gateway restart).
   */
  overlayMode?: RuntimeTransitionOverlayMode;
  /** Safety timeout in ms; 0 disables auto-timeout. Defaults to 60s. */
  timeoutMs?: number;
  /** Optional retry callback surfaced on failure or timeout. */
  onRetry?: () => void;
}

export interface RuntimeTransitionFailure {
  kind?: RuntimeTransitionKind;
  targetName?: string;
  title?: string;
  error: string;
  recoveredPreviousProfile?: boolean;
  onRetry?: () => void;
}

export interface RuntimeTransitionSnapshot {
  /** True while at least one intentional transition token is in flight. */
  active: boolean;
  /** Current lifecycle phase of the transition overlay state. */
  status: "idle" | "active" | "error";
  kind?: RuntimeTransitionKind;
  targetName?: string;
  title?: string;
  body?: string;
  overlayMode: RuntimeTransitionOverlayMode;
  error?: string;
  recoveredPreviousProfile?: boolean;
  timedOut?: boolean;
  canRetry: boolean;
}

export const DEFAULT_RUNTIME_TRANSITION_TIMEOUT_MS = 60_000;

interface ActiveTransitionEntry {
  token: number;
  kind: RuntimeTransitionKind;
  targetName?: string;
  title?: string;
  body?: string;
  overlayMode: RuntimeTransitionOverlayMode;
  onRetry?: () => void;
  timer: ReturnType<typeof setTimeout> | null;
}

interface TransitionErrorState {
  kind: RuntimeTransitionKind;
  targetName?: string;
  title?: string;
  error: string;
  recoveredPreviousProfile?: boolean;
  timedOut: boolean;
  onRetry?: () => void;
}

const IDLE_SNAPSHOT: RuntimeTransitionSnapshot = Object.freeze({
  active: false,
  status: "idle",
  overlayMode: "when-offline",
  canRetry: false,
});

let nextToken = 1;
let activeEntries: ActiveTransitionEntry[] = [];
let errorState: TransitionErrorState | null = null;
let currentSnapshot: RuntimeTransitionSnapshot = IDLE_SNAPSHOT;
let minLockedProfileGeneration: number | undefined;
const listeners = new Set<() => void>();
const runtimeAuthorityListeners = new Set<() => void>();
const resultReconcileTokens = new WeakMap<object, number>();

/** Subscribe to authoritative runtime profile/generation updates (R9 P0). */
export function subscribeRuntimeAuthorityChanges(listener: () => void): () => void {
  runtimeAuthorityListeners.add(listener);
  return () => { runtimeAuthorityListeners.delete(listener); };
}

function notifyRuntimeAuthorityChanged(): void {
  runtimeAuthorityListeners.forEach((listener) => listener());
}

/** Attach an operation-scoped reconciliation lock token without mutating the receipt object (R8 P1). */
export function attachProfileReconciliationLockToken(target: object, token: number): void {
  resultReconcileTokens.set(target, token);
}

/** Claim and detach the bridge-acquired reconciliation lock token for a receipt, if any (R8 P1). */
export function claimProfileReconciliationLockToken(target: unknown): number | null {
  if (!target || typeof target !== "object") return null;
  const token = resultReconcileTokens.get(target);
  if (token === undefined) return null;
  resultReconcileTokens.delete(target);
  return token;
}

/** Synchronized by `ui-store.ts` whenever a reconciliation lock or unresolved authority state updates (R8 P0). */
export function setReconciliationMinProfileGeneration(minGen: number | undefined): void {
  minLockedProfileGeneration = minGen;
}

/** True when a committed transition lock requires a higher native `profileGeneration` than `profileGeneration` (R8 P0). */
export function isProfileGenerationSupersededByLock(profileGeneration?: number): boolean {
  return (
    typeof minLockedProfileGeneration === "number" &&
    typeof profileGeneration === "number" &&
    profileGeneration < minLockedProfileGeneration
  );
}

function notify(): void {
  listeners.forEach((listener) => listener());
}

function recomputeSnapshot(): void {
  if (activeEntries.length > 0) {
    let overlayMode: RuntimeTransitionOverlayMode = "when-offline";
    let targetName: string | undefined;
    let title: string | undefined;
    let body: string | undefined;
    let onRetry: (() => void) | undefined;

    for (const entry of activeEntries) {
      if (entry.overlayMode === "always") overlayMode = "always";
      if (targetName === undefined && entry.targetName) targetName = entry.targetName;
      if (title === undefined && entry.title) title = entry.title;
      if (body === undefined && entry.body) body = entry.body;
      if (onRetry === undefined && entry.onRetry) onRetry = entry.onRetry;
    }

    currentSnapshot = {
      active: true,
      status: "active",
      kind: activeEntries[0].kind,
      targetName,
      title,
      body,
      overlayMode,
      canRetry: Boolean(onRetry),
    };
    return;
  }

  if (errorState) {
    currentSnapshot = {
      active: false,
      status: "error",
      kind: errorState.kind,
      targetName: errorState.targetName,
      title: errorState.title,
      overlayMode: "always",
      error: errorState.error,
      recoveredPreviousProfile: errorState.recoveredPreviousProfile,
      timedOut: errorState.timedOut,
      canRetry: Boolean(errorState.onRetry),
    };
    return;
  }

  currentSnapshot = IDLE_SNAPSHOT;
}

function defaultTimeoutMessage(kind: RuntimeTransitionKind): string {
  if (kind === "profile-switch") {
    return "切换档案超时，内核未在预期时间内完成响应。请重试或检查诊断日志。";
  }
  return "重启工作台内核超时，内核未在预期时间内完成响应。请重试或检查诊断日志。";
}

function handleEntryTimeout(token: number): void {
  const index = activeEntries.findIndex((entry) => entry.token === token);
  if (index === -1) return;
  const [expired] = activeEntries.splice(index, 1);
  if (expired.timer !== null) {
    clearTimeout(expired.timer);
    expired.timer = null;
  }

  // If no other active transition holds the guard, exit loading and surface
  // either OfflineShell recovery (when backend is actually down) or a clear
  // timeout error with retry (when backend is still up).
  if (activeEntries.length === 0) {
    const message = defaultTimeoutMessage(expired.kind);
    const rt = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
    if (rt && rt.backendReady === false) {
      rt.backendRestarting = false;
      const mode = rt.connectionMode ?? "managed";
      const desired = rt.managedRuntimeDesiredState ?? "running";
      if (mode === "managed") {
        rt.backendRecoveryReason =
          desired === "running" ? "managed-backend-unreachable" : "managed-runtime-offline";
        rt.backendRecoveryDetail = message;
      }
      errorState = null;
      recomputeSnapshot();
      notify();
      window.dispatchEvent(new Event("hermes-runtime-changed"));
      return;
    }

    errorState = {
      kind: expired.kind,
      targetName: expired.targetName,
      title: expired.kind === "profile-switch" ? "切换档案超时" : "重启内核超时",
      error: message,
      timedOut: true,
      onRetry: expired.onRetry,
    };
  }

  recomputeSnapshot();
  notify();
}

export function beginRuntimeTransition(options: RuntimeTransitionOptions): number {
  const token = nextToken++;
  // Starting a fresh transition clears any stale error banner from an earlier failure.
  errorState = null;

  const timeoutMs = options.timeoutMs ?? DEFAULT_RUNTIME_TRANSITION_TIMEOUT_MS;
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          handleEntryTimeout(token);
        }, timeoutMs)
      : null;

  activeEntries.push({
    token,
    kind: options.kind,
    targetName: options.targetName,
    title: options.title,
    body: options.body,
    overlayMode: options.overlayMode ?? "always",
    onRetry: options.onRetry,
    timer,
  });

  recomputeSnapshot();
  notify();
  return token;
}

export function endRuntimeTransition(token: number | null | undefined): void {
  if (token == null) return;
  const index = activeEntries.findIndex((entry) => entry.token === token);
  if (index === -1) return;
  const [removed] = activeEntries.splice(index, 1);
  if (removed.timer !== null) {
    clearTimeout(removed.timer);
    removed.timer = null;
  }
  recomputeSnapshot();
  notify();
}

export function failRuntimeTransition(
  token: number | null | undefined,
  failure: RuntimeTransitionFailure,
): void {
  let matched: ActiveTransitionEntry | undefined;
  if (token != null) {
    const index = activeEntries.findIndex((entry) => entry.token === token);
    if (index !== -1) {
      [matched] = activeEntries.splice(index, 1);
      if (matched.timer !== null) {
        clearTimeout(matched.timer);
        matched.timer = null;
      }
    }
  }

  errorState = {
    kind: failure.kind ?? matched?.kind ?? "kernel-restart",
    targetName: failure.targetName ?? matched?.targetName,
    title: failure.title,
    error: failure.error,
    recoveredPreviousProfile: failure.recoveredPreviousProfile,
    timedOut: false,
    onRetry: failure.onRetry ?? matched?.onRetry,
  };

  recomputeSnapshot();
  notify();
}

export function dismissRuntimeTransitionError(): void {
  if (!errorState) return;
  errorState = null;
  recomputeSnapshot();
  notify();
}

export function retryRuntimeTransition(): void {
  const retry = errorState?.onRetry;
  errorState = null;
  recomputeSnapshot();
  notify();
  retry?.();
}

export function isRuntimeTransitionActive(): boolean {
  return activeEntries.length > 0;
}

export function getRuntimeTransitionSnapshot(): RuntimeTransitionSnapshot {
  return currentSnapshot;
}

export function subscribeRuntimeTransition(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Decide whether the root `App` should keep `<BackendApp />` mounted while
 * `backendReady` is transiently false.
 *
 * Only holds the workbench when:
 * 1. The workbench was already ready before the drop (`hadReadyWorkbench`), AND
 * 2. An explicit transition or Rust-side managed restart is actively in flight.
 *
 * Genuine offline states (stopped/uninstalled managed runtime, failed startup,
 * or failed switch/restart after its transition finishes) always return false
 * so `<OfflineShell />` renders normally.
 */
export function shouldKeepWorkbenchDuringTransition(input: {
  backendReady: boolean;
  backendRestarting: boolean;
  transitionActive: boolean;
  profileSwitchingActive: boolean;
  runtimeUpdatingActive: boolean;
  hadReadyWorkbench: boolean;
}): boolean {
  if (input.backendReady) return true;
  if (!input.hadReadyWorkbench) return false;
  return (
    input.transitionActive ||
    input.backendRestarting ||
    input.profileSwitchingActive ||
    input.runtimeUpdatingActive
  );
}

export function shouldShowRuntimeTransitionOverlay(
  snapshot: RuntimeTransitionSnapshot,
  backendReady: boolean,
): boolean {
  if (snapshot.status === "error") return true;
  if (snapshot.status === "active") {
    return snapshot.overlayMode === "always" || !backendReady;
  }
  return false;
}

export async function runWithRuntimeTransition<T>(
  options: RuntimeTransitionOptions,
  work: (token: number) => Promise<T>,
): Promise<T> {
  const token = beginRuntimeTransition(options);
  try {
    return await work(token);
  } finally {
    endRuntimeTransition(token);
  }
}

export function applyRuntimeConfigUpdate(
  active: NonNullable<Window["__HERMES_RUNTIME__"]>,
  config: Partial<NonNullable<Window["__HERMES_RUNTIME__"]>>,
  options?: { settleTransition?: boolean },
): boolean {
  if (
    typeof active.profileGeneration === "number" &&
    typeof config.profileGeneration === "number" &&
    config.profileGeneration < active.profileGeneration
  ) {
    return false;
  }
  const prevProfile = active.currentProfile;
  const prevGen = active.profileGeneration;
  Object.assign(active, config);
  active.backendRestarting = config.backendRestarting === true;
  if (active.currentProfile !== prevProfile || active.profileGeneration !== prevGen) {
    notifyRuntimeAuthorityChanged();
  }
  if (config.backendReady) {
    active.backendRecoveryReason = undefined;
    active.backendRecoveryDetail = undefined;
    return true;
  }
  if (
    config.backendReady === false &&
    !active.backendRestarting &&
    (options?.settleTransition || !isRuntimeTransitionActive())
  ) {
    const mode = config.connectionMode ?? active.connectionMode ?? "managed";
    const desired =
      config.managedRuntimeDesiredState ?? active.managedRuntimeDesiredState ?? "running";
    if (mode === "managed") {
      active.backendRecoveryReason =
        desired === "running" ? "managed-backend-unreachable" : "managed-runtime-offline";
    }
  }
  return true;
}

export function __resetRuntimeTransitionForTests(): void {
  for (const entry of activeEntries) {
    if (entry.timer !== null) clearTimeout(entry.timer);
  }
  activeEntries = [];
  errorState = null;
  minLockedProfileGeneration = undefined;
  currentSnapshot = IDLE_SNAPSHOT;
  notify();
}
