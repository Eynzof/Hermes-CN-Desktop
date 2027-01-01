import { isLikelyLocalFilePath } from "./message-images";

// Zero lookbehind regexes throughout this module to stay Safari-15 compatible.

const BLOCKED_URI_SCHEME_RE =
  /^(?:javascript|vbscript|data|tauri|http|https|mailto|tel|obsidian|ftp|ftps|ssh|sftp|blob|about|chrome|edge|ms-msdt|cmd|powershell):/i;
const ANY_URI_SCHEME_RE = /^[a-z][a-z0-9+.-]+:/i;

const ALLOWED_WEB_OR_ANCHOR_RE =
  /^(?:https?|mailto|tel|obsidian|ircs?|xmpp):|^#/i;

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const ENCODED_UNSAFE_PATH_RE = /%2e|%2f|%5c|%00/i;
const SHELL_META_RE = /[|;&`$<>]/;
const CLI_FLAG_RE = /\s--[a-z0-9]/i;
const WINDOWS_DRIVE_RE = /^([A-Za-z]):([\\/].*)$/;
const POSIX_WINDOWS_DRIVE_RE = /^\/([A-Za-z]):(\/.*)$/;
const HOME_RELATIVE_RE = /^~[\\/]/;

/**
 * Unified blocklist of executable files and OS directory bundles that MUST NOT
 * be passed to `openWorkspacePath` / `open::that`.
 */
export const EXECUTABLE_OR_BUNDLE_EXTENSIONS = new Set([
  ".app",
  ".workflow",
  ".action",
  ".prefpane",
  ".bundle",
  ".pkg",
  ".dmg",
  ".command",
  ".sh",
  ".zsh",
  ".bash",
  ".exe",
  ".bat",
  ".cmd",
  ".ps1",
  ".psm1",
  ".vbs",
  ".vbe",
  ".js",
  ".jse",
  ".msi",
  ".msp",
  ".lnk",
  ".scr",
  ".jar",
  ".hta",
  ".com",
  ".pif",
  ".reg",
  ".wsf",
  ".wsh",
  ".msc",
  ".cpl",
  ".appimage",
  ".run",
]);

const BARE_FILE_EXTENSION_RE = /\.[A-Za-z0-9]{1,10}$/;

const BARE_LOCAL_PATH_CANDIDATE_RE =
  /(?:~[\\/][^\s<>"'()[\]{}，。；：、！？）］】」》]+|[A-Za-z]:[\\/][^\s<>"'()[\]{}，。；：、！？）］】」》]+|\/(?:Applications|Library|Users|Volumes|home|mnt|opt|private|srv|tmp|var)\/[^\s<>"'()[\]{}，。；：、！？）］】」》]+)/g;

const TRAILING_PUNCTUATION_RE = /[.,;:!?，。；：、！？）］】」》)]+$/;

function generateRuntimeNonce(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

// Per-runtime unguessable origin for MDAST-validated local links so raw HTML
// and post-normalization links from `rehype-harden` can never spoof local open.
const VERIFIED_LOCAL_LINK_ORIGIN = `https://hermes-local-${generateRuntimeNonce()}.invalid`;

function hasTraversalSegment(path: string): boolean {
  return path.split(/[\\/]/).some((segment) => segment === "..");
}

function hasSubpathBeyondPrefix(path: string): boolean {
  if (HOME_RELATIVE_RE.test(path)) {
    return path.slice(2).replace(/^[\\/]+/, "").length > 0;
  }
  const winMatch = path.match(WINDOWS_DRIVE_RE);
  if (winMatch) {
    return winMatch[2]!.replace(/^[\\/]+/, "").length > 0;
  }
  const parts = path.split("/").filter(Boolean);
  // Require at least root folder + child (e.g. `/tmp/file.txt` or `/Users/enzo`).
  return parts.length >= 2;
}

function stripLineColumnSuffix(path: string): string {
  // Strip trailing `#L12` / `#L12-L34` anchors first.
  const hashStripped = path.replace(/#L\d+(?:-L?\d+)?$/i, "");
  // Strip trailing `:line` or `:line:col` only after a path separator so
  // Windows drive prefixes (`C:\...`) are never disturbed.
  const lastSep = Math.max(hashStripped.lastIndexOf("/"), hashStripped.lastIndexOf("\\"));
  if (lastSep < 0) return hashStripped;
  const tail = hashStripped.slice(lastSep + 1);
  const cleanedTail = tail.replace(/:\d+(?::\d+)?$/, "");
  return cleanedTail ? `${hashStripped.slice(0, lastSep + 1)}${cleanedTail}` : hashStripped;
}

function decodeSafeFileUrl(raw: string): string | null {
  try {
    if (ENCODED_UNSAFE_PATH_RE.test(raw) || hasTraversalSegment(raw)) return null;
    const parsed = new URL(raw);
    if (parsed.protocol !== "file:") return null;
    if (parsed.hostname && parsed.hostname.toLowerCase() !== "localhost") return null;
    let decoded = decodeURIComponent(parsed.pathname);
    const posixDrive = decoded.match(POSIX_WINDOWS_DRIVE_RE);
    if (posixDrive) {
      decoded = `${posixDrive[1]}:${posixDrive[2]}`;
    }
    return decoded;
  } catch {
    return null;
  }
}

function validateDecodedLocalFilePath(rawCandidate: string): string | null {
  if (!rawCandidate || rawCandidate.length > 1024) return null;
  if (CONTROL_CHARS_RE.test(rawCandidate)) return null;
  if (rawCandidate !== rawCandidate.trim()) return null;
  if (SHELL_META_RE.test(rawCandidate) || CLI_FLAG_RE.test(rawCandidate)) return null;
  if (rawCandidate.includes("://")) return null;
  if (rawCandidate.startsWith("\\\\") || rawCandidate.startsWith("//")) return null;

  const candidate = stripLineColumnSuffix(rawCandidate);
  if (!candidate || hasTraversalSegment(candidate)) return null;
  if (candidate.startsWith("\\\\") || candidate.startsWith("//")) return null;
  if (!isLikelyLocalFilePath(candidate)) return null;
  if (!hasSubpathBeyondPrefix(candidate)) return null;

  return candidate;
}

/**
 * Validate and normalize a Markdown inline-code / link / bare-text local path
 * for safe local-file handling. Validates the raw input BEFORE any `trim()`,
 * decoding, or URL normalization, then performs a single `decodeURIComponent`
 * pass and revalidates the decoded path.
 */
export function extractClickableLocalFilePath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  if (!raw || raw.length > 1024) return null;
  // Reject control characters (including trailing newlines) and edge whitespace BEFORE trimming.
  if (CONTROL_CHARS_RE.test(raw)) return null;
  if (raw !== raw.trim()) return null;
  if (SHELL_META_RE.test(raw) || CLI_FLAG_RE.test(raw)) return null;
  if (BLOCKED_URI_SCHEME_RE.test(raw)) return null;
  // Block UNC network paths (`\\host\share`) and protocol-relative URLs (`//host`).
  if (raw.startsWith("\\\\") || raw.startsWith("//")) return null;
  // Reject raw or percent-encoded traversal, separator, and null-byte sequences BEFORE decode.
  if (hasTraversalSegment(raw) || ENCODED_UNSAFE_PATH_RE.test(raw)) return null;

  let candidate = raw;
  if (/^file:/i.test(candidate)) {
    const decoded = decodeSafeFileUrl(candidate);
    if (!decoded) return null;
    candidate = decoded;
  } else {
    const posixDrive = candidate.match(POSIX_WINDOWS_DRIVE_RE);
    if (posixDrive) {
      candidate = `${posixDrive[1]}:${posixDrive[2]}`;
    }
    if (candidate.includes("%")) {
      try {
        candidate = decodeURIComponent(candidate);
      } catch {
        return null;
      }
    }
  }

  return validateDecodedLocalFilePath(candidate);
}

/**
 * Returns true when `path` is a shell-relative home path (`~/...` or `~\...`).
 * Rust `openWorkspacePath` does not expand `~`, so callers degrade to copy-only.
 */
export function isHomeRelativePath(path: string): boolean {
  return HOME_RELATIVE_RE.test(path);
}

/**
 * Returns true when opening the path with the OS default handler could execute
 * code directly or launch a bundle (e.g. `.exe`, `.app`, `.prefPane`, `.jar`,
 * `.sh`, `.command`, `.lnk`, `.run`). Case-insensitive.
 */
export function isExecutableLocalPath(path: string): boolean {
  const cleaned = path.trim().replace(/[\\/]+$/, "").replace(/[. ]+$/, "");
  const lastSep = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  const base = lastSep >= 0 ? cleaned.slice(lastSep + 1) : cleaned;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return false;
  return EXECUTABLE_OR_BUNDLE_EXTENSIONS.has(base.slice(dot).toLowerCase());
}

/**
 * Unified fail-closed guard for calling `openWorkspacePath` (`open::that`).
 * Blocks directories, executables/bundles, home-relative `~/`, control chars,
 * leading/trailing whitespace, traversal segments, and UNC prefixes.
 */
export function isSafeLocalOpenDefaultPath(path: string, isDir = false): boolean {
  if (isDir || typeof path !== "string" || !path) return false;
  if (CONTROL_CHARS_RE.test(path)) return false;
  if (path !== path.trim()) return false;
  if (ANY_URI_SCHEME_RE.test(path) || path.includes("://")) return false;
  if (path.startsWith("\\\\") || path.startsWith("//")) return false;
  if (hasTraversalSegment(path)) return false;
  if (isHomeRelativePath(path)) return false;
  if (isExecutableLocalPath(path)) return false;
  return true;
}

/**
 * Guard for revealing a local path in the OS file manager (`revealInFileManager`).
 * Allows directories and executable/bundle targets while rejecting control chars,
 * URI schemes, traversal segments, UNC prefixes, and unexpanded `~/...` paths.
 */
export function isSafeLocalRevealPath(path: string): boolean {
  if (typeof path !== "string" || !path) return false;
  if (CONTROL_CHARS_RE.test(path)) return false;
  const trimmed = path.trim();
  if (!trimmed) return false;
  if (ANY_URI_SCHEME_RE.test(trimmed) || trimmed.includes("://")) return false;
  if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) return false;
  if (hasTraversalSegment(path)) return false;
  if (isHomeRelativePath(trimmed)) return false;
  return true;
}

