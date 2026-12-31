import { useCallback, useEffect, useRef } from "react";
import { uniquePaths } from "./goose-composer-attachments";

/**
 * Track whether an active drag originated inside the current window so in-page drags
 * (e.g. accidental text/link drags into the composer) never trigger a false external
 * file-drop error, while never deadlocking external OS file drops.
 *
 * Key invariants:
 * - Listens to `dragstart` in the bubble phase and ignores `event.defaultPrevented`
 *   (so non-draggable elements like `MessageImage` calling `preventDefault()` never
 *   latch internal drag state without a matching `dragend`).
 * - Self-heals on `dragend`, window bubble `drop`, capture `pointerdown`, `blur`, and
 *   via `resetInternalDrag()` whenever Tauri reports external OS file paths.
 */
export function useInternalDragGuard(): {
  isInternalDrag: () => boolean;
  resetInternalDrag: () => void;
} {
  const internalDragRef = useRef(false);

  const isInternalDrag = useCallback(() => internalDragRef.current, []);
  const resetInternalDrag = useCallback(() => {
    internalDragRef.current = false;
  }, []);

  useEffect(() => {
    const onDragStart = (event: Event) => {
      if (event.defaultPrevented) return;
      internalDragRef.current = true;
    };
    const reset = () => {
      internalDragRef.current = false;
    };

    window.addEventListener("dragstart", onDragStart);
    window.addEventListener("dragend", reset);
    window.addEventListener("drop", reset);
    window.addEventListener("pointerdown", reset, true);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("dragstart", onDragStart);
      window.removeEventListener("dragend", reset);
      window.removeEventListener("drop", reset);
      window.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("blur", reset);
    };
  }, []);

  return { isInternalDrag, resetInternalDrag };
}

/**
 * Determine whether a DOM drag event carries attachable external files (not an in-page
 * drag and not an external plain `https://` web link that `drop` would not attach).
 */
export function hasAttachableDomDrag(
  dataTransfer: DataTransfer | null | undefined,
  internalDrag: boolean,
): boolean {
  if (internalDrag || !dataTransfer) return false;
  const types = Array.from(dataTransfer.types ?? []);
  if (types.includes("Files")) return true;
  if (!types.includes("text/uri-list")) return false;
  const uriList =
    typeof dataTransfer.getData === "function" ? dataTransfer.getData("text/uri-list") : "";
  if (!uriList) return false;
  return uniquePaths(uriList.split(/\r?\n/)).length > 0;
}
