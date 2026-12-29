import { isLikelyLocalFilePath } from "./message-images";

// Zero lookbehind regexes throughout this module to stay Safari-15 compatible.

const BLOCKED_URI_SCHEME_RE =
  /^(?:javascript|vbscript|data|tauri|http|https|mailto|tel|obsidian|ftp|ftps|ssh|sftp|blob|about|chrome|edge|ms-msdt|cmd|powershell):/i;

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const SHELL_META_RE = /[|;&`$<>]/;
const CLI_FLAG_RE = /\s--[a-z0-9]/i;
const WINDOWS_DRIVE_RE = /^([A-Za-z]):([\\/].*)$/;
const POSIX_WINDOWS_DRIVE_RE = /^\/([A-Za-z]):(\/.*)$/;

const EXECUTABLE_EXTENSIONS = new Set([
  ".exe",
  ".bat",
  ".cmd",
  ".com",
  ".msi",
  ".msp",
  ".ps1",
  ".psm1",
  ".vbs",
  ".vbe",
  ".js",
  ".jse",
  ".wsf",
  ".wsh",
  ".scr",
  ".pif",
  ".hta",
  ".lnk",
  ".reg",
  ".command",
  ".app",
  ".pkg",
  ".dmg",
  ".sh",
  ".zsh",
  ".bash",
  ".workflow",
  ".action",
]);

const BARE_FILE_EXTENSION_RE = /\.[A-Za-z0-9]{1,10}$/;

const BARE_LOCAL_PATH_CANDIDATE_RE =
  /(?:~[\\/][^\s<>"'()[\]{}，。；：、！？）］】」》]+|[A-Za-z]:[\\/][^\s<>"'()[\]{}，。；：、！？）］】」》]+|\/(?:Applications|Library|Users|Volumes|home|mnt|opt|private|srv|tmp|var)\/[^\s<>"'()[\]{}，。；：、！？）］】」》]+)/g;

const WINDOWS_LINK_DEST_RE =
  /(!?)\[([^\]\n]+)\]\(\s*(?:<([A-Za-z]:[\\/][^<>\n]+)>|([A-Za-z]:[\\/][^<>\s)\n]+))\s*\)/g;

const TRAILING_PUNCTUATION_RE = /[.,;:!?，。；：、！？）］】」》)]+$/;

function hasTraversalSegment(path: string): boolean {
  return path.split(/[\\/]/).some((segment) => segment === "..");
}

function hasSubpathBeyondPrefix(path: string): boolean {
  if (/^~[\\/]/.test(path)) {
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
    // Reject encoded separators or dot segments BEFORE `new URL()` normalizes them away.
    if (/%2f|%5c|%2e/i.test(raw) || hasTraversalSegment(raw)) return null;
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

/**
 * Validate and normalize a Markdown inline-code / link / bare-text local path
 * for safe local-file opening. Rejects dangerous URI schemes, UNC network
 * shares (SMB hash leak risk), path traversal (`..`), control characters, and
 * shell command fragments.
 */
export function extractClickableLocalFilePath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1024) return null;
  if (CONTROL_CHARS_RE.test(trimmed)) return null;
  if (SHELL_META_RE.test(trimmed) || CLI_FLAG_RE.test(trimmed)) return null;
  if (BLOCKED_URI_SCHEME_RE.test(trimmed)) return null;
  // Block UNC network paths (`\\host\share`) and protocol-relative URLs (`//host`).
  if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) return null;

  let candidate = trimmed;
  if (/^file:/i.test(candidate)) {
    const decoded = decodeSafeFileUrl(candidate);
    if (!decoded) return null;
    candidate = decoded;
  } else {
    const posixDrive = candidate.match(POSIX_WINDOWS_DRIVE_RE);
    if (posixDrive) {
      candidate = `${posixDrive[1]}:${posixDrive[2]}`;
    }
  }

  if (candidate.includes("://")) return null;
  if (CONTROL_CHARS_RE.test(candidate)) return null;

  candidate = stripLineColumnSuffix(candidate);
  if (!candidate || hasTraversalSegment(candidate)) return null;
  if (candidate.startsWith("\\\\") || candidate.startsWith("//")) return null;
  if (!isLikelyLocalFilePath(candidate)) return null;
  if (!hasSubpathBeyondPrefix(candidate)) return null;

  return candidate;
}

/**
 * Returns true when opening the file with the OS default handler could execute
 * code directly (e.g. `.exe`, `.bat`, `.ps1`, `.sh`, `.command`, `.app`).
 * Callers reveal such targets in the OS file manager instead of invoking `open::that`.
 */
export function isExecutableLocalPath(path: string): boolean {
  const cleaned = path.trim().replace(/[\\/]+$/, "");
  const lastSep = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  const base = lastSep >= 0 ? cleaned.slice(lastSep + 1) : cleaned;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return false;
  return EXECUTABLE_EXTENSIONS.has(base.slice(dot).toLowerCase());
}

/**
 * Convert Windows drive-letter Markdown link destinations (`[label](C:\a.pdf)`
 * or `[label](<C:/a.pdf>)`, excluding `![image]`) into POSIX-style `/C:/...`
 * paths so `rehype-sanitize` and `rehype-harden` keep them as relative links
 * instead of stripping the `c:` scheme before `MarkdownAnchor` runs.
 */
export function normalizeMarkdownLocalLinkDestinations(text: string): string {
  if (!text.includes("](")) return text;
  return text.replace(
    WINDOWS_LINK_DEST_RE,
    (
      match,
      bang: string,
      label: string,
      bracketedDrive: string | undefined,
      bareDrive: string | undefined,
    ) => {
      if (bang === "!") return match;
      const rawUrl = (bracketedDrive ?? bareDrive ?? "").trim();
      const driveMatch = rawUrl.match(WINDOWS_DRIVE_RE);
      if (!driveMatch || hasTraversalSegment(rawUrl)) return match;
      const posix = `/${driveMatch[1]}:${driveMatch[2]!.replace(/\\/g, "/")}`;
      return bracketedDrive || /\s/.test(posix)
        ? `[${label}](<${posix}>)`
        : `[${label}](${posix})`;
    },
  );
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