/**
 * Encode an MDAST-validated local file path using the per-runtime unguessable
 * origin so it survives `rehype-sanitize` and `rehype-harden` intact.
 */
export function encodeVerifiedLocalLinkHref(localPath: string): string {
  return `${VERIFIED_LOCAL_LINK_ORIGIN}/?p=${encodeURIComponent(localPath)}`;
}

/**
 * Decode and revalidate an MDAST-verified local link href in `MarkdownAnchor`.
 * Any unverified or post-normalization href returns `null`.
 */
export function decodeVerifiedLocalLinkHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  if (!href.startsWith(`${VERIFIED_LOCAL_LINK_ORIGIN}/`)) return null;
  try {
    const parsed = new URL(href);
    if (parsed.origin !== VERIFIED_LOCAL_LINK_ORIGIN) return null;
    const rawPath = parsed.searchParams.get("p");
    if (!rawPath) return null;
    return validateDecodedLocalFilePath(rawPath);
  } catch {
    return null;
  }
}

/**
 * Identify unsafe protocol-relative, `file:`, traversal, or control-character
 * Markdown link destinations that failed `extractClickableLocalFilePath` so
 * MDAST neutralizes them BEFORE `rehype-harden` can rewrite them into seemingly
 * benign root-relative paths (e.g. `//server/tmp/a.txt` -> `/tmp/a.txt`).
 */
