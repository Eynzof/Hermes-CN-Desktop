import type { UiEventInput, UiStoreSnapshot, UiTurnStats, UiTurnStatsWindowQuery } from "./runtime";
import {
  isProfileGenerationSupersededByLock,
  setReconciliationMinProfileGeneration,
  subscribeRuntimeAuthorityChanges,
} from "./runtime-transition";

export type { UiEventInput, UiStoreSnapshot, UiTurnStats, UiTurnStatsWindowQuery };

type Listener = () => void;

const UI_STORE_BACKUP_KEY = "hermes_ui_backup";

const listeners = new Set<Listener>();
const keyListeners = new Map<string, Set<Listener>>();
/** 每次（重新）加载存储加一：切换档案后存储换成了新档案的那份，缓存了旧内容的模块据此重读。 */
let generation = 0;
/** 每次发起 init/reload 单调递增，用于丢弃晚于新切档到达的过期 uiStoreSnapshot（P0-3）。 */
let loadSeq = 0;
type UiStoreState = "uninitialized" | "loading" | "ready" | "failed";

let storeProfile: string | undefined;
let storeProfileGeneration: number | undefined;
let loadingProfile: string | undefined;
let loadingProfileGeneration: number | undefined;
let kvCache: Record<string, unknown> = {};
let initialized = false;
let storeReadable = false;
let storeState: UiStoreState = "uninitialized";
let profileAuthorityUnresolved = false;
let unresolvedMinGeneration: number | undefined;
let nextReconcileLockToken = 1;
interface ActiveReconcileLock {
  token: number;
  minGeneration?: number;
  expectedProfile?: string;
}
let activeReconcileLock: ActiveReconcileLock | null = null;
let initPromise: Promise<UiStoreLoadResult> | null = null;
let demoOverlay: { kv: Record<string, unknown>; turnStats: UiTurnStats[] } | null = null;
let persistSuppressed = false;

export type UiStoreLoadResult =
  | { ok: true; profile?: string; profileGeneration?: number }
  | {
      ok: false;
      reason: "stale" | "snapshot-error" | "invalid-snapshot";
      error?: string;
    };

export interface LoadUiStoreOptions {
  /** 期望写入的档案名；若 snapshot 返回时运行时已切至其他档案则丢弃。 */
  expectedProfile?: string;
  /** 期望匹配的原生 profile_generation；若与 snapshot 或最新运行时不一致则丢弃（R5 P0）。 */
  expectedNativeGeneration?: number;
  /** 调用方提供的代次守卫；返回 true 时丢弃该次 snapshot。 */
  isStale?: () => boolean;
  /**
   * 载入目标档案快照后、触发 notify() 前强制覆写的 KV 字段（例如备份恢复后强制将
   * `hermes.active-profile` 覆写为新恢复档案名，防止克隆自源档案的旧值回跳 UI，R4 P0）。
   */
  kvOverrides?: Record<string, unknown>;
}

interface DebouncedEntry {
  op: "set" | "remove";
  value?: unknown;
  ownerGeneration: number;
  ownerProfile?: string;
  timer: ReturnType<typeof setTimeout>;
}

const debouncedWrites = new Map<string, DebouncedEntry>();
const beforeFlushHooks = new Set<() => void>();
let unloadFlushInstalled = false;

export interface WriteUiValueOptions { notifyGlobal?: boolean; skipClone?: boolean; }
export function registerBeforeUiFlush(hook: () => void): () => void {
  beforeFlushHooks.add(hook);
  return () => { beforeFlushHooks.delete(hook); };
}

function notify(key?: string, notifyGlobal = true): void {
  if (notifyGlobal || key === undefined) listeners.forEach((listener) => listener());
  if (key !== undefined) { keyListeners.get(key)?.forEach((listener) => listener()); return; }
  keyListeners.forEach((set) => { set.forEach((listener) => listener()); });
}

function bridge() {
  return typeof window === "undefined" ? undefined : window.hermesDesktop;
}

