import { runtime } from "@/lib/runtime";

function copyWithExecCommand(text: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-9996px";
  textarea.style.left = "-9996px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

function hasNativeTauriClipboard(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.__TAURI_INTERNALS__) || runtime.platform === "tauri";
}

/**
 * Copy plain text to the system clipboard with graceful fallbacks:
 * 1. `@tauri-apps/plugin-clipboard-manager` (when running in Tauri — avoids Windows WebView2 permission prompt)
 * 2. `navigator.clipboard.writeText`
 * 3. `document.execCommand("copy")` textarea fallback
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;

  if (hasNativeTauriClipboard()) {
    try {
      const mod = await import("@tauri-apps/plugin-clipboard-manager");
      if (typeof mod.writeText === "function") {
        await mod.writeText(text);
        return true;
      }
    } catch {
      // Fall through to Web Clipboard API / execCommand fallback
    }
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  return copyWithExecCommand(text);
}
