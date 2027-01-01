import { formatBytes } from "@/lib/preview-rail";

export type UserAttachmentKind = "file" | "directory" | "image";

export interface UserMessageAttachment {
  kind: UserAttachmentKind;
  name: string;
  /** Local or workspace path when available (used for click-to-preview, reveal, or subtitle). */
  path?: string;
  /** Preformatted size string (e.g. "29 B", "2.4 MB") from Composer or Attached Context. */
  sizeText?: string;
  /** Byte size when known from optimistic Composer payload. */
  size?: number;
  /** MIME type when known from Composer or Attached Context. */
  mimeType?: string;
}

export interface ParsedUserMessageContent {
  /** Clean prose text with workspace, image, file, and directory transport markers stripped. */
  text: string;
  /** Structured file & directory attachments (plus image fallbacks when image URLs are absent). */
  attachments: UserMessageAttachment[];
  /** Deduplicated image labels parsed from image transport blocks/directives. */
  imageLabels: string[];
  /** Original wire marker lines preserved so inline edit-resend never drops attachments. */
  preservedMarkers: string[];
}

export interface PreviewAttachmentSummary {
  /** Clean prose text with ALL workspace/image/file/directory transport markers stripped. */
  text: string;
  /** Whether any transport attachment marker (image/file/directory) was detected. */
  hasAttachments: boolean;
  /** Structured attachment descriptors for fallback title generation. */
  attachments: Array<{ kind: UserAttachmentKind; name: string }>;
}

const WORKSPACE_BLOCK_RE =
  /\n?\[Hermes UI Workspace\]\nworkspace=[^\n]*\ninstruction=[\s\S]*?\n\[\/Hermes UI Workspace\]\n?/g;
const IMAGE_BLOCK_RE =
  /\n?\[Hermes UI Image\]\nname=([^\n]*)\ndescription:\n[\s\S]*?\n\[\/Hermes UI Image\]\n?/g;
const IMAGE_ATTACHED_AT_RE = /\n?\[Image attached at: [^\]\n]+\]\n?(?:\[[^\]\n]*\])?\n?/g;
const IMAGE_FALLBACK_PREAMBLE_RE =
  /\n?\[The user attached an image(?: but analysis failed)?\.\]\n\[You can examine it with vision_analyze using image_url: [^\]\n]+\]\n?/g;
const IMAGE_FULL_PREAMBLE_RE =
  /\n?\[The user attached an image[\s\S]*?\]\n?\[(?:If you need a closer look,? use|You can examine it with) vision_analyze (?:with |using )?image_url: [^\]\n]+\]\n?/g;