function clone<T>(value: T): T {
  // Primitives (strings, numbers, booleans) are immutable — skip expensive
  // JSON.parse(JSON.stringify(...)), especially for large base64 avatar data URLs.
  if (value === undefined || value === null || typeof value !== "object") return value;
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function persistLocalStorageBackup(): boolean {
  if (typeof bridge()?.uiStoreSetKv === "function") return false;
  try {
    if (typeof localStorage === "undefined" || typeof localStorage.setItem !== "function") return false;
    localStorage.setItem(UI_STORE_BACKUP_KEY, JSON.stringify(kvCache));
    return true;
  } catch {
    return false;
  }
}

function currentRuntimeProfile(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const name = window.__HERMES_RUNTIME__?.currentProfile?.trim();
  return name || undefined;
}

function currentRuntimeProfileGeneration(): number | undefined {
  if (typeof window === "undefined") return undefined;
  const gen = window.__HERMES_RUNTIME__?.profileGeneration;
  return typeof gen === "number" ? gen : undefined;
}

function activeStoreProfile(): string | undefined {
  return storeProfile ?? currentRuntimeProfile();
}

function isHydratedStoreMismatchedWithRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const rt = window.__HERMES_RUNTIME__;
  if (!rt || rt.platform !== "tauri" || rt.connectionMode !== "managed") return false;
  const liveProfile = rt.currentProfile?.trim() || undefined;
  const liveGen = typeof rt.profileGeneration === "number" ? rt.profileGeneration : undefined;
  if (typeof liveGen === "number" && (typeof storeProfileGeneration !== "number" || storeProfileGeneration < liveGen)) {
    return true;
  }
  if (liveProfile && storeProfile && storeProfile !== liveProfile) return true;
  return false;
}

function isReconciliationLocked(): boolean {
  return profileAuthorityUnresolved || activeReconcileLock !== null;
}

export function getUiStoreProfileSyncState(
  targetProfile?: string,
  targetGen?: number,
): "synced" | "hydrating" | "failed" | "stale" {
  const normalized = targetProfile?.trim() || undefined;
  if (
    storeState === "ready" &&
    initialized &&
    storeReadable &&
    !isHydratedStoreMismatchedWithRuntime() &&
    (!normalized || storeProfile === normalized) &&
    (typeof targetGen !== "number" || (typeof storeProfileGeneration === "number" && storeProfileGeneration >= targetGen))
  ) {
    return "synced";
  }
  if (
    storeState === "loading" &&
    initPromise !== null &&
    (!normalized || loadingProfile === normalized) &&
    (typeof targetGen !== "number" || loadingProfileGeneration === targetGen)
  ) {
    return "hydrating";
  }
  if (storeState === "failed" && !profileAuthorityUnresolved && (!normalized || storeProfile === normalized)) {
    return "failed";
  }
  return "stale";
}

function effectiveMinNativeGeneration(): number | undefined {
  const lockGen = activeReconcileLock?.minGeneration;
  const unresolvedGen = profileAuthorityUnresolved ? unresolvedMinGeneration : undefined;
  if (typeof lockGen === "number" && typeof unresolvedGen === "number") return Math.max(lockGen, unresolvedGen);
  return lockGen ?? unresolvedGen;
}

function syncLockMinGeneration(): void {
  setReconciliationMinProfileGeneration(effectiveMinNativeGeneration());
}

function canMutateUiStore(allowActiveTelemetryTx = false): boolean {
  if (demoOverlay) return true;
  if (isReconciliationLocked() || isHydratedStoreMismatchedWithRuntime()) return false;
  if (storeState === "ready") return true;
  if (allowActiveTelemetryTx && storeState === "loading" && activeTelemetryTxGen === generation) return true;
  if (storeState === "loading" || storeState === "failed") return false;
  return typeof bridge()?.uiStoreSnapshot !== "function";
}

// Native KV commands run on separate blocking tasks. Keep consent, floor and
// progress writes ordered across rapid toggles and profile snapshot reloads.
let telemetryWrite: Promise<unknown> | undefined;
let telemetryTransaction: Promise<unknown> | undefined;
let activeTelemetryTxGen: number | null = null;

function isGlobalPrefKey(key: string): boolean {
  return key.startsWith("hermes.telemetry-") || key === "hermes.hide-community-recommendations" || key === "hermes.dismissed-recommendations";
}

