import { atom, getDefaultStore } from "jotai";

/** Opaque, monotonic per-archive handle. */
export type ArchiveUndoHandle = number;

export interface ArchiveUndoEntry {
  handle: ArchiveUndoHandle;
  sessionId: string;
  title: string;
  profile?: string;
  wasPinned?: boolean;
  previousFolderId?: string | null;
  archivedAt: number;
}

export const ARCHIVE_UNDO_TTL_MS = 8_000;
const MAX_TRACKED_ARCHIVES = 10;

export const archiveUndoEntriesAtom = atom<ArchiveUndoEntry[]>([]);
export const activeArchiveUndoAtom = atom<ArchiveUndoEntry | null>(
  (get) => get(archiveUndoEntriesAtom)[0] ?? null,
);
export const archiveUndoPendingAtom = atom<boolean>(
  (get) => get(archiveUndoEntriesAtom).length > 0,
);
export const archiveUndoInFlightAtom = atom<ArchiveUndoHandle | null>(null);
export const archiveUndoErrorAtom = atom<string>("");

let entries: ArchiveUndoEntry[] = [];
let nextHandle = 0;
let undoInFlight: ArchiveUndoEntry | undefined;

function publish(): void {
  const store = getDefaultStore();
  store.set(archiveUndoEntriesAtom, entries);
}

function sameOwner(a?: string, b?: string): boolean {
  return (a?.trim() || "default") === (b?.trim() || "default");
}

/** Record an archived session so the toast and ⌘Z / Ctrl+Z can restore it. */
export function rememberArchivedSession(
  entry: Omit<ArchiveUndoEntry, "handle" | "archivedAt"> & { archivedAt?: number },
): ArchiveUndoHandle {
  const cleanId = entry.sessionId.trim();
  if (!cleanId) return 0;

  forgetArchivedSession(cleanId, entry.profile);

  const handle = ++nextHandle;
  const record: ArchiveUndoEntry = {
    handle,
    sessionId: cleanId,
    title: entry.title.trim() || `对话 ${cleanId.slice(0, 8)}`,
    profile: entry.profile?.trim() || undefined,
    wasPinned: Boolean(entry.wasPinned),
    previousFolderId: entry.previousFolderId?.trim() || null,
    archivedAt: entry.archivedAt ?? Date.now(),
  };
  entries = [record, ...entries].slice(0, MAX_TRACKED_ARCHIVES);
  getDefaultStore().set(archiveUndoErrorAtom, "");
  publish();
  return handle;
}

/** Drop a tracked session (e.g. restored via another path). */
export function forgetArchivedSession(sessionId: string, profile?: string): void {
  const cleanId = sessionId.trim();
  if (!cleanId) return;
  const next = entries.filter((item) => {
    if (item.sessionId !== cleanId) return true;
    if (profile !== undefined) return !sameOwner(item.profile, profile);
    return false;
  });
  if (next.length !== entries.length) {
    entries = next;
    publish();
  }
}

/** Dismiss a specific toast handle (timeout or manual close). */
export function dismissArchiveUndo(handle: ArchiveUndoHandle): void {
  const next = entries.filter((item) => item.handle !== handle);
  if (next.length !== entries.length) {
    entries = next;
    if (entries.length === 0) getDefaultStore().set(archiveUndoErrorAtom, "");
    publish();
  }
}

export type ArchiveRestore = (entry: ArchiveUndoEntry) => unknown | Promise<unknown>;

/**
 * Restore `handle` through `restore` (single-flight locked so clicking the toast
 * and pressing ⌘Z cannot double-fire). Failed restores keep the entry retryable.
 */
export async function undoArchiveEntry(
  handle: ArchiveUndoHandle,
  restore: ArchiveRestore,
): Promise<boolean> {
  if (undoInFlight) return false;
  const entry = entries.find((item) => item.handle === handle);
  if (!entry) return false;

  const store = getDefaultStore();
  undoInFlight = entry;
  store.set(archiveUndoInFlightAtom, handle);
  store.set(archiveUndoErrorAtom, "");

  try {
    const result = await restore(entry);
    if (undoInFlight !== entry || result === false) {
      return false;
    }
    dismissArchiveUndo(entry.handle);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || "撤销归档失败");
    store.set(archiveUndoErrorAtom, message);
    return false;
  } finally {
    if (undoInFlight === entry) {
      undoInFlight = undefined;
      store.set(archiveUndoInFlightAtom, null);
    }
  }
}

/** Restore the newest tracked archived session. Returns false when nothing is pending. */
export function undoLastArchive(restore: ArchiveRestore): boolean {
  const latest = entries[0];
  if (!latest) return false;
  void undoArchiveEntry(latest.handle, restore);
  return true;
}

export function resetArchiveUndoHistory(): void {
  entries = [];
  undoInFlight = undefined;
  const store = getDefaultStore();
  store.set(archiveUndoInFlightAtom, null);
  store.set(archiveUndoErrorAtom, "");
  publish();
}

export interface ArchiveUndoKeyEvent {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  target?: EventTarget | null;
}

/** True when `node` is an editable input/textarea/contenteditable or inside a modal dialog. */
export function isEditableOrModalTarget(node: EventTarget | null | undefined): boolean {
  if (!node || typeof node !== "object") return false;
  const el = node as Partial<HTMLElement>;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === "function") {
    const editableAttr = el.getAttribute("contenteditable");
    if (editableAttr === "" || editableAttr === "true" || editableAttr === "plaintext-only") {
      return true;
    }
    if (el.getAttribute("role") === "textbox") return true;
  }
  if (typeof el.closest === "function") {
    if (el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [aria-modal="true"]')) {
      return true;
    }
  }
  return false;
}

/**
 * True when pressing ⌘Z (macOS) or Ctrl+Z (Windows/Linux) should undo the latest archive:
 * never steals native text undo when focus is inside an input, textarea, contenteditable,
 * modal dialog, or IME composition.
 */
export function shouldTriggerArchiveUndoShortcut(
  event: ArchiveUndoKeyEvent,
  activeElement: Element | null = typeof document !== "undefined" ? document.activeElement : null,
): boolean {
  if (event.isComposing || event.keyCode === 229 || event.key === "Process") return false;
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== "z") return false;
  if (isEditableOrModalTarget(event.target)) return false;
  if (isEditableOrModalTarget(activeElement)) return false;
  return true;
}