const LEGACY_IMAGE_BLOCK_RE = /^\s*\[User attached image: ([^\]\n]+)\]\n[\s\S]*$/;
const ATTACHED_CONTEXT_MARKER_RE = /(?:^|\n)--- Attached Context ---\s*\n/;
const CONTEXT_WARNINGS_MARKER_RE = /(?:^|\n)--- Context Warnings ---[\s\S]*$/;
const CONTEXT_REF_RE = /@(file|folder|url|image|tool|terminal):(?:"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|\S+)/g;
const FILE_DIRECTIVE_LINE_RE = /^@file:(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)\s*$/;
const FOLDER_DIRECTIVE_LINE_RE = /^@folder:(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)\s*$/;
const IMAGE_DIRECTIVE_LINE_RE = /^@image:(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)\s*$/gm;
const USER_ATTACHED_DIRECTORY_LINE_RE = /^\[User attached directory:\s*([^\n]+)\]\s*$/;
const USER_ATTACHED_FILE_LINE_RE = /^\[User attached file:\s*([^\n]+)\]\s*$/;
const SCREENSHOT_PLACEHOLDER_LINE_RE = /^\[screenshot\]\s*$/gm;
const ATTACHED_CONTEXT_META_RE =
  /(@file:(?:"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|\S+))\s*\(([^)\n]+)\)/g;
const SIZE_TOKEN_RE = /^\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|TB)$/i;
const MIME_TOKEN_RE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i;
const DESKTOP_ATTACHMENT_DIR = ".hermes/desktop-attachments/";

// Preview/title sanitizer patterns (also handle SQLite newline collapse & truncation)
const INLINE_USER_ATTACHED_MARKER_RE =
  /\[User attached (file|directory|image):\s*([^\n\]]*?)\]/gi;
const TRUNCATED_USER_ATTACHED_TAIL_RE =
  /\[User attached (file|directory|image):\s*([^\n\]]*)$/i;
const LEADING_FILE_OR_FOLDER_DIRECTIVE_RE =
  /^[ \t]*@(file|folder):(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)(?:[ \t]+|\r?\n|$)/i;
const ATTACHED_CONTEXT_PREVIEW_RE = /(?:^|\s)--- Attached Context ---[\s\S]*$/i;
const CONTEXT_WARNINGS_PREVIEW_RE = /(?:^|\s)--- Context Warnings ---[\s\S]*$/i;

export function attachmentFileNameFromPath(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.split("/").pop() || path;
}

export function normalizeAttachmentRefPath(ref: string): string {
  const separator = ref.indexOf(":");
  let path = separator >= 0 ? ref.slice(separator + 1) : ref;
  const quote = path[0];
  if ((quote === "\"" || quote === "'" || quote === "`") && path.endsWith(quote)) {
    path = path.slice(1, -1);
  }
  return path.replace(/\\/g, "/");
}

function isAbsoluteLocalPath(path: string): boolean {
  return /^(?:\/|~\/|[A-Za-z]:[\\/]|\/\/)/.test(path.trim());
}

function isAbsoluteProfileAttachment(path: string): boolean {
  if (!/^(?:\/|[A-Za-z]:\/|\/\/)/.test(path)) return false;
  const parts = path.split("/").filter(Boolean);
  return parts.length >= 2 && parts[parts.length - 2] === "attachments";
}

export function desktopAttachmentLabel(ref: string): string | null {
  if (!ref.startsWith("@file:")) return null;
  const path = normalizeAttachmentRefPath(ref);
  if (
    !path.startsWith(DESKTOP_ATTACHMENT_DIR) &&
    !path.startsWith(".hermes/attachments/") &&
    // Core returns a relative ref when the workspace contains the managed profile.
    !/(?:^|\/)(?:hermes-home|profiles\/[^/]+)\/attachments\/[^/]+$/.test(path) &&
    !path.includes(`/${DESKTOP_ATTACHMENT_DIR}`) &&
    !isAbsoluteProfileAttachment(path)
  ) {
    return null;
  }
  return attachmentFileNameFromPath(path);
}

function isAttachedFileDirectivePath(ref: string, rawPath: string): boolean {
  if (desktopAttachmentLabel(ref) !== null) return true;
  if (isAbsoluteLocalPath(rawPath)) return true;
  // Bare filename staged by file.attach (e.g. `@file:report.pdf`) without nested relative folders.
  if (rawPath && !rawPath.includes("/") && !rawPath.includes("\\")) return true;
  return false;
}

function parseAttachedContextMeta(
  contextSection: string,
): Map<string, { mimeType?: string; sizeText?: string }> {
  const metaMap = new Map<string, { mimeType?: string; sizeText?: string }>();
  for (const match of contextSection.matchAll(ATTACHED_CONTEXT_META_RE)) {
    const ref = match[1]?.trim();
    const rawMeta = match[2]?.trim();
    if (!ref || !rawMeta) continue;
    const normalizedPath = normalizeAttachmentRefPath(ref);
    let mimeType: string | undefined;
    let sizeText: string | undefined;
    for (const token of rawMeta.split(",").map((part) => part.trim()).filter(Boolean)) {
      if (!mimeType && MIME_TOKEN_RE.test(token)) {
        mimeType = token.toLowerCase();
      } else if (!sizeText && SIZE_TOKEN_RE.test(token)) {
        sizeText = token;
      }
    }
    if (mimeType || sizeText) {
      metaMap.set(normalizedPath, { mimeType, sizeText });
    }
  }
  return metaMap;
}

function stripLegacyImageContext(value: string, labels: string[]): string {
  const match = value.match(LEGACY_IMAGE_BLOCK_RE);
  if (!match) return value;

  const label = match[1]?.trim();
  if (label) labels.push(label);

  const body = value.replace(/^\s*\[User attached image: [^\]\n]+\]\n/, "");
  const lastSeparator = body.lastIndexOf("\n\n");
  return lastSeparator >= 0 ? body.slice(lastSeparator + 2) : "";
}