function persistKey(key: string, send: () => Promise<boolean>): Promise<boolean> {
  if (!isGlobalPrefKey(key)) { const p = send(); trackWrite(p); return p; }
  const write = telemetryWrite ? telemetryWrite.then(send, send) : send();
  telemetryWrite = write;
  trackWrite(write);
  const clear = () => { if (telemetryWrite === write) telemetryWrite = undefined; };
  void write.then(clear, clear);
  return write;
}

function commitPersistedKey(key: string, op: "set" | "remove", value?: unknown, ownerProfile?: string, isCurrentGeneration = true): Promise<boolean> {
  if (demoOverlay || persistSuppressed) return Promise.resolve(false);
  if (isCurrentGeneration && !canMutateUiStore(isGlobalPrefKey(key))) return Promise.resolve(false);
  const native = bridge();
  if (op === "set" && typeof native?.uiStoreSetKv === "function") {
    const payload = ownerProfile ? { key, value, profile: ownerProfile } : { key, value };
    return persistKey(key, () => native.uiStoreSetKv!(payload));
  }
  if (op === "remove" && typeof native?.uiStoreRemoveKv === "function") {
    const payload = ownerProfile ? { key, profile: ownerProfile } : { key };
    return persistKey(key, () => native.uiStoreRemoveKv!(payload));
  }
  return Promise.resolve(isCurrentGeneration ? persistLocalStorageBackup() : false);
}

function cancelDebouncedKey(key: string): void {
  const existing = debouncedWrites.get(key);
  if (!existing) return;
  clearTimeout(existing.timer);
  debouncedWrites.delete(key);
}

/** Flush any pending debounced UI store writes immediately (used on blur/send/unload/flushUiStore). */
export function flushDebouncedUiWrites(): void {
  if (beforeFlushHooks.size > 0) for (const hook of Array.from(beforeFlushHooks)) { try { hook(); } catch {} }
  if (debouncedWrites.size === 0) return;
  const entries = Array.from(debouncedWrites.entries());
  debouncedWrites.clear();
  for (const [key, entry] of entries) {
    clearTimeout(entry.timer);
    commitPersistedKey(key, entry.op, entry.value, entry.ownerProfile, entry.ownerGeneration === generation);
  }
}

