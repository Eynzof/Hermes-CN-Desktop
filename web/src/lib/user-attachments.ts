import { formatBytes } from "@/lib/preview-rail";
import {
  findOutsideFenceMatchIndex,
  mapOutsideCodeFences,
  parseBracketMarkerOnlyLine,
  scanLeadingAtDirective,
  scanUserAttachedBracketTag,
  stripImageBlocksLinear,
  stripImageFullPreamblesLinear,
  stripWorkspaceBlocksLinear,
  updateFenceState,
  type FenceState,
  type ScannedAtDirective,
  type ScannedAttachmentKind,
} from "./user-attachments-scan";

export type UserAttachmentKind = ScannedAttachmentKind;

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

const IMAGE_ATTACHED_AT_RE = /\n?\[Image attached at: [^\]\n]+\]\n?(?:\[[^\]\n]*\])?\n?/g;
const IMAGE_FALLBACK_PREAMBLE_RE =
  /\n?\[The user attached an image(?: but analysis failed)?\.\]\n\[You can examine it with vision_analyze using image_url: [^\]\n]+\]\n?/g;
const LEGACY_IMAGE_BLOCK_RE = /^\s*\[User attached image: ([^\]\n]+)\]\n[\s\S]*$/;
const ATTACHED_CONTEXT_MARKER_RE = /(?:^|\n)--- Attached Context ---\s*\n/;
const CONTEXT_WARNINGS_MARKER_RE = /(?:^|\n)--- Context Warnings ---[\s\S]*$/;
const CONTEXT_REF_RE = /@(file|folder|url|image|tool|terminal):(?:"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|\S+)/g;
const FILE_DIRECTIVE_LINE_RE = /^@file:(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)\s*$/;
const FOLDER_DIRECTIVE_LINE_RE = /^@folder:(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)\s*$/;
const IMAGE_DIRECTIVE_LINE_RE = /^@image:(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)\s*$/gm;
const SCREENSHOT_PLACEHOLDER_LINE_RE = /^\[screenshot\]\s*$/gm;
const ATTACHED_CONTEXT_META_RE =
  /(@file:(?:"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|\S+))\s*\(([^)\n]+)\)/g;
const SIZE_TOKEN_RE = /^\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|TB)$/i;
const MIME_TOKEN_RE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i;
const BARE_FILE_EXT_RE = /\.[A-Za-z0-9]{1,10}$/;
const DESKTOP_ATTACHMENT_DIR = ".hermes/desktop-attachments/";

const ATTACHED_CONTEXT_PREVIEW_RE = /(?:^|\s)--- Attached Context ---[\s\S]*$/i;
const CONTEXT_WARNINGS_PREVIEW_RE = /(?:^|\s)--- Context Warnings ---[\s\S]*$/i;
const TRUNCATED_LOCAL_PATH_PREFIX_RE = /^(?:\/|~\/|[A-Za-z]:|\.hermes(?:[\\/]|$))/i;
const AT_DIRECTIVE_HINT_RE = /@(?:file|folder|image):/i;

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
  const trimmed = path.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("\\\\")) return false;
  return /^(?:\/|~\/|[A-Za-z]:[\\/])/.test(trimmed);
}