export function isSuspiciousUnverifiedLinkUrl(raw: string): boolean {
  if (typeof raw !== "string" || !raw) return false;
  if (CONTROL_CHARS_RE.test(raw)) return true;
  if (raw.startsWith("//") || raw.startsWith("\\\\")) return true;
  if (/^file:/i.test(raw)) return true;
  if (ALLOWED_WEB_OR_ANCHOR_RE.test(raw)) return false;
  if (hasTraversalSegment(raw) || ENCODED_UNSAFE_PATH_RE.test(raw)) return true;
  if (raw.includes("%")) {
    try {
      const decoded = decodeURIComponent(raw);
      if (CONTROL_CHARS_RE.test(decoded) || decoded !== decoded.trim()) return true;
      if (decoded.startsWith("//") || decoded.startsWith("\\\\") || hasTraversalSegment(decoded)) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

export interface BareLocalPathMatch {
  start: number;
  end: number;
  raw: string;
  path: string;
}

function isBoundaryBeforePath(ch: string | undefined): boolean {
  if (!ch) return true;
  if (/\s/.test(ch)) return true;
  // Reject URL/path continuation characters (e.g. `https://example.com/Users/a.pdf`).
  if (/[A-Za-z0-9_.:/\\~-]/.test(ch)) return false;
  return true;
}

/**
 * Find standalone bare local file paths in plain Markdown prose (outside code
 * spans, links, and fenced blocks). Requires a file extension to avoid turning
 * ordinary prose paths like `/var/log` into buttons.
 */
export function findBareLocalPathsInText(text: string): BareLocalPathMatch[] {
  if (!text.includes("/") && !text.includes(":\\")) return [];
  const matches: BareLocalPathMatch[] = [];
  BARE_LOCAL_PATH_CANDIDATE_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = BARE_LOCAL_PATH_CANDIDATE_RE.exec(text)) !== null) {
    const start = match.index;
    const prevChar = start > 0 ? text[start - 1] : undefined;
    if (!isBoundaryBeforePath(prevChar)) continue;

    const rawToken = match[0]!.replace(TRAILING_PUNCTUATION_RE, "");
    if (!rawToken) continue;

    const resolved = extractClickableLocalFilePath(rawToken);
    if (!resolved) continue;

    const lastSep = Math.max(resolved.lastIndexOf("/"), resolved.lastIndexOf("\\"));
    const baseName = lastSep >= 0 ? resolved.slice(lastSep + 1) : resolved;
    if (!BARE_FILE_EXTENSION_RE.test(baseName)) continue;

    matches.push({
      start,
      end: start + rawToken.length,
      raw: rawToken,
      path: resolved,
    });
  }

  return matches;
}