function ensureUnloadFlush(): void {
  if (unloadFlushInstalled || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  unloadFlushInstalled = true;
  window.addEventListener("pagehide", flushDebouncedUiWrites);
  window.addEventListener("beforeunload", flushDebouncedUiWrites);
}

function loadUiStoreInternal(options?: LoadUiStoreOptions): Promise<UiStoreLoadResult> {
  if (!options && initialized) {
    return Promise.resolve(storeReadable && !profileAuthorityUnresolved ? { ok: true, profile: storeProfile } : { ok: false, reason: "invalid-snapshot" });
  }
  if (!options && initPromise) return initPromise;
  const seq = ++loadSeq;
  storeState = "loading";
  const expectedProfile = options?.expectedProfile?.trim() || currentRuntimeProfile();
  const explicitNativeGen = typeof options?.expectedNativeGeneration === "number" ? options.expectedNativeGeneration : undefined;
  loadingProfile = expectedProfile;
  loadingProfileGeneration = explicitNativeGen ?? currentRuntimeProfileGeneration();
  const isSuperseded = (snapshotProfile?: string, snapshotGen?: number) => {
    if (seq !== loadSeq || options?.isStale?.()) return true;
    const liveProfile = currentRuntimeProfile();
    const liveNativeGen = currentRuntimeProfileGeneration();
    const minLockedGen = effectiveMinNativeGeneration();
    if (expectedProfile && liveProfile && liveProfile !== expectedProfile) return true;
    if (expectedProfile && snapshotProfile && snapshotProfile !== expectedProfile) return true;
    if (typeof explicitNativeGen === "number" && typeof liveNativeGen === "number" && liveNativeGen > explicitNativeGen) return true;
    if (typeof explicitNativeGen === "number" && typeof snapshotGen === "number" && snapshotGen !== explicitNativeGen) return true;
    if (typeof snapshotGen === "number" && typeof liveNativeGen === "number" && snapshotGen < liveNativeGen) return true;
    if (typeof minLockedGen === "number") {
      if (typeof explicitNativeGen === "number" && explicitNativeGen < minLockedGen) return true;
      if (typeof snapshotGen === "number" && snapshotGen < minLockedGen) return true;
      if (typeof explicitNativeGen !== "number" && typeof snapshotGen !== "number" && typeof bridge()?.uiStoreSnapshot === "function") return true;
    }
    if (
      activeReconcileLock?.expectedProfile &&
      typeof activeReconcileLock.minGeneration === "number" &&
      (snapshotGen === activeReconcileLock.minGeneration ||
        (snapshotGen === undefined && explicitNativeGen === activeReconcileLock.minGeneration))
    ) {
      const candidateProfile = snapshotProfile ?? expectedProfile;
      if (candidateProfile && candidateProfile !== activeReconcileLock.expectedProfile) return true;
    }
    return false;
  };
  let run: Promise<UiStoreLoadResult> | null = null;
  run = (async (): Promise<UiStoreLoadResult> => {
    let nextKv: Record<string, unknown> = {};
    let readable = false;
    let snapshotProfile: string | undefined;
    let snapshotGen: number | undefined;
    let failureReason: "snapshot-error" | "invalid-snapshot" = "invalid-snapshot";
    let failureError: string | undefined;
    try {
      const native = bridge();
      if (typeof native?.uiStoreSnapshot === "function") {
        // Wait for ordering only. A rejected telemetry write must not hide the
        // authoritative snapshot (flushUiStore still surfaces persistence errors).
        for (let i = 0; i < 8 && (telemetryTransaction || telemetryWrite); i += 1) {
          await (telemetryTransaction ?? telemetryWrite)!.catch(() => {});
        }
        const snapshot = await native.uiStoreSnapshot();
        if (snapshot && typeof snapshot === "object") {
          snapshotProfile =
            typeof snapshot.profile === "string" && snapshot.profile.trim()
              ? snapshot.profile.trim()
              : undefined;
          snapshotGen =
            typeof snapshot.profileGeneration === "number"
              ? snapshot.profileGeneration
              : undefined;
        }
        if (
          snapshot &&
          typeof snapshot.kv === "object" &&
          snapshot.kv !== null &&
          !Array.isArray(snapshot.kv)
        ) {
          nextKv = snapshot.kv;
          readable = true;
        } else {
          nextKv = {};
          readable = false;
          failureReason = "invalid-snapshot";
        }
      } else {
        // Web mode (or partial test stub without uiStoreSnapshot): load from localStorage backup.
        nextKv = {};
        try {
          const backup = localStorage.getItem(UI_STORE_BACKUP_KEY);
          if (backup === null || backup === "") {
            readable = true;
          } else {
            const parsed = JSON.parse(backup);
            if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
              nextKv = parsed as Record<string, unknown>;
              readable = true;
            } else {
              readable = false;
              failureReason = "invalid-snapshot";
            }
          }
        } catch (error) {
          // Corrupted or unreadable backup — keep fail-closed readable=false.
          nextKv = {};
          readable = false;
          failureReason = "snapshot-error";
          failureError = error instanceof Error ? error.message : String(error);
        }
      }
    } catch (error) {
      nextKv = {};
      readable = false;
      failureReason = "snapshot-error";
      failureError = error instanceof Error ? error.message : String(error);
    }
    if (isSuperseded(snapshotProfile, snapshotGen)) {
      if (initPromise === run) initPromise = null;
      if (seq === loadSeq) {
        loadingProfile = undefined;
        loadingProfileGeneration = undefined;
        if (!isUiStoreReady()) {
          storeReadable = false;
          storeState = "failed";
          storeProfileGeneration = undefined;
        }
      }
      return { ok: false, reason: "stale" };
    }
    if (!readable) {
      kvCache = {};
      storeReadable = false;
      initialized = true;
      storeState = "failed";
      loadingProfile = undefined;
      loadingProfileGeneration = undefined;
      activeReconcileLock = null;
      syncLockMinGeneration();
      storeProfile = snapshotProfile ?? expectedProfile ?? currentRuntimeProfile();
      storeProfileGeneration = undefined;
      generation += 1;
      installGlobalUiStoreBridge();
      notify();
      return { ok: false, reason: failureReason, error: failureError };
    }
    const managedDesktop =
      typeof window !== "undefined" &&
      window.__HERMES_RUNTIME__?.platform === "tauri" &&
      window.__HERMES_RUNTIME__?.connectionMode === "managed";
    const authoritativeOwner =
      snapshotProfile ?? (managedDesktop ? currentRuntimeProfile() : undefined);
    if (authoritativeOwner) nextKv = { ...nextKv, "hermes.active-profile": authoritativeOwner };
    if (options?.kvOverrides) nextKv = { ...nextKv, ...clone(options.kvOverrides) };
    kvCache = nextKv;
    storeReadable = true;
    initialized = true;
    storeState = "ready";
    loadingProfile = undefined;
    loadingProfileGeneration = undefined;
    profileAuthorityUnresolved = false;
    unresolvedMinGeneration = undefined;
    activeReconcileLock = null;
    syncLockMinGeneration();
    storeProfile = authoritativeOwner ?? expectedProfile ?? currentRuntimeProfile();
    storeProfileGeneration = snapshotGen ?? explicitNativeGen ?? currentRuntimeProfileGeneration();
    generation += 1;
    installGlobalUiStoreBridge();
    notify();
    return { ok: true, profile: storeProfile, profileGeneration: snapshotGen };
  })();
  initPromise = run;
  return run;
}

