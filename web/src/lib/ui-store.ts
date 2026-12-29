import type { HermesMessageMetadata } from "@hermes/protocol";

export interface UiStoreSnapshot {
  kv: Record<string, unknown>;
}

export interface UiTurnStats {
  id: string;
  sessionId: string;
  gatewaySessionId?: string;
  clientMessageId?: string;
  backendMessageId?: number;
  turnIndex?: number;
  contentHash?: string;
  metadata?: HermesMessageMetadata;
  model?: string;
  provider?: string;
  startedAt?: number;
  firstTokenAt?: number;
  completedAt?: number;
  ttftMs?: number;
  durationMs?: number;
  tokensInput?: number;
  tokensOutput?: number;
  tokensTotal?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoningTokens?: number;
  contextUsed?: number;
  contextMax?: number;
  apiCalls?: number;
  costUsd?: number;
  costStatus?: string;
  finishReason?: string;
  status?: string;
  createdAt?: number;
}

export interface UiEventInput {
  id: string;
  ts: number;
  eventName: string;
  sessionId?: string;
  source?: string;
  props?: Record<string, unknown>;
  appVersion?: string;
}

type Listener = () => void;

const UI_STORE_BACKUP_KEY = "hermes_ui_backup";

const listeners = new Set<Listener>();
const keyListeners = new Map<string, Set<Listener>>();
/** 每次（重新）加载存储加一：切换档案后存储换成了新档案的那份，缓存了旧内容的模块据此重读。 */
let generation = 0;
/** 每次发起 init/reload 单调递增，用于丢弃晚于新切档到达的过期 uiStoreSnapshot（P0-3）。 */
let loadSeq = 0;
let storeProfile: string | undefined;
let kvCache: Record<string, unknown> = {};
let initialized = false;
let storeReadable = false;
let initPromise: Promise<void> | null = null;

export interface LoadUiStoreOptions {
  /** 期望写入的档案名；若 snapshot 返回时运行时已切至其他档案则丢弃。 */
  expectedProfile?: string;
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
let unloadFlushInstalled = false;

function notify(key?: string): void {
  listeners.forEach((listener) => listener());
  if (key !== undefined) {
    keyListeners.get(key)?.forEach((listener) => listener());
    return;
  }
  keyListeners.forEach((set) => {
    set.forEach((listener) => listener());
  });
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

function persistLocalStorageBackup(): void {
  if (typeof bridge()?.uiStoreSetKv === "function") return;
  try {
    localStorage.setItem(UI_STORE_BACKUP_KEY, JSON.stringify(kvCache));
  } catch {
    // localStorage full or unavailable — silently skip
  }
}

function currentRuntimeProfile(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const name = window.__HERMES_RUNTIME__?.currentProfile?.trim();
  return name || undefined;
}

function activeStoreProfile(): string | undefined {
  return storeProfile ?? currentRuntimeProfile();
}

function commitPersistedKey(
  key: string,
  op: "set" | "remove",
  value?: unknown,
  ownerProfile?: string,
  isCurrentGeneration = true,
): void {
  const native = bridge();
  if (op === "set" && typeof native?.uiStoreSetKv === "function") {
    const payload = ownerProfile ? { key, value, profile: ownerProfile } : { key, value };
    trackWrite(native.uiStoreSetKv(payload));
    return;
  }
  if (op === "remove" && typeof native?.uiStoreRemoveKv === "function") {
    const payload = ownerProfile ? { key, profile: ownerProfile } : { key };
    trackWrite(native.uiStoreRemoveKv(payload));
    return;
  }
  if (isCurrentGeneration) {
    persistLocalStorageBackup();
  }
}

function cancelDebouncedKey(key: string): void {
  const existing = debouncedWrites.get(key);
  if (!existing) return;
  clearTimeout(existing.timer);
  debouncedWrites.delete(key);
}

/** Flush any pending debounced UI store writes immediately (used on blur/send/unload/flushUiStore). */
export function flushDebouncedUiWrites(): void {
  if (debouncedWrites.size === 0) return;
  const entries = Array.from(debouncedWrites.entries());
  debouncedWrites.clear();
  for (const [key, entry] of entries) {
    clearTimeout(entry.timer);
    commitPersistedKey(
      key,
      entry.op,
      entry.value,
      entry.ownerProfile,
      entry.ownerGeneration === generation,
    );
  }
}

function ensureUnloadFlush(): void {
  if (unloadFlushInstalled || typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return;
  }
  unloadFlushInstalled = true;
  window.addEventListener("pagehide", flushDebouncedUiWrites);
  window.addEventListener("beforeunload", flushDebouncedUiWrites);
}

export async function initUiStore(options?: LoadUiStoreOptions): Promise<void> {
  if (!options && initialized) return;
  if (!options && initPromise) return initPromise;
  const seq = ++loadSeq;
  const expectedProfile = options?.expectedProfile?.trim() || currentRuntimeProfile();
  const isSuperseded = () => {
    if (seq !== loadSeq) return true;
    if (options?.isStale?.()) return true;
    const liveProfile = currentRuntimeProfile();
    if (expectedProfile && liveProfile && liveProfile !== expectedProfile) return true;
    return false;
  };
  let run: Promise<void> | null = null;
  run = (async () => {
    let nextKv: Record<string, unknown> = {};
    let readable = false;
    try {
      const native = bridge();
      if (typeof native?.uiStoreSnapshot === "function") {
        const snapshot = await native.uiStoreSnapshot();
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
            }
          }
        } catch {
          // Corrupted or unreadable backup — keep fail-closed readable=false.
          nextKv = {};
          readable = false;
        }
      }
    } catch {
      nextKv = {};
      readable = false;
    }
    if (isSuperseded()) {
      if (initPromise === run) {
        initPromise = null;
      }
      return;
    }
    if (options?.kvOverrides) {
      nextKv = { ...nextKv, ...clone(options.kvOverrides) };
    }
    kvCache = nextKv;
    storeReadable = readable;
    initialized = true;
    storeProfile = expectedProfile ?? currentRuntimeProfile();
    generation += 1;
    installGlobalUiStoreBridge();
    notify();
  })();
  initPromise = run;
  return run;
}

