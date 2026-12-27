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

/**
 * Copy plain text to the system clipboard with graceful fallbacks:
 * 1. `navigator.clipboard.writeText`
 * 2. `@tauri-apps/plugin-clipboard-manager` (when running in Tauri)
 * 3. `document.execCommand("copy")` textarea fallback
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to Tauri plugin / execCommand fallback
    }
  }

  if (runtime.platform === "tauri") {
    try {
      const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
      await writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  return copyWithExecCommand(text);
}