export async function initUiStore(options?: LoadUiStoreOptions): Promise<void> {
  await loadUiStoreInternal(options);
}

export async function reloadUiStoreForProfile(
  options?: LoadUiStoreOptions,
): Promise<UiStoreLoadResult> {
  const liveGen = currentRuntimeProfileGeneration();
  const explicitGen =
    typeof options?.expectedNativeGeneration === "number"
      ? options.expectedNativeGeneration
      : undefined;
  if (
    options?.isStale?.() ||
    isProfileGenerationSupersededByLock(explicitGen) ||
    (typeof explicitGen === "number" && typeof liveGen === "number" && explicitGen < liveGen)
  ) {
    return { ok: false, reason: "stale" };
  }
  flushDebouncedUiWrites();
  initPromise = null;
  initialized = false;
  storeReadable = false;
  storeState = "loading";
  const pending = loadUiStoreInternal(options);
  notify();
  return pending;
}

export async function reloadUiStore(options?: LoadUiStoreOptions): Promise<void> {
  await reloadUiStoreForProfile(options);
}

export function beginProfileReconciliationLock(expectedNativeGen?: number, expectedProfile?: string): number | null {
  const liveGen = currentRuntimeProfileGeneration();
  if (
    (typeof expectedNativeGen === "number" && typeof liveGen === "number" && liveGen > expectedNativeGen) ||
    isProfileGenerationSupersededByLock(expectedNativeGen)
  ) {
    return null;
  }
  loadSeq += 1;
  initPromise = null;
  loadingProfile = undefined;
  loadingProfileGeneration = undefined;
  const token = nextReconcileLockToken++;
  activeReconcileLock = { token, minGeneration: expectedNativeGen, expectedProfile: expectedProfile?.trim() || undefined };
  syncLockMinGeneration();
  notify();
  return token;
}

/** Release the reconciliation lock ONLY if `token` still owns it (R7 P1-1/P1-2). */
export function releaseProfileReconciliationLock(token: number | null): void {
  if (token === null || activeReconcileLock?.token !== token) return;
  activeReconcileLock = null;
  syncLockMinGeneration();
  notify();
}

export function failProfileReconciliationLock(token: number | null, expectedNativeGen?: number): boolean {
  if (token === null) return false;
  const liveGen = currentRuntimeProfileGeneration();
  if (typeof expectedNativeGen === "number" && typeof liveGen === "number" && liveGen > expectedNativeGen) {
    releaseProfileReconciliationLock(token);
    return false;
  }
  if (activeReconcileLock?.token !== token) return false;
  invalidateUiStoreForReconciliation(expectedNativeGen ?? activeReconcileLock.minGeneration);
  return true;
}

/** Fail-closed lock when committed native transition reconciliation fails after retries (R6 P1, R8 P0). */
export function invalidateUiStoreForReconciliation(minNativeGen?: number): void {
  debouncedWrites.forEach((entry) => clearTimeout(entry.timer));
  debouncedWrites.clear();
  initPromise = null;
  loadSeq += 1;
  loadingProfile = undefined;
  loadingProfileGeneration = undefined;
  storeProfileGeneration = undefined;
  kvCache = {};
  initialized = true;
  storeReadable = false;
  storeState = "failed";
  profileAuthorityUnresolved = true;
  if (typeof minNativeGen === "number") {
    unresolvedMinGeneration =
      unresolvedMinGeneration === undefined
        ? minNativeGen
        : Math.max(unresolvedMinGeneration, minNativeGen);
  }
  activeReconcileLock = null;
  syncLockMinGeneration();
  generation += 1;
  installGlobalUiStoreBridge();
  notify();
}

