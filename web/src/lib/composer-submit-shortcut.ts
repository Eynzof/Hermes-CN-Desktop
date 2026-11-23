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
  shortcut: ComposerSubmitShortcut = "ctrl-enter",
  hostOS: HostOS = detectHostOS(),
): boolean {
  if (keyState.isComposing || keyState.altKey || keyState.key !== "Enter") return false;

  if (shortcut === "ctrl-enter") {
    return !keyState.shiftKey && Boolean(keyState.ctrlKey || (hostOS === "macos" && keyState.metaKey));
  }

  return !keyState.shiftKey && !keyState.ctrlKey;
}

export function composerModifiedEnterLabel(hostOS: HostOS = detectHostOS()): string {
  return hostOS === "macos" ? "⌘/Ctrl+Enter" : "Ctrl+Enter";
}

export function composerSubmitShortcutHint(shortcut: ComposerSubmitShortcut = "ctrl-enter", hostOS: HostOS = detectHostOS()): string {
  return shortcut === "ctrl-enter"
    ? `${composerModifiedEnterLabel(hostOS)} 发送；Enter 换行`
    : "Enter 发送；Shift+Enter 换行";
}
