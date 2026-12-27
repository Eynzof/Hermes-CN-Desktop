import { isArtifactKind, type ArtifactKind } from "@hermes/protocol";
import type { ChatMessage, ChatToolItem } from "./chat-types";

export const PUBLISH_ARTIFACT_TOOL_NAME = "publish_artifact";

export interface PublishedArtifactItem {
  toolId: string;
  slug: string;
  title: string;
  kind: ArtifactKind;
  version: number | null;
  entryFile: string | null;
  fileCount: number | null;
  sizeBytes: number | null;
  summary: string | null;
  created: boolean | null;
}

export interface PendingPublishedArtifact {
  toolId: string;
  title: string;
  kind: ArtifactKind | null;
}

export interface ExtractedPublishedArtifacts {
  published: PublishedArtifactItem[];
  pending: PendingPublishedArtifact[];
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asPositiveInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const truncated = Math.trunc(value);
  return truncated >= 1 ? truncated : null;
}

function asNonNegativeInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const truncated = Math.trunc(value);
  return truncated >= 0 ? truncated : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function tryParseJsonObject(value: unknown): Record<string, unknown> | null {
  const direct = asRecord(value);
  if (direct) return direct;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

function inferKindFromEntryFile(entryFile: string | null): ArtifactKind | null {
  if (!entryFile) return null;
  const lower = entryFile.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "page";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".svg")) return "svg";
  if (lower.endsWith(".pdf")) return "pdf";
  if (/\.(?:png|jpe?g|gif|webp|avif|bmp)$/.test(lower)) return "image";
  return null;
}

export function isPublishArtifactToolName(name: string | undefined): boolean {
  return typeof name === "string" && name.trim().toLowerCase() === PUBLISH_ARTIFACT_TOOL_NAME;
}

/**
 * Parse a `publish_artifact` tool result (either a decoded object or a JSON string).
 * Returns `null` when the payload represents a failure or lacks a valid `slug`.
 */
export function parsePublishArtifactOutput(
  output: unknown,
  args?: Record<string, unknown>,
): Omit<PublishedArtifactItem, "toolId"> | null {
  const record = tryParseJsonObject(output);
  if (!record) return null;

  if (record.ok === false || record.success === false) return null;
  if (asNonEmptyString(record.error)) return null;

  const slug = asNonEmptyString(record.slug);
  if (!slug) return null;

  const entryFile =
    asNonEmptyString(record.entry_file) ??
    asNonEmptyString(record.entryFile) ??
    asNonEmptyString(args?.entry_file) ??
    null;

  const rawKind = record.kind ?? args?.kind;
  const kind: ArtifactKind = isArtifactKind(rawKind)
    ? rawKind
    : inferKindFromEntryFile(entryFile) ?? "files";

  const title =
    asNonEmptyString(record.title) ??
    asNonEmptyString(args?.title) ??
    slug;

  const version =
    asPositiveInt(record.current_version) ??
    asPositiveInt(record.version) ??
    null;

  const fileCount =
    asNonNegativeInt(record.file_count) ??
    asNonNegativeInt(record.fileCount) ??
    null;

  const sizeBytes =
    asNonNegativeInt(record.size_bytes) ??
    asNonNegativeInt(record.sizeBytes) ??
    null;

  const summary =
    asNonEmptyString(record.summary) ??
    asNonEmptyString(args?.summary) ??
    null;

  const created = typeof record.created === "boolean" ? record.created : null;

  return {
    slug,
    title,
    kind,
    version,
    entryFile,
    fileCount,
    sizeBytes,
    summary,
    created,
  };
}

function collectMessageTools(message: Pick<ChatMessage, "tools" | "blocks">): ChatToolItem[] {
  if (message.blocks?.length) {
    const tools: ChatToolItem[] = [];
    for (const block of message.blocks) {
      if (block.type === "tool") tools.push(block.tool);
    }
    return tools;
  }
  return message.tools ?? [];
}

/**
 * Extract all completed and in-flight `publish_artifact` entries from a chat message.
 * Deduplicates completed items by `(slug, version)` while preserving chronological order.
 */
export function extractPublishedArtifacts(
  message: Pick<ChatMessage, "tools" | "blocks">,
): ExtractedPublishedArtifacts {
  const tools = collectMessageTools(message);
  if (tools.length === 0) return { published: [], pending: [] };

  const published: PublishedArtifactItem[] = [];
  const pending: PendingPublishedArtifact[] = [];
  const seen = new Set<string>();

  for (const tool of tools) {
    if (!isPublishArtifactToolName(tool.name)) continue;

    if (tool.status === "running") {
      const title =
        asNonEmptyString(tool.arguments?.title) ??
        asNonEmptyString(tool.arguments?.slug) ??
        asNonEmptyString(tool.context) ??
        "正在生成产物";
      const kind = isArtifactKind(tool.arguments?.kind) ? tool.arguments.kind : null;
      pending.push({ toolId: tool.tool_id, title, kind });
      continue;
    }

    if (tool.status === "error" || asNonEmptyString(tool.error)) continue;

    const parsed = parsePublishArtifactOutput(tool.summary ?? tool.preview, tool.arguments);
    if (!parsed) continue;

    const dedupeKey = `${parsed.slug}\0${parsed.version ?? ""}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    published.push({
      toolId: tool.tool_id,
      ...parsed,
    });
  }

  return { published, pending };
}
