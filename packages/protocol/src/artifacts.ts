import { z } from "zod";

// Artifact 产物资料库 MVP（含 Slides）协议层类型与校验。
//
// 严格对齐冻结契约 `artifact-mvp-contract.md`：
// - Core HTTP JSON 使用 `snake_case`；
// - Desktop Tauri IPC (`ArtifactSandboxInfo`) 使用 `camelCase`；
// - 所有服务端响应 schema 使用 `.passthrough()`，兼容后续内核新增字段。

export const ARTIFACT_KINDS = [
  "page",
  "markdown",
  "slides",
  "files",
  "svg",
  "code",
  "image",
  "pdf",
  "link",
] as const;
export const ArtifactKind = z.enum(ARTIFACT_KINDS);
export type ArtifactKind = z.infer<typeof ArtifactKind>;

export const ARTIFACT_SOURCES = ["published", "auto"] as const;
export const ArtifactSource = z.enum(ARTIFACT_SOURCES);
export type ArtifactSource = z.infer<typeof ArtifactSource>;

export const ARTIFACT_DEFAULT_ENTRY_FILES = {
  page: "index.html",
  markdown: "doc.md",
  slides: "slides.md",
  files: "asset.json",
  svg: "graphic.svg",
  code: "snippet.txt",
} as const satisfies Partial<Record<ArtifactKind, string>>;

export const ARTIFACT_WS_EVENT_TYPES = [
  "artifact.created",
  "artifact.updated",
  "artifact.deleted",
] as const;
export const ArtifactWsEventType = z.enum(ARTIFACT_WS_EVENT_TYPES);
export type ArtifactWsEventType = z.infer<typeof ArtifactWsEventType>;

export const ARTIFACT_CONTENT_ENCODINGS = ["utf-8", "base64"] as const;
export const ArtifactContentEncoding = z.enum(ARTIFACT_CONTENT_ENCODINGS);
export type ArtifactContentEncoding = z.infer<typeof ArtifactContentEncoding>;

export const ARTIFACT_WRITE_MODES = ["replace", "patch"] as const;
export const ArtifactWriteMode = z.enum(ARTIFACT_WRITE_MODES);
export type ArtifactWriteMode = z.infer<typeof ArtifactWriteMode>;

export const ARTIFACT_THEME_MODES = ["light", "dark"] as const;
export const ArtifactThemeMode = z.enum(ARTIFACT_THEME_MODES);
export type ArtifactThemeMode = z.infer<typeof ArtifactThemeMode>;

const SAFE_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HEX_NONCE_32_PATTERN = /^[0-9a-fA-F]{32}$/;

/** Check whether a value is a known `ArtifactKind`. */
export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === "string" && (ARTIFACT_KINDS as readonly string[]).includes(value);
}

/** Check whether a value is a known `ArtifactSource`. */
export function isArtifactSource(value: unknown): value is ArtifactSource {
  return typeof value === "string" && (ARTIFACT_SOURCES as readonly string[]).includes(value);
}

/**
 * Validate an artifact slug: non-empty ASCII `[A-Za-z0-9._-]`, cannot be `.` / `..`,
 * and cannot contain `..` or path separators.
 */
export function isSafeArtifactSlug(slug: string): boolean {
  if (!SAFE_SLUG_PATTERN.test(slug)) return false;
  if (slug === "." || slug === ".." || slug.includes("..")) return false;
  return true;
}

/**
 * Validate a relative POSIX artifact file path (`/` separated, no leading `/`,
 * no empty segments, no `.` or `..`, no backslashes, no NUL or control chars).
 */
export function isSafeArtifactRelativePath(path: string): boolean {
  if (path.length === 0 || path.length > 1024) return false;
  if (path.startsWith("/") || path.endsWith("/")) return false;
  if (path.includes("\\") || path.includes("\0")) return false;
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  const segments = path.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === ".." || segment.includes("..")) {
      return false;
    }
  }
  return true;
}

const SafeArtifactSlug = z.string().min(1).refine(isSafeArtifactSlug, {
  message: "Invalid artifact slug",
});

const SafeArtifactRelativePath = z.string().min(1).refine(isSafeArtifactRelativePath, {
  message: "Artifact file path must be a safe relative POSIX path",
});

// ── Core Artifact Entity Schemas ──────────────────────────────────────

