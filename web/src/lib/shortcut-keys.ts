import { detectHostOS, type HostOS } from "./runtime";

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
