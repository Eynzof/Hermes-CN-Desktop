import { atom, getDefaultStore } from "jotai";
import { clampGalleryIndex, type PreviewItem } from "../model";

export interface PreviewModalSlot {
  items: readonly PreviewItem[];
  activeIndex: number;
  originKey?: string;
  returnFocusEl?: HTMLElement | null;
  openSeq: number;
  ownedBlobUrls: readonly string[];
}

export interface PreviewRailSlot {
  item: PreviewItem;
  openedAt: number;
}

export interface OpenPreviewModalInput {
  items: readonly PreviewItem[];
  activeIndex?: number;
  originKey?: string;
  returnFocusEl?: HTMLElement | null;
  ownedBlobUrls?: readonly string[];
}

export interface SyncPreviewModalItemsInput {
  originKey: string;
  items: readonly PreviewItem[];
  /** Close immediately if the previously active item is no longer in `items` (default true). */
  closeIfActiveMissing?: boolean;
}

type JotaiStoreLike = ReturnType<typeof getDefaultStore>;

let nextModalSeq = 1;

function revokeBlobUrls(urls: readonly string[] | undefined): void {
  if (!urls?.length || typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") {
    return;
  }
  for (const url of urls) {
    if (url.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked or invalid object URLs.
      }
    }
  }
}

/** Global full-window modal slot (independent from per-session side rail slots). */
export const previewModalSlotAtom = atom<PreviewModalSlot | null>(null);

/** Per-session right-rail preview slot map (reserved for Phase 2; never overwritten by modal actions). */
export const previewRailSlotBySessionAtom = atom<Record<string, PreviewRailSlot | null>>({});

export const previewModalOpenAtom = atom((get) => get(previewModalSlotAtom) !== null);

export const activePreviewModalItemAtom = atom<PreviewItem | null>((get) => {
  const slot = get(previewModalSlotAtom);
  if (!slot || slot.items.length === 0) return null;
  return slot.items[clampGalleryIndex(slot.activeIndex, slot.items.length)] ?? null;
});

export const openPreviewModalAtom = atom(
  null,
  (get, set, input: OpenPreviewModalInput): number => {
    const prev = get(previewModalSlotAtom);
    if (!input.items.length) {
      if (prev) {
        revokeBlobUrls(prev.ownedBlobUrls);
        set(previewModalSlotAtom, null);
      }
      return 0;
    }

    const ownedBlobUrls = input.ownedBlobUrls ? [...input.ownedBlobUrls] : [];
    if (prev) {
      const preserved = new Set(ownedBlobUrls);
      revokeBlobUrls(prev.ownedBlobUrls.filter((url) => !preserved.has(url)));
    }

    const openSeq = nextModalSeq++;
    set(previewModalSlotAtom, {
      items: [...input.items],
      activeIndex: clampGalleryIndex(input.activeIndex ?? 0, input.items.length),
      originKey: input.originKey,
      returnFocusEl: input.returnFocusEl ?? null,
      openSeq,
      ownedBlobUrls,
    });
    return openSeq;
  },
);

export const closePreviewModalAtom = atom(
  null,
  (get, set, guard?: { originKey?: string; openSeq?: number } | string): void => {
    const current = get(previewModalSlotAtom);
    if (!current) return;
    if (typeof guard === "string") {
      if (current.originKey !== guard) return;
    } else if (guard) {
      if (guard.originKey !== undefined && current.originKey !== guard.originKey) return;
      if (guard.openSeq !== undefined && current.openSeq !== guard.openSeq) return;
    }
    revokeBlobUrls(current.ownedBlobUrls);
    set(previewModalSlotAtom, null);
  },
);

export const setPreviewModalIndexAtom = atom(
  null,
  (get, set, nextIndex: number): void => {
    const current = get(previewModalSlotAtom);
    if (!current || current.items.length === 0) return;
    const len = current.items.length;
    const normalized = ((Math.trunc(nextIndex) % len) + len) % len;
    if (normalized === current.activeIndex) return;
    set(previewModalSlotAtom, {
      ...current,
      activeIndex: normalized,
    });
  },
);