export const ArtifactSummary = z
  .object({
    slug: SafeArtifactSlug,
    title: z.string(),
    kind: ArtifactKind,
    source: ArtifactSource,
    icon: z.string().nullable().default(null),
    summary: z.string().nullable().default(null),
    project: z.string().nullable().default(null),
    session_id: z.string().nullable().default(null),
    session_title: z.string().nullable().default(null),
    profile: z.string().nullable().default(null),
    entry_file: z.string(),
    file_path: z.string().nullable().default(null),
    url: z.string().nullable().default(null),
    language: z.string().nullable().default(null),
    current_version: z.number().int().min(1),
    version_count: z.number().int().min(1),
    size_bytes: z.number().int().nonnegative(),
    file_count: z.number().int().nonnegative(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .passthrough();
export type ArtifactSummary = z.infer<typeof ArtifactSummary>;

export const ArtifactVersionSummary = z
  .object({
    version: z.number().int().min(1),
    label: z.string().nullable().default(null),
    entry_file: z.string(),
    file_count: z.number().int().nonnegative(),
    size_bytes: z.number().int().nonnegative(),
    sha256: z.string(),
    created_at: z.string(),
  })
  .passthrough();
export type ArtifactVersionSummary = z.infer<typeof ArtifactVersionSummary>;

export const ArtifactFileEntry = z
  .object({
    path: SafeArtifactRelativePath,
    mime_type: z.string(),
    size_bytes: z.number().int().nonnegative(),
    sha256: z.string(),
  })
  .passthrough();
export type ArtifactFileEntry = z.infer<typeof ArtifactFileEntry>;

export const ArtifactDetail = ArtifactSummary.extend({
  versions: z.array(ArtifactVersionSummary),
  current_files: z.array(ArtifactFileEntry),
}).passthrough();
export type ArtifactDetail = z.infer<typeof ArtifactDetail>;

// ── Core REST Response Schemas ────────────────────────────────────────

export const ArtifactListResponse = z
  .object({
    items: z.array(ArtifactSummary),
    total: z.number().int().nonnegative(),
    projects: z.array(z.string()).default([]),
    counts_by_kind: z.record(z.string(), z.number().int().nonnegative()).default({}),
    indexed_at: z.string().nullable().default(null),
  })
  .passthrough();
export type ArtifactListResponse = z.infer<typeof ArtifactListResponse>;

export const ArtifactVersionsResponse = z
  .object({
    slug: SafeArtifactSlug,
    current_version: z.number().int().min(1),
    versions: z.array(ArtifactVersionSummary),
  })
  .passthrough();
export type ArtifactVersionsResponse = z.infer<typeof ArtifactVersionsResponse>;

export const ArtifactContentResponse = z
  .object({
    slug: SafeArtifactSlug,
    version: z.number().int().min(1),
    path: z.string().min(1),
    mime_type: z.string(),
    size_bytes: z.number().int().nonnegative(),
    encoding: ArtifactContentEncoding,
    content: z.string(),
    sha256: z.string(),
  })
  .passthrough();
export type ArtifactContentResponse = z.infer<typeof ArtifactContentResponse>;

export const DeleteArtifactResponse = z
  .object({
    deleted: z.boolean(),
    slug: SafeArtifactSlug,
  })
  .passthrough();
export type DeleteArtifactResponse = z.infer<typeof DeleteArtifactResponse>;

export const ReindexArtifactsResponse = z
  .object({
    scanned_sessions: z.number().int().nonnegative(),
    indexed_artifacts: z.number().int().nonnegative(),
    duration_ms: z.number().nonnegative(),
  })
  .passthrough();
export type ReindexArtifactsResponse = z.infer<typeof ReindexArtifactsResponse>;

export const ArtifactVersionConflictError = z
  .object({
    error: z.literal("version_conflict"),
    current_version: z.number().int().min(1),
  })
  .passthrough();
export type ArtifactVersionConflictError = z.infer<typeof ArtifactVersionConflictError>;

// ── Core REST Request Schemas ─────────────────────────────────────────

export const ArtifactFileInput = z.object({
  as: SafeArtifactRelativePath,
  content: z.string().optional(),
  content_base64: z.string().optional(),
  mime_type: z.string().optional(),
});
export type ArtifactFileInput = z.infer<typeof ArtifactFileInput>;

export const CreateArtifactRequest = z.object({
  slug: SafeArtifactSlug.optional(),
  base_version: z.number().int().min(1).optional(),
  title: z.string().min(1),
  kind: ArtifactKind,
  source: ArtifactSource.optional(),
  icon: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  project: z.string().nullable().optional(),
  session_id: z.string().nullable().optional(),
  session_title: z.string().nullable().optional(),
  profile: z.string().nullable().optional(),
  label: z.string().nullable().optional(),
  entry_file: SafeArtifactRelativePath.optional(),
  file_path: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  content: z.string().optional(),
  content_base64: z.string().optional(),
  files: z.array(ArtifactFileInput).optional(),
  mode: ArtifactWriteMode.optional(),
  remove: z.array(SafeArtifactRelativePath).optional(),
  language: z.string().nullable().optional(),
  content_hash: z.string().optional(),
});
export type CreateArtifactRequest = z.infer<typeof CreateArtifactRequest>;

export const ArtifactTextEdit = z.object({
  old_text: z.string().min(1),
  new_text: z.string(),
});
export type ArtifactTextEdit = z.infer<typeof ArtifactTextEdit>;

export const EditArtifactRequest = z.object({
  base_version: z.number().int().min(1),
  path: SafeArtifactRelativePath.optional(),
  edits: z.array(ArtifactTextEdit).min(1),
  title: z.string().min(1).optional(),
  label: z.string().nullable().optional(),
  project: z.string().nullable().optional(),
});
export type EditArtifactRequest = z.infer<typeof EditArtifactRequest>;

export const UpdateArtifactMetaRequest = z.object({
  title: z.string().min(1).optional(),
  project: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
});
export type UpdateArtifactMetaRequest = z.infer<typeof UpdateArtifactMetaRequest>;

export const ReindexArtifactsRequest = z.object({
  full: z.boolean().optional(),
});
export type ReindexArtifactsRequest = z.infer<typeof ReindexArtifactsRequest>;

// ── Desktop Sandbox & Theme Bridge Schemas ────────────────────────────

export const ArtifactSandboxInfo = z.object({
  baseUrl: z.string().url(),
  nonce: z.string().regex(HEX_NONCE_32_PATTERN, "Sandbox nonce must be 32 hex characters").optional(),
  profile: z.string().min(1).optional(),
  slug: SafeArtifactSlug.optional(),
  version: z.number().int().positive().optional(),
  pureOffline: z.boolean(),
});
export type ArtifactSandboxInfo = z.infer<typeof ArtifactSandboxInfo>;

export const ArtifactThemeTokens = z.object({
  bg: z.string().optional(),
  fg: z.string().optional(),
  surface: z.string().optional(),
  accent: z.string().optional(),
  border: z.string().optional(),
});
export type ArtifactThemeTokens = z.infer<typeof ArtifactThemeTokens>;

export const ArtifactThemeMessage = z.object({
  type: z.literal("hermes:theme"),
  mode: ArtifactThemeMode,
  theme: z.string().min(1),
  tokens: ArtifactThemeTokens.optional(),
});
export type ArtifactThemeMessage = z.infer<typeof ArtifactThemeMessage>;

// ── Gateway WS Event Schema ───────────────────────────────────────────

export const ArtifactWsEventPayload = z
  .object({
    slug: SafeArtifactSlug,
    title: z.string(),
    kind: ArtifactKind,
    source: ArtifactSource,
    current_version: z.number().int().min(1),
    session_id: z.string().nullable().default(null),
    updated_at: z.string(),
  })
  .passthrough();
export type ArtifactWsEventPayload = z.infer<typeof ArtifactWsEventPayload>;

export const ArtifactWsEvent = z
  .object({
    type: ArtifactWsEventType,
    session_id: z.string().nullable().optional(),
    payload: ArtifactWsEventPayload,
  })
  .passthrough();
export type ArtifactWsEvent = z.infer<typeof ArtifactWsEvent>;

// ── Validation & URL Helpers ──────────────────────────────────────────

export function isArtifactWsEvent(value: unknown): value is ArtifactWsEvent {
  return ArtifactWsEvent.safeParse(value).success;
}

export function parseArtifactSummary(value: unknown): ArtifactSummary {
  return ArtifactSummary.parse(value);
}

export function parseArtifactDetail(value: unknown): ArtifactDetail {
  return ArtifactDetail.parse(value);
}

export function parseArtifactListResponse(value: unknown): ArtifactListResponse {
  return ArtifactListResponse.parse(value);
}

export function parseArtifactContentResponse(value: unknown): ArtifactContentResponse {
  return ArtifactContentResponse.parse(value);
}

export function parseArtifactSandboxInfo(value: unknown): ArtifactSandboxInfo {
  return ArtifactSandboxInfo.parse(value);
}

export function parseArtifactWsEvent(value: unknown): ArtifactWsEvent {
  return ArtifactWsEvent.parse(value);
}

export interface ArtifactSandboxUrlOptions {
  profile?: string | null;
  slug: string;
  version: number;
  path: string;
  mode?: ArtifactThemeMode;
  theme?: string;
}

/**
 * Build a validated loopback sandbox preview URL:
 * `http://127.0.0.1:<port>/p/<nonce>/<path>?mode=...&theme=...`
 */
export function buildArtifactSandboxUrl(
  info: ArtifactSandboxInfo,
  options: ArtifactSandboxUrlOptions,
): string {
  const validInfo = ArtifactSandboxInfo.parse(info);
  if (!isSafeArtifactSlug(options.slug)) {
    throw new Error(`Invalid artifact slug: ${options.slug}`);
  }
  if (!Number.isInteger(options.version) || options.version < 1) {
    throw new Error(`Invalid artifact version: ${options.version}`);
  }
  if (!isSafeArtifactRelativePath(options.path)) {
    throw new Error(`Unsafe artifact relative path: ${options.path}`);
  }

  const base = validInfo.baseUrl.replace(/\/+$/, "");
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || !validInfo.nonce || !validInfo.profile ||
      (options.profile && options.profile !== validInfo.profile) ||
      validInfo.slug !== options.slug || validInfo.version !== options.version) {
    throw new Error("预览授权与当前产物不匹配");
  }
  const encodedPath = options.path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");

  const params = new URLSearchParams();
  if (options.mode) {
    params.set("mode", options.mode);
  }
  if (options.theme && options.theme.trim().length > 0) {
    params.set("theme", options.theme.trim());
  }
  const query = params.toString();
  return `${base}/p/${validInfo.nonce}/${encodedPath}${query ? `?${query}` : ""}`;
}