export async function reloadUiStore(options?: LoadUiStoreOptions): Promise<void> {
  // Flush any pending debounced writes under their captured originating profile
  // before wiping/reloading `kvCache` for the newly active profile (#2).
  flushDebouncedUiWrites();
  initPromise = null;
  initialized = false;
  storeReadable = false;
  await initUiStore(options);
}

/** Whether the UI store finished loading cleanly from disk/storage (false before init or after read error). */
export function isUiStoreReady(): boolean {
  return initialized && storeReadable;
}

export function readUiValue<T>(key: string, fallback: T): T {
  const value = kvCache[key];
  return value === undefined ? fallback : clone(value as T);
}

/**
 * 只读地拿到存着的那份原值，不拷贝。每次写入都会换成新对象，所以引用没变就是内容没变，
 * 给高频读取的模块做缓存用（见 session-map）。拿到的对象不能改；要改用 readUiValue。
 */
export function peekUiValue(key: string): unknown {
  return kvCache[key];
}

const pendingWrites = new Set<Promise<unknown>>();
let lastWriteError: unknown;
function trackWrite(promise: Promise<unknown> | undefined): void {
  if (!promise) return;
  pendingWrites.add(promise);
  void promise.catch((error) => { lastWriteError = error; }).finally(() => pendingWrites.delete(promise));
}

/** Await the native persistence barrier before an update can close the renderer. */
export async function flushUiStore(): Promise<void> {
  flushDebouncedUiWrites();
  await Promise.allSettled([...pendingWrites]);
  if (lastWriteError) {
    const error = lastWriteError;
    lastWriteError = undefined;
    throw error;
  }
}

export function writeUiValue(key: string, value: unknown): void {
  cancelDebouncedKey(key);
  kvCache[key] = clone(value);
  notify(key);
  commitPersistedKey(key, "set", value, activeStoreProfile(), true);
}

export function writeUiValueDebounced(key: string, value: unknown, delayMs = 250): void {
  cancelDebouncedKey(key);
  kvCache[key] = clone(value);
  notify(key);
  ensureUnloadFlush();
  const ownerGeneration = generation;
  const ownerProfile = activeStoreProfile();
  const timer = setTimeout(() => {
    debouncedWrites.delete(key);
    commitPersistedKey(key, "set", value, ownerProfile, generation === ownerGeneration);
  }, delayMs);
  debouncedWrites.set(key, { op: "set", value, ownerGeneration, ownerProfile, timer });
}

export function removeUiValue(key: string): void {
  cancelDebouncedKey(key);
  delete kvCache[key];
  notify(key);
  commitPersistedKey(key, "remove", undefined, activeStoreProfile(), true);
}

export function removeUiValueDebounced(key: string, delayMs = 250): void {
  cancelDebouncedKey(key);
  const existed = key in kvCache;
  delete kvCache[key];
  if (existed) notify(key);
  ensureUnloadFlush();
  const ownerGeneration = generation;
  const ownerProfile = activeStoreProfile();
  const timer = setTimeout(() => {
    debouncedWrites.delete(key);
    commitPersistedKey(key, "remove", undefined, ownerProfile, generation === ownerGeneration);
  }, delayMs);
  debouncedWrites.set(key, { op: "remove", ownerGeneration, ownerProfile, timer });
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
  lastWriteError = undefined;
  kvCache = clone(seed);
  initialized = options.initialized ?? true;
  storeReadable = options.readable ?? initialized;
  storeProfile = currentRuntimeProfile();
  generation += 1;
  loadSeq += 1;
  initPromise = null;
  installGlobalUiStoreBridge();
  notify();
}

export async function recordUiTurnStats(stats: UiTurnStats): Promise<void> {
  await bridge()?.uiStoreRecordTurnStats?.(stats).catch(() => {});
}

export async function getUiTurnStats(sessionId: string | undefined): Promise<UiTurnStats[]> {
  if (!sessionId) return [];
  try {
    return await bridge()?.uiStoreGetTurnStats?.({ sessionId }) ?? [];
  } catch {
    return [];
  }
}

export async function getUiTurnStatsWindow(input: { sinceMs?: number; limit?: number } = {}): Promise<UiTurnStats[]> {
  try {
    return await bridge()?.uiStoreGetTurnStatsWindow?.(input) ?? [];
  } catch {
    return [];
  }
}

export function recordUiEvent(
  input: Omit<UiEventInput, "id" | "ts"> & Partial<Pick<UiEventInput, "id" | "ts">>,
): void {
  const event: UiEventInput = {
    id: input.id ?? `evt-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    ts: input.ts ?? Date.now(),
    eventName: input.eventName,
    sessionId: input.sessionId,
    source: input.source,
    props: input.props,
    appVersion: input.appVersion,
  };
  void bridge()?.uiStoreRecordEvent?.(event).catch(() => {});
}

export function stableTextHash(value: string | undefined): string | undefined {
  const text = (value ?? "").replace(/\s+/g, "").trim();
  if (!text) return undefined;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function installGlobalUiStoreBridge(): void {
  (globalThis as any).__HERMES_UI_STORE__ = {
    get: readUiValue,
    set: writeUiValue,
    remove: removeUiValue,
    subscribe: subscribeUiStore,
  };
}

installGlobalUiStoreBridge();
