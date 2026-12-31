import { detectHostOS, type HostOS } from "./host-os";

export interface FormatShortcutOptions {
  shift?: boolean;
  alt?: boolean;
  os?: HostOS;
}

function resolveOs(os?: HostOS): HostOS {
  return os ?? detectHostOS();
}

/** Primary command modifier symbol (`⌘` on macOS, `Ctrl` on Windows/Linux). */
export function modKey(os?: HostOS): "⌘" | "Ctrl" {
  return resolveOs(os) === "macos" ? "⌘" : "Ctrl";
}

/** Secondary option/alt modifier symbol (`⌥` on macOS, `Alt` on Windows/Linux). */
export function altKey(os?: HostOS): "⌥" | "Alt" {
  return resolveOs(os) === "macos" ? "⌥" : "Alt";
}

/**
 * Format a cross-platform primary shortcut string for tooltips, buttons, and toasts.
 * Examples:
 * - `formatShortcut("F", { os: "macos" })` -> `"⌘F"`
 * - `formatShortcut("F", { os: "windows" })` -> `"Ctrl+F"`
 * - `formatShortcut("Enter", { os: "windows" })` -> `"Ctrl+Enter"`
 * - `formatShortcut("K", { shift: true, os: "macos" })` -> `"⌘⇧K"`
 * - `formatShortcut("K", { shift: true, os: "linux" })` -> `"Ctrl+Shift+K"`
 */
export function formatShortcut(key: string, options?: FormatShortcutOptions): string {
  const os = resolveOs(options?.os);
  if (os === "macos") {
    const parts = ["⌘"];
    if (options?.alt) parts.push("⌥");
    if (options?.shift) parts.push("⇧");
    parts.push(key);
    return parts.join("");
  }
  const parts = ["Ctrl"];
  if (options?.alt) parts.push("Alt");
  if (options?.shift) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

/** Format the standard zoom-out / zoom-in / reset shortcut triad for tooltips. */
export function formatZoomShortcuts(os?: HostOS): string {
  const resolved = resolveOs(os);
  return `${formatShortcut("-", { os: resolved })} / ${formatShortcut("+", { os: resolved })} / ${formatShortcut("0", { os: resolved })}`;
}

export { detectHostOS, type HostOS };

interface CompositionState {
  isComposing?: boolean;
  keyCode?: number;
  key?: string;
}

/** React sometimes reports keyCode 0 while WebKit's native event still reports 229. */
export function isImeComposingKeyboardEvent(event: CompositionState & { nativeEvent?: CompositionState }): boolean {
  const native = event.nativeEvent;
  return Boolean(event.isComposing || native?.isComposing || event.keyCode === 229 ||
    native?.keyCode === 229 || event.key === "Process" || native?.key === "Process");
}

export function isPrimaryPlatformMod(
  event: { metaKey?: boolean; ctrlKey?: boolean },
  os: HostOS = detectHostOS(),
): boolean {
  return os === "macos" ? !!event.metaKey && !event.ctrlKey : !!event.ctrlKey && !event.metaKey;
}

const KEY_LABELS: Record<string, string> = {
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
  Escape: "Esc", Plus: "+", Space: "空格", Click: "点击",
};

/** Render a canonical chord using the same modifiers as formatShortcut. */
export function formatChord(chord: string, os: HostOS = detectHostOS()): string {
  const parts = chord.split("+");
  const key = parts.pop()!;
  const label = KEY_LABELS[key] ?? key;
  if (parts.includes("Mod")) {
    return formatShortcut(label, { os, alt: parts.includes("Alt"), shift: parts.includes("Shift") });
  }
  const modifiers = parts.map((part) => {
    if (part === "Alt") return altKey(os);
    if (part === "Shift" && os === "macos") return "⇧";
    if (part === "Control") return os === "macos" ? "⌃" : "Ctrl";
    if (part === "Meta") return modKey(os);
    return part;
  });
  return [...modifiers, label].join(os === "macos" ? "" : "+");
}
