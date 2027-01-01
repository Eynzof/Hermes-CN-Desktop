/**
 * Safe URL parse check compatible with older Windows WebView2 (< Chromium 120)
 * runtimes that do not implement the static `canParse` method on `URL`.
 */
export function canParseUrl(value: string): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}
