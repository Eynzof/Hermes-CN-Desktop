import { useEffect } from "react";
import { registerGlobalShortcut } from "@/lib/shortcut-registry";
import { shouldTriggerArchiveUndoShortcut } from "@/stores/archive-undo";

/** Pending rows and committed archives share one dispatcher. Only the newest undo runs. */
export function useArchiveUndoShortcut(timestamp: number | undefined, undo: () => boolean | void) {
  useEffect(() => {
    if (timestamp === undefined) return;
    return registerGlobalShortcut({
      actionId: "chat.undo-archive", priority: timestamp, capture: true,
      handler: (event) => {
        if (event.repeat || !shouldTriggerArchiveUndoShortcut(event)) return false;
        if (undo() === false) return false;
        event.stopPropagation();
        return true;
      },
    });
  }, [timestamp, undo]);
}