export const syncPreviewModalItemsAtom = atom(
  null,
  (get, set, input: SyncPreviewModalItemsInput): void => {
    const current = get(previewModalSlotAtom);
    if (!current || current.originKey !== input.originKey) return;
    if (input.items.length === 0) {
      revokeBlobUrls(current.ownedBlobUrls);
      set(previewModalSlotAtom, null);
      return;
    }

    const activeItem = current.items[clampGalleryIndex(current.activeIndex, current.items.length)];
    const nextIndex = activeItem ? input.items.findIndex((entry) => entry.id === activeItem.id) : -1;
    if (nextIndex < 0 && (input.closeIfActiveMissing ?? true)) {
      revokeBlobUrls(current.ownedBlobUrls);
      set(previewModalSlotAtom, null);
      return;
    }

    set(previewModalSlotAtom, {
      ...current,
      items: [...input.items],
      activeIndex: nextIndex >= 0 ? nextIndex : clampGalleryIndex(current.activeIndex, input.items.length),
    });
  },
);

export const registerModalOwnedBlobUrlAtom = atom(
  null,
  (get, set, payload: { openSeq: number; url: string }): void => {
    if (!payload.url.startsWith("blob:")) return;
    const current = get(previewModalSlotAtom);
    if (!current || current.openSeq !== payload.openSeq) {
      revokeBlobUrls([payload.url]);
      return;
    }
    if (current.ownedBlobUrls.includes(payload.url)) return;
    set(previewModalSlotAtom, {
      ...current,
      ownedBlobUrls: [...current.ownedBlobUrls, payload.url],
    });
  },
);

export const openPreviewRailItemAtom = atom(
  null,
  (get, set, payload: { sessionId: string; item: PreviewItem }): void => {
    const key = payload.sessionId.trim();
    if (!key) return;
    const current = get(previewRailSlotBySessionAtom);
    set(previewRailSlotBySessionAtom, {
      ...current,
      [key]: { item: payload.item, openedAt: Date.now() },
    });
  },
);

export const closePreviewRailItemAtom = atom(
  null,
  (get, set, sessionId: string): void => {
    const key = sessionId.trim();
    if (!key) return;
    const current = get(previewRailSlotBySessionAtom);
    if (!(key in current)) return;
    const next = { ...current };
    delete next[key];
    set(previewRailSlotBySessionAtom, next);
  },
);

export function openPreviewModal(
  input: OpenPreviewModalInput,
  store: JotaiStoreLike = getDefaultStore(),
): number {
  return store.set(openPreviewModalAtom, input);
}

export function closePreviewModal(
  guard?: { originKey?: string; openSeq?: number } | string,
  store: JotaiStoreLike = getDefaultStore(),
): void {
  store.set(closePreviewModalAtom, guard);
}

export function setPreviewModalIndex(
  nextIndex: number,
  store: JotaiStoreLike = getDefaultStore(),
): void {
  store.set(setPreviewModalIndexAtom, nextIndex);
}

export function syncPreviewModalItems(
  input: SyncPreviewModalItemsInput,
  store: JotaiStoreLike = getDefaultStore(),
): void {
  store.set(syncPreviewModalItemsAtom, input);
}

export function registerModalOwnedBlobUrl(
  openSeq: number,
  url: string,
  store: JotaiStoreLike = getDefaultStore(),
): void {
  store.set(registerModalOwnedBlobUrlAtom, { openSeq, url });
}

export function openPreviewRailItem(
  sessionId: string,
  item: PreviewItem,
  store: JotaiStoreLike = getDefaultStore(),
): void {
  store.set(openPreviewRailItemAtom, { sessionId, item });
}

export function closePreviewRailItem(
  sessionId: string,
  store: JotaiStoreLike = getDefaultStore(),
): void {
  store.set(closePreviewRailItemAtom, sessionId);
}

export function resetPreviewSlotsForTests(store: JotaiStoreLike = getDefaultStore()): void {
  const current = store.get(previewModalSlotAtom);
  if (current) revokeBlobUrls(current.ownedBlobUrls);
  store.set(previewModalSlotAtom, null);
  store.set(previewRailSlotBySessionAtom, {});
}
