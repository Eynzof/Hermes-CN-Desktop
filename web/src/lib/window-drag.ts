import type { MouseEvent } from "react";
import { runtime } from "@/lib/runtime";

/** Height (px) of the unified top drag strip across the full desktop shell. */
export const SHELL_TOP_DRAG_STRIP_HEIGHT = 44;

const NO_DRAG_SELECTOR =
  'a, button, input, textarea, select, [role="button"], [role="combobox"], [role="tab"], [role="menuitem"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-no-drag]';

const OPEN_OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [data-radix-popper-content-wrapper]';

// Deduplicate bubbling mousedown events across nested drag handlers (e.g. TopBar
// or ChatFrostedHeader inside AppShell) so double-click maximize never fires twice.
const handledMouseDownEvents = new WeakSet<Event>();

/**
 * Explicit Tauri v2 window drag & double-click maximize handler for frameless /
 * macOS unified overlay titlebars. Using an explicit mouseDown handler avoids
 * double-firing `toggleMaximize()` from document-level drag listeners while
 * keeping interactive controls and open overlays cleanly interactive.
 */
export function onWindowDragMouseDown(event: MouseEvent<HTMLElement>): void {
  if (runtime.platform !== "tauri" || event.button !== 0 || event.defaultPrevented) return;
  if (handledMouseDownEvents.has(event.nativeEvent)) return;

  const target = event.target as HTMLElement | null;
  if (target?.closest(NO_DRAG_SELECTOR)) return;
  if (typeof document !== "undefined" && document.querySelector(OPEN_OVERLAY_SELECTOR)) return;

  handledMouseDownEvents.add(event.nativeEvent);

  if (event.detail === 2) {
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize())
      .catch(() => {});
    return;
  }

  void import("@tauri-apps/api/window")
    .then(({ getCurrentWindow }) => getCurrentWindow().startDragging())
    .catch(() => {});
}

/**
 * Shell-wide top 44px drag strip handler: lets any blank area within the top
 * 44px band (left rail top strip, home, chat, settings, kanban) drag the window
 * or double-click to toggle maximize.
 */
export function onShellTopStripDragMouseDown(event: MouseEvent<HTMLElement>): void {
  if (event.clientY > SHELL_TOP_DRAG_STRIP_HEIGHT) return;
  onWindowDragMouseDown(event);
}
