import { formatChord, formatShortcut, isImeComposingKeyboardEvent } from "./shortcut-keys";
import { detectHostOS, type HostOS } from "./runtime";

export type ComposerSubmitShortcut = "enter" | "ctrl-enter";

export interface ComposerKeyState {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
}

export function shouldSubmitComposerKey(
  keyState: ComposerKeyState,
  shortcut: ComposerSubmitShortcut = "enter",
  hostOS: HostOS = detectHostOS(),
): boolean {
  if (isImeComposingKeyboardEvent(keyState) || keyState.altKey || keyState.key !== "Enter") return false;

  if (shortcut === "ctrl-enter") {
    return !keyState.shiftKey && Boolean(keyState.ctrlKey || (hostOS === "macos" && keyState.metaKey));
  }

  return !keyState.shiftKey && !keyState.ctrlKey;
}

export function composerModifiedEnterLabel(hostOS: HostOS = detectHostOS()): string {
  return formatShortcut("Enter", { os: hostOS });
}

export function composerSubmitShortcutHint(shortcut: ComposerSubmitShortcut = "enter", hostOS: HostOS = detectHostOS()): string {
  return shortcut === "ctrl-enter"
    ? `${composerModifiedEnterLabel(hostOS)} 发送；Enter 换行`
    : "Enter 发送；" + formatChord("Shift+Enter", hostOS) + " 换行";
}
