import { atom, getDefaultStore } from "jotai";

export interface PreviewImageSnapshot {
  zoom: number;
  panX: number;
  panY: number;
  fitMode: "fit" | "actual" | "custom";
}

export interface PreviewItemSnapshot {
  image?: PreviewImageSnapshot;
  scrollTop?: number;
  videoTime?: number;
  videoRate?: number;
  videoVolume?: number;
  slideIndex?: number;
  updatedAt: number;
}

type JotaiStoreLike = ReturnType<typeof getDefaultStore>;

const MAX_SNAPSHOT_ENTRIES = 64;

export const previewSnapshotsAtom = atom<Record<string, PreviewItemSnapshot>>({});

function pruneSnapshots(
  map: Record<string, PreviewItemSnapshot>,
): Record<string, PreviewItemSnapshot> {
  const entries = Object.entries(map);
  if (entries.length <= MAX_SNAPSHOT_ENTRIES) return map;
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  return Object.fromEntries(entries.slice(0, MAX_SNAPSHOT_ENTRIES));
}

export const savePreviewSnapshotAtom = atom(
  null,
  (
    get,
    set,
    payload: { id: string; patch: Omit<PreviewItemSnapshot, "updatedAt"> },
  ): void => {
    const key = payload.id.trim();
    if (!key) return;
    const current = get(previewSnapshotsAtom);
    const prev = current[key];
    const nextEntry: PreviewItemSnapshot = {
      ...prev,
      ...payload.patch,
      updatedAt: Date.now(),
    };
    set(
      previewSnapshotsAtom,
      pruneSnapshots({
        ...current,
        [key]: nextEntry,
      }),
    );
  },
);

export const clearPreviewSnapshotAtom = atom(
  null,
  (get, set, id?: string): void => {
    if (!id) {
      set(previewSnapshotsAtom, {});
      return;
    }
    const current = get(previewSnapshotsAtom);
    if (!(id in current)) return;
    const next = { ...current };
    delete next[id];
    set(previewSnapshotsAtom, next);
  },
);

export function getPreviewSnapshot(
  id: string,
  store: JotaiStoreLike = getDefaultStore(),
): PreviewItemSnapshot | undefined {
  return store.get(previewSnapshotsAtom)[id];
}

export function savePreviewSnapshot(
  id: string,
  patch: Omit<PreviewItemSnapshot, "updatedAt">,
  store: JotaiStoreLike = getDefaultStore(),
): void {
  store.set(savePreviewSnapshotAtom, { id, patch });
}

export function clearPreviewSnapshot(
  id?: string,
  store: JotaiStoreLike = getDefaultStore(),
): void {
  store.set(clearPreviewSnapshotAtom, id);
}