function extractImageDirectivePaths(value: string): string[] {
  return [...value.matchAll(IMAGE_DIRECTIVE_LINE_RE)]
    .map((match) => normalizeAttachmentRefPath(`@image:${match[1] ?? ""}`))
    .filter(Boolean);
}

function dedupeUserAttachments(items: readonly UserMessageAttachment[]): UserMessageAttachment[] {
  const seen = new Set<string>();
  const result: UserMessageAttachment[] = [];
  for (const item of items) {
    const key = `${item.kind}:${(item.path ?? item.name).trim().toLowerCase()}`;
    if (!item.name.trim() || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

/**
 * Parse a user message's raw transport text into clean display prose + structured
 * file/directory/image attachments without altering wire protocol compatibility.
 */
export function extractUserMessageAttachments(
  rawText: string | null | undefined,
): ParsedUserMessageContent {
  const initial = (rawText ?? "").replace(/\r\n?/g, "\n");
  let value = initial
    .replace(IMAGE_ATTACHED_AT_RE, "")
    .replace(IMAGE_FALLBACK_PREAMBLE_RE, "")
    .replace(IMAGE_FULL_PREAMBLE_RE, "")
    .replace(WORKSPACE_BLOCK_RE, "");

  const contextMeta = new Map<string, { mimeType?: string; sizeText?: string }>();
  const contextRefs = new Set<string>();

  const attachedContextMatch = value.match(ATTACHED_CONTEXT_MARKER_RE);
  if (attachedContextMatch && attachedContextMatch.index !== undefined) {
    const contextSection = value.slice(attachedContextMatch.index + attachedContextMatch[0].length);
    for (const [k, v] of parseAttachedContextMeta(contextSection)) {
      contextMeta.set(k, v);
    }
    for (const ref of contextSection.match(CONTEXT_REF_RE) ?? []) {
      contextRefs.add(ref);
    }
    value = value.slice(0, attachedContextMatch.index);
  }
  value = value.replace(CONTEXT_WARNINGS_MARKER_RE, "");

  const imageBlockLabels: string[] = [];
  value = value.replace(IMAGE_BLOCK_RE, (_block, label: string) => {
    const trimmed = label.trim();
    if (trimmed) imageBlockLabels.push(trimmed);
    return "\n";
  });

  const nativeImagePaths = extractImageDirectivePaths(value);
  const nativeImageLabels = nativeImagePaths.map(attachmentFileNameFromPath);
  if (nativeImagePaths.length > 0) {
    value = value
      .replace(IMAGE_DIRECTIVE_LINE_RE, "")
      .replace(SCREENSHOT_PLACEHOLDER_LINE_RE, "");
  }

  value = stripLegacyImageContext(value, imageBlockLabels);

  const extractedAttachments: UserMessageAttachment[] = [];
  const preservedMarkers: string[] = [];
  const keptLines: string[] = [];

  for (const line of value.split("\n")) {
    const trimmed = line.trim();

    const dirMatch = USER_ATTACHED_DIRECTORY_LINE_RE.exec(trimmed);
    if (dirMatch) {
      const path = dirMatch[1]?.trim() ?? "";
      if (path) {
        extractedAttachments.push({
          kind: "directory",
          name: attachmentFileNameFromPath(path),
          path,
        });
        preservedMarkers.push(trimmed);
        continue;
      }
    }

    const fileBracketMatch = USER_ATTACHED_FILE_LINE_RE.exec(trimmed);
    if (fileBracketMatch) {
      const path = fileBracketMatch[1]?.trim() ?? "";
      if (path) {
        extractedAttachments.push({
          kind: "file",
          name: attachmentFileNameFromPath(path),
          path,
        });
        preservedMarkers.push(trimmed);
        continue;
      }
    }

    const folderDirectiveMatch = FOLDER_DIRECTIVE_LINE_RE.exec(trimmed);
    if (folderDirectiveMatch) {
      const rawPath = normalizeAttachmentRefPath(`@folder:${folderDirectiveMatch[1] ?? ""}`);
      if (rawPath && isAbsoluteLocalPath(rawPath)) {
        extractedAttachments.push({
          kind: "directory",
          name: attachmentFileNameFromPath(rawPath),
          path: rawPath,
        });
        preservedMarkers.push(trimmed);
        continue;
      }
    }

    const fileDirectiveMatch = FILE_DIRECTIVE_LINE_RE.exec(trimmed);
    if (fileDirectiveMatch) {
      const rawPath = normalizeAttachmentRefPath(trimmed);
      const desktopName = desktopAttachmentLabel(trimmed);
      const shouldExtract =
        desktopName !== null ||
        (contextRefs.has(trimmed) && desktopName !== null) ||
        isAttachedFileDirectivePath(trimmed, rawPath);
      if (shouldExtract && rawPath) {
        const meta = contextMeta.get(rawPath);
        extractedAttachments.push({
          kind: "file",
          name: desktopName ?? attachmentFileNameFromPath(rawPath),
          path: rawPath,
          ...(meta?.mimeType ? { mimeType: meta.mimeType } : {}),
          ...(meta?.sizeText ? { sizeText: meta.sizeText } : {}),
        });
        preservedMarkers.push(trimmed);
        continue;
      }
    }

    keptLines.push(line);
  }

  const text = keptLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const imageLabels = [
    ...new Set(imageBlockLabels.length > 0 ? imageBlockLabels : nativeImageLabels),
  ];

  return {
    text,
    attachments: dedupeUserAttachments(extractedAttachments),
    imageLabels,
    preservedMarkers,
  };
}

/**
 * Merge extracted wire attachments, optimistic client attachments, and unresolved
 * legacy image labels (skipping image labels that already have a rendered image entry).
 */
export function resolveDisplayedUserAttachments(input: {
  extracted: readonly UserMessageAttachment[];
  clientAttachments?: readonly UserMessageAttachment[];
  imageLabels?: readonly string[];
  hasRenderedImages?: boolean;
}): UserMessageAttachment[] {
  const merged: UserMessageAttachment[] = [];
  if (input.clientAttachments?.length) {
    merged.push(...input.clientAttachments);
  }
  if (input.extracted.length) {
    merged.push(...input.extracted);
  }
  // If a legacy message carried image markers but no renderable image URLs were recovered,
  // still display crisp image attachment cards instead of silently dropping them.
  if (!input.hasRenderedImages && input.imageLabels?.length) {
    for (const label of input.imageLabels) {
      if (label.trim()) {
        merged.push({ kind: "image", name: label.trim() });
      }
    }
  }
  return dedupeUserAttachments(merged);
}

/**
 * Prepend preserved raw attachment wire markers when saving an inline edited user
 * message so editing prose never drops attached files or directories.
 */
export function composeEditedMessageWithMarkers(
  nextText: string,
  preservedMarkers?: readonly string[],
): string {
  const cleanText = nextText.trim();
  if (!preservedMarkers?.length) return cleanText;
  const missing = preservedMarkers.filter((marker) => marker && !cleanText.includes(marker));
  if (missing.length === 0) return cleanText;
  return cleanText ? `${missing.join("\n\n")}\n\n${cleanText}` : missing.join("\n\n");
}

function cleanTruncatedAttachmentPath(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/(?:\.{3}|…)+$/, "")
    .trim();
  if (!trimmed) return "";
  const name = attachmentFileNameFromPath(trimmed).trim();
  return name && name !== "." && name !== ".." ? name : "";
}

/**
 * Strip ALL user attachment wire markers (`[User attached file: ...]`,
 * `[User attached directory: ...]`, `@file:...`, `@folder:...`, `--- Attached Context ---`)
 * from title/preview strings, including SQLite-collapsed single-line and truncated forms.
 */
export function sanitizeAttachmentMarkersForPreview(
  raw: string | null | undefined,
): PreviewAttachmentSummary {
  if (!raw) return { text: "", hasAttachments: false, attachments: [] };

  // Ultra-fast O(N) C++ substring guard so large non-attachment previews never enter regexes.
  if (
    !raw.includes("@file:") &&
    !raw.includes("@folder:") &&
    !raw.includes("---") &&
    !raw.includes("attached") &&
    !raw.includes("Attached") &&
    !raw.includes("ATTACHED") &&
    !raw.includes("Context Warnings")
  ) {
    return { text: raw, hasAttachments: false, attachments: [] };
  }

  const attachments: Array<{ kind: UserAttachmentKind; name: string }> = [];
  let hasAttachments = false;

  let text = (raw.includes("\r") ? raw.replace(/\r\n?/g, "\n") : raw)
    .replace(ATTACHED_CONTEXT_PREVIEW_RE, "")
    .replace(CONTEXT_WARNINGS_PREVIEW_RE, "");

  // 1. Standalone or leading/inline `[User attached file|directory|image: ...]` blocks.
  //    Keep ordinary prose like `请不要输出 [User attached directory: foo] 这样的标记` untouched
  //    only when non-marker prose precedes the tag.
  const firstNonWs = text.search(/\S/);
  if (firstNonWs >= 0) {
    const leadSlice = text.slice(firstNonWs);
    if (/^\[User attached (?:file|directory|image):/i.test(leadSlice)) {
      let cursor = leadSlice;
      while (true) {
        const leadingLineMatch =
          /^\[User attached (file|directory|image):\s*([^\n]+)\](?=[ \t]*(?:\n|$))(?:[ \t]*\n+|[ \t]*$)/i.exec(
            cursor,
          );
        if (leadingLineMatch) {
          hasAttachments = true;
          const kind = leadingLineMatch[1]!.toLowerCase() as UserAttachmentKind;
          const name = cleanTruncatedAttachmentPath(leadingLineMatch[2] ?? "");
          if (name) attachments.push({ kind, name });
          cursor = cursor.slice(leadingLineMatch[0].length);
          continue;
        }
        const leadingMatch =
          /^\[User attached (file|directory|image):\s*([^\n\]]*?)\](?:[ \t]+|$)/i.exec(cursor);
        if (leadingMatch) {
          hasAttachments = true;
          const kind = leadingMatch[1]!.toLowerCase() as UserAttachmentKind;
          const name = cleanTruncatedAttachmentPath(leadingMatch[2] ?? "");
          if (name) attachments.push({ kind, name });
          cursor = cursor.slice(leadingMatch[0].length);
          continue;
        }
        const truncMatch = TRUNCATED_USER_ATTACHED_TAIL_RE.exec(cursor);
        if (truncMatch && truncMatch.index === 0) {
          hasAttachments = true;
          const kind = truncMatch[1]!.toLowerCase() as UserAttachmentKind;
          attachments.push({ kind, name: "" });
          cursor = "";
        }
        break;
      }
      text = cursor;
    } else {
      // Also strip standalone bracket marker lines that appear on their own lines (e.g. after workspace block).
      const lines = text.split("\n");
      const kept: string[] = [];
      for (const line of lines) {
        const t = line.trim();
        const m = /^\[User attached (file|directory|image):\s*([^\n]+)\]$/i.exec(t);
        if (m) {
          hasAttachments = true;
          const kind = m[1]!.toLowerCase() as UserAttachmentKind;
          const name = cleanTruncatedAttachmentPath(m[2] ?? "");
          if (name) attachments.push({ kind, name });
          continue;
        }
        const trunc = TRUNCATED_USER_ATTACHED_TAIL_RE.exec(t);
        if (trunc && trunc.index === 0) {
          hasAttachments = true;
          const kind = trunc[1]!.toLowerCase() as UserAttachmentKind;
          attachments.push({ kind, name: "" });
          continue;
        }
        kept.push(line);
      }
      text = kept.join("\n");
    }
  }

  // 2. Leading `@file:...` / `@folder:...` directives (handles both multiline and SQLite-collapsed single-line previews).
  while (true) {
    const match = LEADING_FILE_OR_FOLDER_DIRECTIVE_RE.exec(text);
    if (!match) break;
    const directiveKind = match[1]!.toLowerCase() === "folder" ? "directory" : "file";
    const fullRef = `@${match[1]!.toLowerCase()}:${match[2]!}`;
    const rawPath = normalizeAttachmentRefPath(fullRef);
    const shouldStrip =
      directiveKind === "directory"
        ? isAbsoluteLocalPath(rawPath) || rawPath.startsWith(".hermes/")
        : isAttachedFileDirectivePath(fullRef, rawPath);
    if (!shouldStrip) break;
    hasAttachments = true;
    const name = cleanTruncatedAttachmentPath(rawPath);
    if (name) attachments.push({ kind: directiveKind, name });
    text = text.slice(match[0].length);
  }

  // Also check remaining standalone lines for attached `@file:` / `@folder:` markers.
  if (text.includes("@file:") || text.includes("@folder:")) {
    const kept: string[] = [];
    for (const line of text.split("\n")) {
      const t = line.trim();
      const fm = FILE_DIRECTIVE_LINE_RE.exec(t);
      if (fm) {
        const rawPath = normalizeAttachmentRefPath(t);
        if (isAttachedFileDirectivePath(t, rawPath)) {
          hasAttachments = true;
          const name = cleanTruncatedAttachmentPath(rawPath);
          if (name) attachments.push({ kind: "file", name });
          continue;
        }
      }
      const dm = FOLDER_DIRECTIVE_LINE_RE.exec(t);
      if (dm) {
        const rawPath = normalizeAttachmentRefPath(t);
        if (isAbsoluteLocalPath(rawPath)) {
          hasAttachments = true;
          const name = cleanTruncatedAttachmentPath(rawPath);
          if (name) attachments.push({ kind: "directory", name });
          continue;
        }
      }
      kept.push(line);
    }
    text = kept.join("\n");
  }

  // Strip any remaining complete bracket markers when preceded only by whitespace/other stripped markers.
  if (!hasAttachments && INLINE_USER_ATTACHED_MARKER_RE.test(text.trim())) {
    const onlyMarkers = text.trim().replace(INLINE_USER_ATTACHED_MARKER_RE, "").trim();
    if (!onlyMarkers) {
      for (const m of text.matchAll(INLINE_USER_ATTACHED_MARKER_RE)) {
        hasAttachments = true;
        const kind = m[1]!.toLowerCase() as UserAttachmentKind;
        const name = cleanTruncatedAttachmentPath(m[2] ?? "");
        if (name) attachments.push({ kind, name });
      }
      text = "";
    }
  }

  return {
    text: text.replace(/\n{3,}/g, "\n\n").trim(),
    hasAttachments,
    attachments,
  };
}

/** Concise human-readable Chinese fallback title/summary for attachment-only messages. */
export function formatAttachmentFallbackSummary(
  attachments: readonly { kind: UserAttachmentKind; name: string }[],
): string {
  if (attachments.length === 0) return "";
  const first = attachments[0]!;
  const prefix =
    first.kind === "directory"
      ? "文件夹"
      : first.kind === "image"
        ? "图片"
        : "文件";
  const base = first.name ? `${prefix}：${first.name}` : `${prefix}对话`;
  if (attachments.length === 1) return base;
  return `${base} 等 ${attachments.length} 项`;
}

export function formatAttachmentBytes(size?: number): string {
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) return "";
  return formatBytes(size);
}

/** Compact parent directory hint for local paths (e.g. `~/Projects` or `Downloads`). */
export function compactAttachmentParentPath(path?: string): string {
  if (!path) return "";
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash <= 0) return "";
  const parent = normalized.slice(0, lastSlash);
  if (
    parent.includes(".hermes/desktop-attachments") ||
    parent.includes(".hermes/attachments") ||
    /(?:^|\/)(?:hermes-home|profiles\/[^/]+)\/attachments$/.test(parent)
  ) {
    return "";
  }
  const homeMatch = /^\/(?:Users|home)\/[^/]+(\/.*)?$/.exec(parent);
  if (homeMatch) {
    const rest = homeMatch[1] ?? "";
    if (!rest) return "~";
    const segments = rest.split("/").filter(Boolean);
    return segments.length <= 2 ? `~/${segments.join("/")}` : `~/…/${segments.at(-1)}`;
  }
  const segments = parent.split("/").filter(Boolean);
  if (segments.length === 0) return "";
  if (segments.length <= 2) return segments.join("/");
  return `…/${segments.slice(-2).join("/")}`;
}

function isUserAttachmentRecord(value: unknown): value is UserMessageAttachment {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    (rec.kind === "file" || rec.kind === "directory" || rec.kind === "image") &&
    typeof rec.name === "string" &&
    rec.name.trim().length > 0
  );
}

export function readMetadataUserAttachments(
  metadata: Record<string, unknown> | undefined,
): UserMessageAttachment[] {
  const raw = metadata?.clientAttachments;
  if (!Array.isArray(raw)) return [];
  return raw.filter(isUserAttachmentRecord);
}

export function readMetadataStringList(
  metadata: Record<string, unknown> | undefined,
  key: "clientAttachmentMarkers" | "clientImageLabels",
): string[] {
  const raw = metadata?.[key];
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

