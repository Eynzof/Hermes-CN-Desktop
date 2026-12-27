import type { MouseEvent } from "react";
import { runtime } from "@/lib/runtime";

const NO_DRAG_SELECTOR =
  'a, button, input, textarea, select, [role="button"], [role="combobox"], [role="tab"], [role="menuitem"], [data-no-drag]';

/**
 * Explicit Tauri v2 window drag & double-click maximize handler for frameless /
 * macOS unified overlay titlebars. Using an explicit mouseDown handler avoids
 * double-firing `toggleMaximize()` from document-level drag listeners while
 * keeping interactive controls cleanly clickable.
 */
export function onWindowDragMouseDown(event: MouseEvent<HTMLElement>): void {
  if (runtime.platform !== "tauri" || event.button !== 0) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest(NO_DRAG_SELECTOR)) return;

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
