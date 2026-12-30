import { atom, getDefaultStore } from "jotai";

// Per-session selection for the task-detail right rail (issue #233). Kept in a
// map keyed by session id so toggling the rail (or switching tabs) preserves
// the chosen file / entered URL within a session. Ephemeral by design — not
// persisted to the UI store for the MVP.
export interface PreviewRailSelection {
  /** URL entered in the Web preview tab. */
  webUrl: string;
  /** Absolute path of the file selected in the Files tab. */
  filePath: string | null;
}

export const EMPTY_PREVIEW_RAIL_SELECTION: PreviewRailSelection = {
  webUrl: "",
  filePath: null,
};

export const previewRailSelectionMapAtom = atom<Record<string, PreviewRailSelection>>({});

// True while the Files tab's spot editor holds unsaved changes. Readers:
// preview-rail.tsx renders a VS Code-style "modified" dot on the 文件 tab and
// confirms before a tab switch unmounts the editor; file-preview-tab.tsx
// confirms before switching to another file. Note the dot is only ever visible
// while the 文件 tab itself is active — switching away unmounts FilePreviewTab,
// which either got confirmed (draft discarded, atom cleared on unmount) or was
// blocked, so a dirty dot can never linger on an inactive tab. Mirrors the
// upstream `$dirtyPreviewUrls`; one preview rail is visible at a time, so a
// single boolean is enough. The editor in file-preview-tab.tsx is the sole
// writer.
export const previewEditorDirtyAtom = atom(false);

// ── Canvas Auto-Open Preference & Anti-Hijack Etiquette (H279b) ───────

export const ARTIFACT_AUTO_OPEN_STORAGE_KEY = "hermes:artifact-canvas:auto-open";

export function readArtifactAutoOpenPreference(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage?.getItem(ARTIFACT_AUTO_OPEN_STORAGE_KEY);
    if (raw === "false" || raw === "0") return false;
    if (raw === "true" || raw === "1") return true;
  } catch {
    // Storage unavailable in restricted context.
  }
  return true;
}

export function writeArtifactAutoOpenPreference(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(ARTIFACT_AUTO_OPEN_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage quota or private mode errors.
  }
}

const artifactAutoOpenBaseAtom = atom<boolean>(readArtifactAutoOpenPreference());

/**
 * Persistent preference controlling whether final renderable page/diagram
 * artifacts automatically expand the right-hand canvas. Defaults to `true`
 * and strictly honors per-session manual dismissal below.
 */
export const artifactAutoOpenPreferenceAtom = atom(
  (get) => get(artifactAutoOpenBaseAtom),
  (_get, set, next: boolean) => {
    writeArtifactAutoOpenPreference(next);
    set(artifactAutoOpenBaseAtom, next);
  },
);

/**
 * In-memory per-session map recording sessions where the user manually
 * collapsed the right rail. Once dismissed for a session, auto-open MUST NOT
 * steal focus again in that session.
 */
export const previewRailDismissedSessionsAtom = atom<Record<string, boolean>>({});

type JotaiStoreLike = ReturnType<typeof getDefaultStore>;

export function markSessionRailManuallyDismissed(
  sessionId: string,
  store: JotaiStoreLike = getDefaultStore(),
): void {
  const key = sessionId.trim();
  if (!key) return;
  const current = store.get(previewRailDismissedSessionsAtom);
  if (current[key]) return;
  store.set(previewRailDismissedSessionsAtom, { ...current, [key]: true });
}

export function isSessionRailManuallyDismissed(
  sessionId: string | undefined | null,
  dismissedMap: Record<string, boolean>,
): boolean {
  const key = sessionId?.trim();
  if (!key) return false;
  return Boolean(dismissedMap[key]);
}

export function __resetPreviewRailAutoOpenStateForTests(
  store: JotaiStoreLike = getDefaultStore(),
): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage?.removeItem(ARTIFACT_AUTO_OPEN_STORAGE_KEY);
    } catch {
      // Ignore.
    }
  }
  store.set(artifactAutoOpenBaseAtom, true);
  store.set(previewRailDismissedSessionsAtom, {});
}