function isAbsoluteProfileAttachment(path: string): boolean {
  if (!/^(?:\/|[A-Za-z]:\/)/.test(path) || path.startsWith("//")) return false;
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

function isAttachedFileDirectivePath(
  ref: string,
  rawPath: string,
  options?: { inLeadingPreamble?: boolean; contextRefs?: ReadonlySet<string> },
): boolean {
  if (desktopAttachmentLabel(ref) !== null) return true;
  if (isAbsoluteLocalPath(rawPath)) return true;
  // Only treat bare `@file:name.ext` as a staged attachment when backed by Attached Context
  // or positioned strictly in the leading preamble (never mid-prose or code examples).
  if (
    rawPath &&
    !rawPath.includes("/") &&
    !rawPath.includes("\\") &&
    BARE_FILE_EXT_RE.test(rawPath) &&
    (options?.contextRefs?.has(ref) || options?.inLeadingPreamble)
  ) {
    return true;
  }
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
  const initial = (rawText ?? "").includes("\r")
    ? (rawText ?? "").replace(/\r\n?/g, "\n")
    : (rawText ?? "");

  let value = mapOutsideCodeFences(initial, (plain) => {
    let next = plain;
    if (next.includes("[Image attached at:")) {
      next = next.replace(IMAGE_ATTACHED_AT_RE, "");
    }
    if (next.includes("[The user attached an image")) {
      next = stripImageFullPreamblesLinear(next.replace(IMAGE_FALLBACK_PREAMBLE_RE, ""));
    }
    return stripWorkspaceBlocksLinear(next);
  });

  const contextMeta = new Map<string, { mimeType?: string; sizeText?: string }>();
  const contextRefs = new Set<string>();

  if (value.includes("--- Attached Context ---")) {
    const attachedContextHit = findOutsideFenceMatchIndex(value, ATTACHED_CONTEXT_MARKER_RE);
    if (attachedContextHit) {
      const contextSection = value.slice(attachedContextHit.index + attachedContextHit.matchLen);
      for (const [k, v] of parseAttachedContextMeta(contextSection)) {
        contextMeta.set(k, v);
      }
      for (const ref of contextSection.match(CONTEXT_REF_RE) ?? []) {
        contextRefs.add(ref);
      }
      value = value.slice(0, attachedContextHit.index);
    }
  }
  if (value.includes("--- Context Warnings ---")) {
    const contextWarningsHit = findOutsideFenceMatchIndex(value, CONTEXT_WARNINGS_MARKER_RE);
    if (contextWarningsHit) {
      value = value.slice(0, contextWarningsHit.index);
    }
  }

  const imageBlockLabels: string[] = [];
  if (value.includes("[Hermes UI Image]")) {
    value = mapOutsideCodeFences(value, (plain) => stripImageBlocksLinear(plain, imageBlockLabels));
  }

  const nativeImageLabels: string[] = [];
  if (value.includes("@image:")) {
    value = mapOutsideCodeFences(value, (plain) => {
      const paths = extractImageDirectivePaths(plain);
      if (paths.length === 0) return plain;
      for (const p of paths) nativeImageLabels.push(attachmentFileNameFromPath(p));
      return plain
        .replace(IMAGE_DIRECTIVE_LINE_RE, "")
        .replace(SCREENSHOT_PLACEHOLDER_LINE_RE, "");
    });
  }

  if (
    value.includes("[User attached image:") &&
    !value.trimStart().startsWith("```") &&
    !value.trimStart().startsWith("~~~")
  ) {
    value = stripLegacyImageContext(value, imageBlockLabels);
  }

  const extractedAttachments: UserMessageAttachment[] = [];
  const preservedMarkers: string[] = [];
  const hasLineCandidates =
    value.includes("@file:") ||
    value.includes("@folder:") ||
    value.includes("attached") ||
    value.includes("Attached") ||
    value.includes("ATTACHED");

  let text: string;
  if (!hasLineCandidates) {
    text = value.replace(/\n{3,}/g, "\n\n").trim();
  } else {
    const keptLines: string[] = [];
    let activeFence: FenceState | null = null;
    let seenProse = false;

    for (const line of value.split("\n")) {
      const nextFence = updateFenceState(line, activeFence);
      const inFence = activeFence !== null || nextFence !== null;
      activeFence = nextFence;

      if (inFence) {
        seenProse = true;
        keptLines.push(line);
        continue;
      }

      const trimmed = line.trim();
      if (!trimmed) {
        keptLines.push(line);
        continue;
      }

      const bracketTags = parseBracketMarkerOnlyLine(trimmed);
      if (bracketTags) {
        for (const tag of bracketTags) {
          extractedAttachments.push({
            kind: tag.kind,
            name: attachmentFileNameFromPath(tag.path),
            path: tag.path,
          });
          preservedMarkers.push(tag.raw);
        }
        continue;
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
          isAttachedFileDirectivePath(trimmed, rawPath, {
            inLeadingPreamble: !seenProse,
            contextRefs,
          });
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

      seenProse = true;
      keptLines.push(line);
    }

    text = keptLines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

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
  if (input.clientAttachments?.length) merged.push(...input.clientAttachments);
  if (input.extracted.length) merged.push(...input.extracted);
  if (!input.hasRenderedImages && input.imageLabels?.length) {
    for (const label of input.imageLabels) {
      if (label.trim()) merged.push({ kind: "image", name: label.trim() });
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

function shouldStripPreviewDirective(dir: ScannedAtDirective, inLeadingPreamble: boolean): boolean {
  const normalizedPath = dir.rawPath.replace(/\\/g, "/");
  if (dir.kind === "directory") {
    return (
      isAbsoluteLocalPath(dir.rawPath) ||
      normalizedPath.startsWith(".hermes/") ||
      (!dir.complete && TRUNCATED_LOCAL_PATH_PREFIX_RE.test(dir.rawPath.trim()))
    );
  }
  const canonicalFileRef = `@file:${normalizedPath}`;
  if (dir.kind === "image") {
    return (
      isAbsoluteLocalPath(dir.rawPath) ||
      normalizedPath.startsWith(".hermes/") ||
      desktopAttachmentLabel(canonicalFileRef) !== null ||
      isAttachedFileDirectivePath(canonicalFileRef, normalizedPath, { inLeadingPreamble }) ||
      (!dir.complete && TRUNCATED_LOCAL_PATH_PREFIX_RE.test(dir.rawPath.trim()))
    );
  }
  return (
    isAttachedFileDirectivePath(canonicalFileRef, normalizedPath, { inLeadingPreamble }) ||
    normalizedPath.startsWith(".hermes/") ||
    (!dir.complete && TRUNCATED_LOCAL_PATH_PREFIX_RE.test(dir.rawPath.trim()))
  );
}

/**
 * Strip ALL user attachment wire markers (`[User attached file: ...]`,
 * `[User attached directory: ...]`, `@file:...`, `@folder:...`, `@image:...`,
 * `--- Attached Context ---`) from title/preview strings, including SQLite-collapsed
 * single-line and truncated forms.
 */
export function sanitizeAttachmentMarkersForPreview(
  raw: string | null | undefined,
): PreviewAttachmentSummary {
  if (!raw) return { text: "", hasAttachments: false, attachments: [] };

  // Ultra-fast O(N) C++ substring guard so large non-attachment previews never enter scanners.
  const hasDirectiveHint = raw.includes("@") && AT_DIRECTIVE_HINT_RE.test(raw);
  if (
    !hasDirectiveHint &&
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

  let text = raw.includes("\r") ? raw.replace(/\r\n?/g, "\n") : raw;
  const ctxHit = findOutsideFenceMatchIndex(text, ATTACHED_CONTEXT_PREVIEW_RE);
  if (ctxHit) text = text.slice(0, ctxHit.index);
  const warnHit = findOutsideFenceMatchIndex(text, CONTEXT_WARNINGS_PREVIEW_RE);
  if (warnHit) text = text.slice(0, warnHit.index);

  // 1. Leading balanced `[User attached file|directory|image: ...]` markers and
  //    leading `@file:` / `@folder:` / `@image:` directives (handles SQLite newline
  //    collapse, nested brackets, quoted Windows/macOS paths, and truncated tails).
  const firstNonWs = text.search(/\S/);
  if (
    firstNonWs >= 0 &&
    !text.slice(firstNonWs).startsWith("```") &&
    !text.slice(firstNonWs).startsWith("~~~")
  ) {
    let pos = firstNonWs;
    let peeledLeading = false;
    let peeledImage = false;
    while (pos < text.length) {
      const tag = scanUserAttachedBracketTag(text, pos);
      if (tag) {
        hasAttachments = true;
        peeledLeading = true;
        if (tag.kind === "image") peeledImage = true;
        if (tag.complete) {
          const name = cleanTruncatedAttachmentPath(tag.path);
          if (name) attachments.push({ kind: tag.kind, name });
          pos = tag.end;
          while (pos < text.length && (text[pos] === " " || text[pos] === "\t" || text[pos] === "\n")) {
            pos += 1;
          }
          continue;
        }
        attachments.push({ kind: tag.kind, name: "" });
        pos = text.length;
        break;
      }

      const dir = scanLeadingAtDirective(text, pos);
      if (dir && shouldStripPreviewDirective(dir, true)) {
        hasAttachments = true;
        peeledLeading = true;
        if (dir.kind === "image") peeledImage = true;
        const name = dir.complete ? cleanTruncatedAttachmentPath(dir.rawPath) : "";
        attachments.push({ kind: dir.kind, name });
        pos = dir.end;
        while (pos < text.length && (text[pos] === " " || text[pos] === "\t" || text[pos] === "\n")) {
          pos += 1;
        }
        continue;
      }

      if (peeledImage && text.startsWith("[screenshot]", pos)) {
        const afterShot = pos + "[screenshot]".length;
        if (
          afterShot === text.length ||
          text[afterShot] === " " ||
          text[afterShot] === "\t" ||
          text[afterShot] === "\n"
        ) {
          pos = afterShot;
          while (pos < text.length && (text[pos] === " " || text[pos] === "\t" || text[pos] === "\n")) {
            pos += 1;
          }
          continue;
        }
      }

      break;
    }
    if (peeledLeading) text = text.slice(pos);
  }

  // 2. Remaining standalone marker lines outside fenced code blocks.
  if (text.includes("[") || (text.includes("@") && AT_DIRECTIVE_HINT_RE.test(text))) {
    const kept: string[] = [];
    let activeFence: FenceState | null = null;
    let seenProse = false;

    for (const line of text.split("\n")) {
      const nextFence = updateFenceState(line, activeFence);
      const inFence = activeFence !== null || nextFence !== null;
      activeFence = nextFence;

      if (inFence) {
        seenProse = true;
        kept.push(line);
        continue;
      }

      const t = line.trim();
      if (!t) {
        kept.push(line);
        continue;
      }

      if (t === "[screenshot]" && attachments.some((item) => item.kind === "image")) {
        continue;
      }

      if (t.startsWith("[")) {
        const wholeLineTags = parseBracketMarkerOnlyLine(t);
        if (wholeLineTags) {
          hasAttachments = true;
          for (const tag of wholeLineTags) {
            const name = cleanTruncatedAttachmentPath(tag.path);
            if (name) attachments.push({ kind: tag.kind, name });
          }
          continue;
        }
        const singleTag = scanUserAttachedBracketTag(t, 0);
        if (singleTag && !singleTag.complete) {
          hasAttachments = true;
          attachments.push({ kind: singleTag.kind, name: "" });
          continue;
        }
      }

      if (t.startsWith("@")) {
        const dir = scanLeadingAtDirective(t, 0);
        if (dir && dir.end === t.length && shouldStripPreviewDirective(dir, !seenProse)) {
          hasAttachments = true;
          const name = dir.complete ? cleanTruncatedAttachmentPath(dir.rawPath) : "";
          attachments.push({ kind: dir.kind, name });
          continue;
        }
      }

      seenProse = true;
      kept.push(line);
    }
    text = kept.join("\n");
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
  const first = attachments.find((item) => item.name) ?? attachments[0]!;
  const prefix = first.kind === "directory" ? "文件夹" : first.kind === "image" ? "图片" : "文件";
  const base = first.name ? `${prefix}：${first.name}` : `${prefix}对话`;
  return attachments.length === 1 ? base : `${base} 等 ${attachments.length} 项`;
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
  return segments.length <= 2 ? segments.join("/") : `…/${segments.slice(-2).join("/")}`;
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