export function isProfileAuthorityLocked(): boolean {
  return demoOverlay ? false : isReconciliationLocked() || storeState === "loading" || storeState === "failed" || isHydratedStoreMismatchedWithRuntime();
}

export function isUiStoreReady(): boolean {
  return demoOverlay ? true : storeState === "ready" && initialized && storeReadable && !isReconciliationLocked() && !isHydratedStoreMismatchedWithRuntime();
}

export function enterDemoUiStore(seedKv: Record<string, unknown>, turnStats: UiTurnStats[] = [], profile = "default"): void {
  if (!demoOverlay) flushDebouncedUiWrites();
  else { debouncedWrites.forEach((e) => clearTimeout(e.timer)); debouncedWrites.clear(); }
  const theme = kvCache["hermes-theme"];
  demoOverlay = { kv: { ...(theme !== undefined ? { "hermes-theme": clone(theme) } : {}), ...clone(seedKv), "hermes.active-profile": profile }, turnStats: clone(turnStats) };
  generation += 1;
  notify();
}

export function exitDemoUiStore(onRestored?: () => void): void {
  if (!demoOverlay) return;
  debouncedWrites.forEach((e) => clearTimeout(e.timer));
  debouncedWrites.clear();
  demoOverlay = null;
  generation += 1;
  persistSuppressed = true;
  try { notify(); onRestored?.(); } finally { persistSuppressed = false; }
}

export function readUiValue<T>(key: string, fallback: T): T {
  const value = (demoOverlay ? demoOverlay.kv : kvCache)[key];
  return value === undefined ? fallback : clone(value as T);
}

/**
 * 只读地拿到存着的那份原值，不拷贝。每次写入都会换成新对象，所以引用没变就是内容没变，
 * 给高频读取的模块做缓存用（见 session-map）。拿到的对象不能改；要改用 readUiValue。
 */
export function peekUiValue(key: string): unknown {
  return (demoOverlay ? demoOverlay.kv : kvCache)[key];
}

const pendingWrites = new Set<Promise<unknown>>();
let lastWriteError: unknown;

export function hasPendingUiWrites(): boolean {
  return debouncedWrites.size > 0 || pendingWrites.size > 0;
}

function trackWrite(promise: Promise<unknown> | undefined): void {
  if (!promise) return;
  pendingWrites.add(promise);
  void promise.catch((error) => { lastWriteError = error; }).finally(() => pendingWrites.delete(promise));
}

/** Await the native persistence barrier before an update can close the renderer. */
export async function flushUiStore(): Promise<void> {
  flushDebouncedUiWrites();
  await Promise.allSettled([...pendingWrites]);
  if (lastWriteError) { const error = lastWriteError; lastWriteError = undefined; throw error; }
}

export function writeUiValue(key: string, value: unknown, options?: WriteUiValueOptions): boolean {
  if (!canMutateUiStore()) { console.warn(`[ui-store] Rejected write for "${key}" while store state is "${storeState}"`); return false; }
  cancelDebouncedKey(key);
  (demoOverlay ? demoOverlay.kv : kvCache)[key] = options?.skipClone ? value : clone(value);
  notify(key, options?.notifyGlobal ?? true);
  void commitPersistedKey(key, "set", value, activeStoreProfile(), true);
  return true;
}

/** Persist `key` and resolve `true` ONLY after native `uiStoreSetKv` (or local backup) commits. */
export function writeUiValueDurable(key: string, value: unknown): Promise<boolean> {
  if (demoOverlay || !canMutateUiStore(isGlobalPrefKey(key))) return Promise.resolve(false);
  cancelDebouncedKey(key); kvCache[key] = clone(value); notify(key);
  return commitPersistedKey(key, "set", value, activeStoreProfile(), true).then((ok) => ok === true, () => false);
}

