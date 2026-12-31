import { useEffect, type RefObject } from "react";
import { isEditableTarget, registerEscapeHandler, registerGlobalShortcut } from "@/lib/shortcut-registry";

export function useFindShortcuts(
  open: boolean, input: RefObject<HTMLInputElement | null>, close: (() => void) | undefined,
  next: () => void, previous: () => void,
) {
  useEffect(() => {
    if (!open) return;
    const unbind = [
      registerEscapeHandler({
        id: "find.dismiss", priority: 40, allowInEditable: true,
        handler: (event) => {
          if (!close || event.target === input.current) return false;
          // Leave draft discard (including double Escape) to the focused editor.
          if (isEditableTarget(event.target) || isEditableTarget(document.activeElement) ||
              document.activeElement?.closest('[data-inline-editor="true"]')) return false;
          close();
          return true;
        },
      }),
      ...(["find.next", "find.previous"] as const).map((actionId) => registerGlobalShortcut({
        actionId, priority: 40,
        handler: (event) => {
          if (event.target === input.current) return false;
          if (actionId === "find.next") next();
          else previous();
          return true;
        },
      })),
    ];
    return () => unbind.forEach((dispose) => dispose());
  }, [close, input, next, open, previous]);
}
