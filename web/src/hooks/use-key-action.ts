import { useEffect, useRef } from "react";
import type { KeyActionId } from "@/lib/keymap";
import { registerGlobalShortcut } from "@/lib/shortcut-registry";

/** Keep registration order stable across streaming renders and input changes. */
export function useKeyAction(
  actionId: KeyActionId,
  handler: (event: KeyboardEvent) => boolean,
  enabled = true,
  capture = false,
) {
  const current = useRef(handler);
  current.current = handler;
  useEffect(() => {
    if (!enabled) return;
    return registerGlobalShortcut({
      actionId,
      capture,
      handler: (event) => {
        const handled = current.current(event);
        if (handled && capture) event.stopPropagation();
        return handled;
      },
    });
  }, [actionId, capture, enabled]);
}
