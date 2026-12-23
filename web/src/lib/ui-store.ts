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
/** 每次（重新）加载存储加一：切换档案后存储换成了新档案的那份，缓存了旧内容的模块据此重读。 */
let generation = 0;
let kvCache: Record<string, unknown> = {};
let initialized = false;
let initPromise: Promise<void> | null = null;

function notify(): void {
  listeners.forEach((listener) => listener());
}

function bridge() {
  return typeof window === "undefined" ? undefined : window.hermesDesktop;
}

function clone<T>(value: T): T {
  if (value === undefined || value === null) return value;
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

export async function initUiStore(): Promise<void> {
  if (initialized) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const snapshot = await bridge()?.uiStoreSnapshot?.();
      kvCache = snapshot?.kv ?? {};

      // Web mode: native bridge unavailable, load from localStorage backup
      if (!bridge() && Object.keys(kvCache).length === 0) {
        try {
          const backup = localStorage.getItem(UI_STORE_BACKUP_KEY);
          if (backup) {
            const parsed = JSON.parse(backup);
            if (typeof parsed === "object" && parsed !== null) {
              kvCache = parsed as Record<string, unknown>;
            }
          }
        } catch {
          // Corrupted or missing backup — ignore
        }
      }
    } catch {
      kvCache = {};
    } finally {
      initialized = true;
      generation += 1;
      installGlobalUiStoreBridge();
      notify();
    }
  })();
  return initPromise;
}

export async function reloadUiStore(): Promise<void> {
  initPromise = null;
  initialized = false;
  await initUiStore();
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
  await Promise.allSettled([...pendingWrites]);
  if (lastWriteError) {
    const error = lastWriteError;
    lastWriteError = undefined;
    throw error;
  }
}

export function writeUiValue(key: string, value: unknown): void {
  kvCache[key] = clone(value);
  notify();
  trackWrite(bridge()?.uiStoreSetKv?.({ key, value }));
  // localStorage fallback for web mode (no native bridge)
  if (!bridge()) {
    try {
      localStorage.setItem(UI_STORE_BACKUP_KEY, JSON.stringify(kvCache));
    } catch {
      // localStorage full or unavailable — silently skip
    }
  }
}

export function removeUiValue(key: string): void {
  delete kvCache[key];
  notify();
  trackWrite(bridge()?.uiStoreRemoveKv?.({ key }));
  if (!bridge()) {
    try {
      localStorage.setItem(UI_STORE_BACKUP_KEY, JSON.stringify(kvCache));
    } catch {
      // localStorage full or unavailable — silently skip
    }
  }
}

export function uiStoreGeneration(): number {
  return generation;
}

export function subscribeUiStore(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function __resetUiStoreForTests(seed: Record<string, unknown> = {}): void {
  pendingWrites.clear();
  lastWriteError = undefined;
  kvCache = clone(seed);
  initialized = true;
  generation += 1;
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
