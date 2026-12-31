import { useKeyAction } from "@/hooks/use-key-action";
import { copyTextToClipboard } from "@/lib/workbench-clipboard";
import { isTerminalTarget } from "@/lib/shortcut-registry";
import type { ChatMessage } from "./chat-types";
import { getCopyableText } from "./timeline/message-copy-text";

export function useTimelineShortcuts(active: boolean, messages: ChatMessage[], jump: () => void) {
  useKeyAction("chat.latest", () => { jump(); return true; }, active);
  useKeyAction("chat.copy-latest", () => {
    const focused = document.activeElement;
    if (isTerminalTarget(focused) || window.getSelection()?.toString()) return false;
    if ((focused instanceof HTMLTextAreaElement || focused instanceof HTMLInputElement) &&
        focused.selectionStart !== focused.selectionEnd) return false;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!;
      if (message.role !== "assistant" || message.error || message.status === "error") continue;
      const text = getCopyableText(message);
      if (!text) continue;
      void copyTextToClipboard(text);
      return true;
    }
    return false;
  }, active);
}
