import { focusManager } from "@tanstack/react-query";

/**
 * Is the Hermes window on screen?
 *
 * Every poll in the app should stop while the window is minimized, hidden to
 * the tray or covered by another tab (P0-6). `document.visibilityState` covers
 * browsers and most webviews; inside Tauri we also ask the native window,
 * because not every platform's webview reports "hidden" when the window is
 * minimized or hidden to the tray.
 *
 * installAppVisibility() also drives TanStack Query's focusManager, so every
 * `refetchInterval` query skips its ticks while hidden and stale queries
 * refetch once when the window comes back (refetchOnWindowFocus).
 */

type Listener = (visible: boolean) => void;

const listeners = new Set<Listener>();
let nativeHidden = false;
let lastNotified: boolean | null = null;
let domListening = false;
let installed = false;

function documentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

export function isAppVisible(): boolean {
  return documentVisible() && !nativeHidden;
}

function notify(): void {
  const visible = isAppVisible();
  if (visible === lastNotified) return;
  lastNotified = visible;
  for (const listener of [...listeners]) {
    try {
      listener(visible);
    } catch {
      // One faulty subscriber must not keep the others polling.
    }
  }
}

function ensureDomListener(): void {
  if (domListening || typeof document === "undefined") return;
  domListening = true;
  lastNotified = isAppVisible();
  document.addEventListener("visibilitychange", notify);
}

/** Called with the new value only when visibility actually changes. */
export function subscribeAppVisibility(listener: Listener): () => void {
  ensureDomListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Native window state (minimized / hidden to tray); also used by tests. */
export function setNativeWindowHidden(hidden: boolean): void {
  nativeHidden = hidden;
  notify();
}

async function watchNativeWindow(): Promise<void> {
  if (typeof window === "undefined" || !(window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    const refresh = async () => {
      try {
        const [minimized, visible] = await Promise.all([win.isMinimized(), win.isVisible()]);
        setNativeWindowHidden(minimized || !visible);
      } catch {
        // Window API unavailable: fall back to document visibility only.
      }
    };
    // Minimize / restore resize the window; hide-to-tray and show move focus.
    await win.onFocusChanged(() => void refresh());
    await win.onResized(() => void refresh());
    await refresh();
  } catch {
    // Older shell or plain browser: document visibility is all we have.
  }
}

export function installAppVisibility(): void {
  if (installed) return;
  installed = true;
  ensureDomListener();
  focusManager.setEventListener((setFocused) =>
    subscribeAppVisibility((visible) => setFocused(visible)),
  );
  void watchNativeWindow();
}

export function __resetAppVisibilityForTests(): void {
  listeners.clear();
  nativeHidden = false;
  lastNotified = null;
  if (domListening && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", notify);
  }
  domListening = false;
  installed = false;
}
