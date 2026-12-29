import { atom } from "jotai";
import { readUiValue, subscribeUiKey, writeUiValue } from "@/lib/ui-store";

export const SIDEBAR_COLLAPSED_UI_KEY = "hermes.sidebar-collapsed.v1";

function readSidebarCollapsed(): boolean {
  return readUiValue<unknown>(SIDEBAR_COLLAPSED_UI_KEY, false) === true;
}

const sidebarCollapsedBaseAtom = atom<boolean>(readSidebarCollapsed());
sidebarCollapsedBaseAtom.onMount = (setValue) => {
  const syncFromUiStore = () => setValue(readSidebarCollapsed());
  syncFromUiStore();
  return subscribeUiKey(SIDEBAR_COLLAPSED_UI_KEY, syncFromUiStore);
};

/** Ephemeral edge-peek state when the collapsed sidebar floats out on left-edge hover. */
export const sidebarPeekingAtom = atom<boolean>(false);

/** Persisted Arc-style sidebar collapse state (`⌘\` / `Ctrl+\`), backed by `ui-store`. */
export const sidebarCollapsedAtom = atom(
  (get) => get(sidebarCollapsedBaseAtom),
  (_get, set, next: boolean) => {
    const collapsed = next === true;
    if (writeUiValue(SIDEBAR_COLLAPSED_UI_KEY, collapsed) === false) return;
    set(sidebarCollapsedBaseAtom, collapsed);
    if (!collapsed) {
      set(sidebarPeekingAtom, false);
    }
  },
);

/** Convenience write-only atom to flip `sidebarCollapsedAtom`. */
export const toggleSidebarCollapsedAtom = atom(null, (get, set) => {
  set(sidebarCollapsedAtom, !get(sidebarCollapsedAtom));
});

/** Open state of the `⌘/` / `Ctrl+/` auto-generated shortcut cheatsheet dialog. */
export const shortcutCheatsheetOpenAtom = atom<boolean>(false);

export interface VisibleSidebarSession {
  id: string;
  profile: string;
}

/**
 * Exact on-screen session order currently rendered by `WorkbenchSidebar`
 * (post-filter, post-folder-collapse, and post-hover-freeze).
 * Read by `⌥↑` / `⌥↓` (`GlobalNavigationShortcuts`) so keyboard stepping always
 * matches what the user sees on screen.
 */
export const visibleSidebarSessionsAtom = atom<readonly VisibleSidebarSession[]>([]);

export function areVisibleSidebarSessionsEqual(
  a: readonly VisibleSidebarSession[],
  b: readonly VisibleSidebarSession[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.id !== b[i]!.id || a[i]!.profile !== b[i]!.profile) return false;
  }
  return true;
}