/** Remove `key` and resolve `true` ONLY after native `uiStoreRemoveKv` (or local backup) commits. */
export function removeUiValueDurable(key: string): Promise<boolean> {
  if (demoOverlay || !canMutateUiStore(isGlobalPrefKey(key))) return Promise.resolve(false);
  cancelDebouncedKey(key); delete kvCache[key]; notify(key);
  return commitPersistedKey(key, "remove", undefined, activeStoreProfile(), true).then((ok) => ok === true, () => false);
}

/** Serialize a multi-step telemetry consent transaction ahead of profile snapshot reloads and `flushUiStore`. */
export function runTelemetryTransaction<T>(fn: () => Promise<T>): Promise<T> {
  const originGen = generation;
  const prev = telemetryTransaction;
  const run = async (): Promise<T> => {
    if (prev) await prev.catch(() => {});
    const prevGen = activeTelemetryTxGen;
    activeTelemetryTxGen = originGen;
    try { return await fn(); } finally { activeTelemetryTxGen = prevGen; }
  };
  const tx = run();
  telemetryTransaction = tx;
  trackWrite(tx);
  const clear = () => { if (telemetryTransaction === tx) telemetryTransaction = undefined; };
  void tx.then(clear, clear);
  return tx;
}

/** Update or clear cached keys in-memory only (no disk write) and notify affected key listeners. */
export function patchUiCacheOnly(updates?: Record<string, unknown>, removals?: readonly string[], notifyKeys?: readonly string[]): void {
  if (demoOverlay) return;
  if (updates) { for (const [k, v] of Object.entries(updates)) { cancelDebouncedKey(k); kvCache[k] = clone(v); } }
  if (removals) { for (const k of removals) { cancelDebouncedKey(k); delete kvCache[k]; } }
  if (notifyKeys) { for (const k of notifyKeys) notify(k); }
}

export function hasNativeUiKvPersistence(): boolean { return typeof bridge()?.uiStoreSetKv === "function"; }

export function writeUiValueDebounced(key: string, value: unknown, delayMs = 250, options?: WriteUiValueOptions): boolean {
  if (!canMutateUiStore()) { console.warn(`[ui-store] Rejected debounced write for "${key}" while store state is "${storeState}"`); return false; }
  cancelDebouncedKey(key);
  (demoOverlay ? demoOverlay.kv : kvCache)[key] = options?.skipClone ? value : clone(value);
  notify(key, options?.notifyGlobal ?? true);
  ensureUnloadFlush();
  const ownerGeneration = generation;
  const ownerProfile = activeStoreProfile();
  const timer = setTimeout(() => { debouncedWrites.delete(key); commitPersistedKey(key, "set", value, ownerProfile, generation === ownerGeneration); }, delayMs);
  debouncedWrites.set(key, { op: "set", value, ownerGeneration, ownerProfile, timer });
  return true;
}

export function removeUiValue(key: string): boolean {
  if (!canMutateUiStore()) { console.warn(`[ui-store] Rejected remove for "${key}" while store state is "${storeState}"`); return false; }
  cancelDebouncedKey(key);
  delete (demoOverlay ? demoOverlay.kv : kvCache)[key];
  notify(key);
  commitPersistedKey(key, "remove", undefined, activeStoreProfile(), true);
  return true;
}

export function removeUiValueDebounced(key: string, delayMs = 250): boolean {
  if (!canMutateUiStore()) {
    console.warn(`[ui-store] Rejected debounced remove for "${key}" while store state is "${storeState}"`);
    return false;
  }
  cancelDebouncedKey(key);
  const store = demoOverlay ? demoOverlay.kv : kvCache;
  const existed = key in store;
  delete store[key];
  if (existed) notify(key);
  ensureUnloadFlush();
  const ownerGeneration = generation;
  const ownerProfile = activeStoreProfile();
  const timer = setTimeout(() => {
    debouncedWrites.delete(key);
    commitPersistedKey(key, "remove", undefined, ownerProfile, generation === ownerGeneration);
  }, delayMs);
  debouncedWrites.set(key, { op: "remove", ownerGeneration, ownerProfile, timer });
  return true;
}

export function uiStoreGeneration(): number {
  return generation;
}

