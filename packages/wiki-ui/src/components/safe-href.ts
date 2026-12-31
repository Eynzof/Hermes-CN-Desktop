/**
 * Strict safe URL validation shared by wiki inline rendering and links.
 * Rejects control characters, protocol-relative URLs, backslashes, and unsafe schemes.
 */
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const RELATIVE_ORIGIN_BASE = "https://local.invalid";

export function isSafeWikiHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return false;
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.includes("\\")) return false;
    try {
      return new URL(trimmed, RELATIVE_ORIGIN_BASE).origin === RELATIVE_ORIGIN_BASE;
    } catch {
      return false;
    }
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}
