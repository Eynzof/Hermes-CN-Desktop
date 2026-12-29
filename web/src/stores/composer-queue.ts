import { useSyncExternalStore } from "react";
import type { ComposerAttachment, ComposerSubmitPayload } from "@/components/chat/composer-types";

// Per-session send queue. When the agent is busy, composer submissions are
// parked here and drained (automatically on turn-settle, or manually) when it
// frees up. Pure client state, persisted to localStorage; no backend.

export interface QueuedPromptEntry extends ComposerSubmitPayload {
  id: string;
  queuedAt: number;
  /** Conversation owner profile captured at enqueue time (guards against equal-ID cross-profile drain). */
  ownerProfile?: string;
  /** Authoritative RouteView token rendered in Composer at enqueue time (H192). */
  routeToken?: string;
  /** Model label displayed at enqueue time for drift notices. */
  routeModel?: string;
  /** Canonical provider ID displayed at enqueue time. */
  routeProvider?: string;
}

export type QueueState = Record<string, QueuedPromptEntry[]>;

const STORAGE_KEY = "hermes.desktop.composerQueue.v1";
const EMPTY: readonly QueuedPromptEntry[] = [];

function cleanScopePart(value: string | null | undefined, fallback: string): string {
  const text = (value ?? "").trim();
  return encodeURIComponent(text || fallback);
}

/**
 * Build an owner- and connection-scoped queue key so equal persistent session
 * IDs in different profiles (or different remote targets) never alias or
 * auto-drain across owners. Legacy unscoped v1 keys remain isolated and will
 * never be matched or auto-dispatched under a v2 scoped key.
 */
export function composerQueueStorageKey(
  sessionId: string | null | undefined,
  ownerProfile?: string | null,
): string | null {
  const id = (sessionId ?? "").trim();
  if (!id) return null;
  const rt = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  const mode = cleanScopePart(rt?.connectionMode, "managed");
  const baseUrl = cleanScopePart(rt?.dashboardApiBaseUrl ?? rt?.apiBaseUrl, "relative");
  const profile = cleanScopePart(ownerProfile, "default");
  return `v2:${mode}:${baseUrl}:${profile}:${encodeURIComponent(id)}`;
}

// ---- Pure reducers (unit-tested) -------------------------------------------

export function entriesFor(
  state: QueueState,
  key: string | null | undefined,
): QueuedPromptEntry[] {
  return (key && state[key]) || (EMPTY as QueuedPromptEntry[]);
}

export function enqueue(state: QueueState, key: string, entry: QueuedPromptEntry): QueueState {
  return { ...state, [key]: [...(state[key] ?? []), entry] };
}

export function removeEntry(state: QueueState, key: string, id: string): QueueState {
  const queue = state[key];
  if (!queue) return state;
  const next = queue.filter((entry) => entry.id !== id);
  if (next.length === queue.length) return state;
  if (next.length === 0) {
    const { [key]: _drop, ...rest } = state;
    return rest;
  }
  return { ...state, [key]: next };
}

export function updateEntry(
  state: QueueState,
  key: string,
  id: string,
  patch: Partial<Pick<QueuedPromptEntry, "text" | "attachments">>,
): QueueState {
  const queue = state[key];
  if (!queue) return state;
  return {
    ...state,
    [key]: queue.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
  };
}

export interface QueuedRouteBinding {
  token?: string;
  model?: string;
  provider?: string;
}

/**
 * Rebind all pending queued prompts in a session to a newly selected route
 * (explicit model switch in this Composer, or user confirming external drift).
 */
export function rebindEntriesRoute(
  state: QueueState,
  key: string,
  route: QueuedRouteBinding,
): QueueState {
  const queue = state[key];
  if (!queue || queue.length === 0) return state;
  const nextToken = route.token?.trim() || undefined;
  const nextModel = route.model?.trim() || undefined;
  const nextProvider = route.provider?.trim() || undefined;
  return {
    ...state,
    [key]: queue.map((entry) => ({
      ...entry,
      routeToken: nextToken,
      ...(nextModel ? { routeModel: nextModel } : {}),
      ...(nextProvider !== undefined ? { routeProvider: nextProvider } : {}),
    })),
  };
}

export interface AutoDrainSettleInput {
  isBusy: boolean;
  wasBusy: boolean;
  queueLength: number;
  userInterrupted: boolean;
  completedNormally: boolean;
}

/**
 * Decide whether to auto-send the next queued prompt now. Only fires on a
 * busy→idle transition, never when an explicit Stop just interrupted the turn
 * (that suppresses exactly one drain), and only when something is queued.
 */
export function shouldAutoDrainOnSettle(params: AutoDrainSettleInput): boolean {
  if (params.isBusy || !params.wasBusy) return false;
  if (params.userInterrupted || !params.completedNormally) return false;
  return params.queueLength > 0;
}

/**
 * 回复进行中能不能「立即发送」（Core session.redirect）：只接受纯文字。
 * 附件需要单独一次模型调用，斜杠指令走的是 command.dispatch，这两类仍然
 * 排队，等这次回复结束后发送。
 */
export function canSteerQueuedEntry(entry: Pick<QueuedPromptEntry, "text" | "attachments">): boolean {
  const text = entry.text.trim();
  if (!text || entry.attachments.length > 0) return false;
  return !text.startsWith("/");
}

// ---- Persistence -----------------------------------------------------------

/** Strip transient (non-serializable) attachment fields before persisting. */
function attachmentForStorage(attachment: ComposerAttachment): ComposerAttachment {
  const { file: _file, previewUrl: _previewUrl, ...rest } = attachment;
  return rest;
}