export function subscribeUiStore(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Subscribe only to mutations affecting `key` (plus full store init/reload/reset). */
export function subscribeUiKey(key: string, listener: Listener): () => void {
  let set = keyListeners.get(key);
  if (!set) {
    set = new Set();
    keyListeners.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = keyListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) keyListeners.delete(key);
  };
}

export function __resetUiStoreForTests(
  seed: Record<string, unknown> = {},
  options: { initialized?: boolean; readable?: boolean } = {},
): void {
  debouncedWrites.forEach((entry) => clearTimeout(entry.timer));
  debouncedWrites.clear();
  pendingWrites.clear();
  telemetryWrite = undefined;
  telemetryTransaction = undefined;
  activeTelemetryTxGen = null;
  lastWriteError = undefined;
  kvCache = clone(seed);
  initialized = options.initialized ?? true;
  storeReadable = options.readable ?? initialized;
  storeState = !initialized ? "uninitialized" : storeReadable ? "ready" : "failed";
  profileAuthorityUnresolved = false;
  unresolvedMinGeneration = undefined;
  activeReconcileLock = null;
  syncLockMinGeneration();
  storeProfile = currentRuntimeProfile();
  storeProfileGeneration = currentRuntimeProfileGeneration();
  loadingProfile = undefined;
  loadingProfileGeneration = undefined;
  generation += 1;
  loadSeq += 1;
  initPromise = null;
  installGlobalUiStoreBridge();
  notify();
}

export async function recordUiTurnStats(stats: UiTurnStats): Promise<void> {
  if (demoOverlay) { demoOverlay.turnStats.push(clone(stats)); return; }
  await bridge()?.uiStoreRecordTurnStats?.(stats).catch(() => {});
}

export async function getUiTurnStats(sessionId: string | undefined, profile?: string): Promise<UiTurnStats[]> {
  if (!sessionId) return [];
  const cleanProfile = profile?.trim() || undefined;
  if (demoOverlay) {
    return clone(
      demoOverlay.turnStats.filter(
        (item) =>
          (item.sessionId === sessionId || item.gatewaySessionId === sessionId) &&
          (!cleanProfile || !item.profile || item.profile === cleanProfile),
      ),
    );
  }
  try {
    const input = cleanProfile ? { sessionId, profile: cleanProfile } : { sessionId };
    return await bridge()?.uiStoreGetTurnStats?.(input) ?? [];
  } catch {
    return [];
  }
}

export async function getUiTurnStatsWindow(input: UiTurnStatsWindowQuery = {}): Promise<UiTurnStats[]> {
  if (demoOverlay) {
    const rows = demoOverlay.turnStats.filter((item) => {
      const ts = item.createdAt ?? item.completedAt ?? item.startedAt ?? 0;
      return (typeof input.sinceMs !== "number" || ts >= input.sinceMs) && (typeof input.untilMs !== "number" || ts <= input.untilMs);
    });
    return clone(typeof input.limit === "number" && input.limit > 0 ? rows.slice(-input.limit) : rows);
  }
  try {
    const rows = await bridge()?.uiStoreGetTurnStatsWindow?.(input);
    if (!Array.isArray(rows)) throw new Error("Turn statistics unavailable");
    return rows;
  } catch (error) {
    // A missing page must abort the entire upload, never look like end-of-data.
    if (input.allProfiles) throw error;
    return [];
  }
}

export function recordUiEvent(input: Omit<UiEventInput, "id" | "ts"> & Partial<Pick<UiEventInput, "id" | "ts">>): void {
  if (demoOverlay) return;
  const event: UiEventInput = {
    id: input.id ?? `evt-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    ts: input.ts ?? Date.now(), eventName: input.eventName, sessionId: input.sessionId,
    source: input.source, props: input.props, appVersion: input.appVersion,
  };
  void bridge()?.uiStoreRecordEvent?.(event).catch(() => {});
}

export function stableTextHash(value: string | undefined): string | undefined {
  const text = (value ?? "").replace(/\s+/g, "").trim();
  if (!text) return undefined;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash.toString(16).padStart(8, "0");
}

function installGlobalUiStoreBridge(): void {
  (globalThis as any).__HERMES_UI_STORE__ = { get: readUiValue, set: writeUiValue, remove: removeUiValue, subscribe: subscribeUiStore };
}

subscribeRuntimeAuthorityChanges(() => { notify(); });
installGlobalUiStoreBridge();
