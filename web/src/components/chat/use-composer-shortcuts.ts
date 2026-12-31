import type { RefObject } from "react";
import { useKeyAction } from "@/hooks/use-key-action";
import { isShortcutSurfaceVisible } from "@/lib/shortcut-registry";

export function useComposerShortcuts(
  textarea: RefObject<HTMLTextAreaElement | null>,
  pickFiles: (() => Promise<void>) | undefined,
  stop: (() => unknown) | undefined,
) {
  const visible = () => !!textarea.current && isShortcutSurfaceVisible(textarea.current);
  useKeyAction("chat.stop", (event) => {
    if (!visible() || !stop) return false;
    if (!event.repeat) void stop();
    return true;
  }, !!stop, true);
  useKeyAction("chat.focus", () => {
    if (!visible() || textarea.current?.disabled) return false;
    textarea.current?.focus({ preventScroll: true });
    return true;
  });
  useKeyAction("chat.attach", (event) => {
    if (!visible() || !pickFiles) return false;
    if (!event.repeat) void pickFiles();
    return true;
  }, !!pickFiles);
}
