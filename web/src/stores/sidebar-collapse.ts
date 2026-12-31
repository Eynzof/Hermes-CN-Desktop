import { atom } from "jotai";
import { readUiValue, subscribeUiKey, writeUiValue } from "@/lib/ui-store";

export const SIDEBAR_COLLAPSED_UI_KEY = "hermes.sidebar-collapsed.v1";

/** Breakpoint separating desktop layout (`>= 768px`) from mobile drawer mode (`< 768px`). */
export const MOBILE_VIEWPORT_BREAKPOINT_PX = 768;
export const MOBILE_VIEWPORT_MEDIA_QUERY = `not all and (min-width: ${MOBILE_VIEWPORT_BREAKPOINT_PX}px)`;

export function readIsMobileViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia(MOBILE_VIEWPORT_MEDIA_QUERY).matches === true;
  } catch {
    return false;
  }
}

const isMobileViewportBaseAtom = atom<boolean>(readIsMobileViewport());
isMobileViewportBaseAtom.onMount = (setValue) => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    setValue(false);
    return;
  }
  let mql: MediaQueryList;
  try {
    mql = window.matchMedia(MOBILE_VIEWPORT_MEDIA_QUERY);
  } catch {
    setValue(false);
    return;
  }
  const sync = () => setValue(mql.matches === true);
  sync();
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", sync);
    return () => mql.removeEventListener("change", sync);
  }
  if (typeof mql.addListener === "function") {
    mql.addListener(sync);
    return () => mql.removeListener(sync);
  }
  return undefined;
};

/** Responsive narrow-viewport flag (`< 768px`). Read-only; never mutates desktop collapse state. */
export const isMobileViewportAtom = atom((get) => get(isMobileViewportBaseAtom));

/** Ephemeral mobile drawer open state (`< 768px`); intentionally never persisted to `ui-store`. */
export const mobileDrawerOpenAtom = atom<boolean>(false);

/** Convenience write-only atom to flip `mobileDrawerOpenAtom`. */
export const toggleMobileDrawerOpenAtom = atom(null, (get, set) => {
  set(mobileDrawerOpenAtom, !get(mobileDrawerOpenAtom));
});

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

/** Convenience write-only atom to flip `sidebarCollapsedAtom` (or mobile drawer on `< 768px`). */
export const toggleSidebarCollapsedAtom = atom(null, (get, set) => {
  if (get(isMobileViewportAtom)) {
    set(mobileDrawerOpenAtom, !get(mobileDrawerOpenAtom));
    return;
  }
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