export function serializeQueue(state: QueueState): string {
  const cleaned: QueueState = {};
  for (const [key, entries] of Object.entries(state)) {
    cleaned[key] = entries.map((entry) => ({
      ...entry,
      attachments: entry.attachments.map(attachmentForStorage),
    }));
  }
  return JSON.stringify(cleaned);
}

function isQueuedEntry(value: unknown): value is QueuedPromptEntry {
  if (!value || typeof value !== "object") return false;
  const e = value as Partial<QueuedPromptEntry>;
  return (
    typeof e.id === "string" &&
    typeof e.text === "string" &&
    typeof e.queuedAt === "number" &&
    Array.isArray(e.attachments)
  );
}

/** Drop attachments that can't survive a reload (browser File objects lose
 *  their data); path-based and already-uploaded attachments keep working.
 *  Tolerates malformed elements (null / non-objects) without throwing. */
export function canPersistQueuedAttachment(a: ComposerAttachment): boolean {
  return Boolean(a) && typeof a === "object" && (
    (a.source === "path" && Boolean(a.path)) ||
    (a.source === "uploaded" && Boolean(a.uploadedPath))
  );
}

function sanitizeAttachments(attachments: ComposerAttachment[]): ComposerAttachment[] {
  return attachments.filter(canPersistQueuedAttachment);
}

/**
 * Check whether any queued entry has attachments that cannot survive a page
 * refresh (browser File / blob URLs). Callers can use this to warn the user
 * before unload — see the `beforeunload` listener in this module.
 */
export function hasNonSerializableAttachments(state: QueueState): boolean {
  for (const entries of Object.values(state)) {
    for (const entry of entries) {
      for (const att of entry.attachments) {
        if (att && typeof att === "object" && !canPersistQueuedAttachment(att)) {
          return true;
        }
      }
    }
  }
  return false;
}

export function deserializeQueue(raw: string | null): QueueState {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    // Persisted state outlives the code that wrote it: it survives app updates
    // and reinstalls — only deleting app data clears it. A single malformed
    // entry (e.g. a `text` that deserializes to an object) would otherwise be
    // restored verbatim, render as "[object Object]" under the composer, and
    // wedge send/drain until the user wipes app data — the disaster reported in
    // issue #224's comments. Validate every entry and drop anything malformed
    // instead of trusting the persisted shape.
    const clean: QueueState = {};
    for (const [key, entries] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(entries)) continue;
      const valid = entries
        .filter(isQueuedEntry)
        .map((entry) => ({ ...entry, attachments: sanitizeAttachments(entry.attachments) }));
      if (valid.length > 0) clean[key] = valid;
    }
    return clean;
  } catch {
    return {};
  }
}

// ---- Live store (useSyncExternalStore) -------------------------------------

function readStorage(): QueueState {
  if (typeof window === "undefined") return {};
  try {
    return deserializeQueue(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return {};
  }
}

let liveState: QueueState = readStorage();
let idCounter = 0;
const listeners = new Set<() => void>();

function commit(next: QueueState) {
  liveState = next;
  if (typeof window !== "undefined") {
    try {
      if (Object.keys(next).length === 0) window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, serializeQueue(next));
    } catch {
      // best-effort; queue still works in-memory
    }
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): QueueState {
  return liveState;
}

export function hasNonSerializableQueuedAttachments(): boolean {
  return hasNonSerializableAttachments(liveState);
}

// Warn before page refresh when queued prompts have non-serializable
// attachments (browser File objects / blob URLs that would be lost).
function installBeforeUnloadWarning() {
  if (typeof window === "undefined") return;
  const handler = (event: BeforeUnloadEvent) => {
    if (hasNonSerializableQueuedAttachments()) {
      event.preventDefault();
      event.returnValue = "暂存的附件可能会丢失";
    }
  };
  window.addEventListener("beforeunload", handler);
}
installBeforeUnloadWarning();

export function enqueueQueuedPrompt(
  key: string | null | undefined,
  input: ComposerSubmitPayload & {
    ownerProfile?: string;
    routeToken?: string;
    routeModel?: string;
    routeProvider?: string;
  },
  now: number,
): QueuedPromptEntry | null {
  if (!key) return null;
  if (!input.text.trim() && input.attachments.length === 0) return null;
  const entry: QueuedPromptEntry = {
    id: `queued-${now}-${(idCounter += 1)}`,
    ...input,
    queuedAt: now,
  };
  commit(enqueue(liveState, key, entry));
  return entry;
}

export function rebindQueuedPromptsRoute(
  key: string | null | undefined,
  route: QueuedRouteBinding,
): void {
  if (!key) return;
  commit(rebindEntriesRoute(liveState, key, route));
}

export function removeQueuedPrompt(key: string | null | undefined, id: string): void {
  if (!key) return;
  commit(removeEntry(liveState, key, id));
}

export function updateQueuedPrompt(
  key: string | null | undefined,
  id: string,
  patch: Partial<Pick<QueuedPromptEntry, "text" | "attachments">>,
): void {
  if (!key) return;
  commit(updateEntry(liveState, key, id, patch));
}

export function findQueuedPrompt(
  key: string | null | undefined,
  id: string | null | undefined,
): QueuedPromptEntry | undefined {
  if (!key || !id) return undefined;
  return entriesFor(liveState, key).find((entry) => entry.id === id);
}

export function findQueuedPromptById(id: string | null | undefined): QueuedPromptEntry | undefined {
  if (!id) return undefined;
  for (const entries of Object.values(liveState)) {
    const found = entries.find((entry) => entry.id === id);
    if (found) return found;
  }
  return undefined;
}

/** Subscribe a component to the queued entries for one session. */
export function useQueuedPrompts(key: string | null | undefined): QueuedPromptEntry[] {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return entriesFor(snapshot, key);
}
