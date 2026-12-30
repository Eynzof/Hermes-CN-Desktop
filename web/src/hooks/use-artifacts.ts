import { createContext, useContext, useEffect, useRef } from "react";
import { atom, getDefaultStore } from "jotai";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import {
  ArtifactContentResponse,
  ArtifactDetail,
  ArtifactListResponse,
  ArtifactVersionsResponse,
  DeleteArtifactResponse,
  ReindexArtifactsResponse,
  isArtifactWsEvent,
  parseArtifactSandboxInfo,
  type ArtifactKind,
  type ArtifactSandboxInfo,
  type ArtifactSource,
  type CreateArtifactRequest,
  type EditArtifactRequest,
  type ReindexArtifactsRequest,
  type UpdateArtifactMetaRequest,
} from "@hermes/protocol";
import { z } from "zod";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useStatus } from "@/hooks/use-status";
import { getGatewayClient } from "@/lib/gateway-client";
import { runtime } from "@/lib/runtime";
import {
  isCurrentProfileGeneration,
  isExplicitProfileRouting,
  launchProfile,
  sessionProfileOf,
  useProfileSwitchGeneration,
  wireProfile,
} from "@/lib/session-profile";
import { deleteJSON, fetchJSON, patchJSON, postJSON } from "@/lib/transport";
import { recordFeatureUsed } from "@/lib/telemetry-features";

// ── Global Jotai Selection State ──────────────────────────────────────

export type ArtifactViewMode = "preview" | "source";

/**
 * Ephemeral inline artifact payload captured directly from a chat message
 * code fence. Allows clicking an inline `ArtifactCard` to open immediately in
 * `PreviewRail` even before auto-persistence resolves or on older kernels.
 */
export interface InlineArtifactDraft {
  id: string;
  title: string;
  kind: ArtifactKind;
  content: string;
  language?: string | null;
  entryFile: string;
  sessionId?: string | null;
  profile?: string | null;
  contentHash?: string;
}

export interface ActiveArtifactSelection {
  /** Persisted artifact slug, or `null` when viewing an unpersisted inline draft. */
  slug: string | null;
  /** Immutable owner profile of the artifact/session (prevents cross-profile drift). */
  profile?: string | null;
  /** Persistent session ID that originated this selection (prevents cross-session stale version leaks). */
  sessionId?: string | null;
  /** Selected version number (`null` / `undefined` means latest `current_version`). */
  version?: number | null;
  /** Active view tab inside the unified renderer. */
  view: ArtifactViewMode;
  /** Selected relative file path for multi-file artifacts (`null` means `entry_file`). */
  selectedFile?: string | null;
  /** Ephemeral inline fallback before persistence completes or when offline. */
  inlineDraft?: InlineArtifactDraft | null;
}

export const activeArtifactSelectionAtom = atom<ActiveArtifactSelection | null>(null);

/** Propagates the active artifact's immutable owner profile to nested views (e.g. Markdown export). */
export const ArtifactOwnerProfileContext = createContext<string | null>(null);

// ── Query Keys ────────────────────────────────────────────────────────

export interface ArtifactsListFilter {
  q?: string;
  kind?: string;
  source?: "all" | ArtifactSource;
  project?: string;
  session_id?: string;
  limit?: number;
  offset?: number;
  profile?: string;
}

export const ARTIFACTS_LIBRARY_PAGE_SIZE = 50;

export type ArtifactsInfiniteListFilter = Omit<ArtifactsListFilter, "offset">;

export const artifactKeys = {
  all: ["artifacts"] as const,
  probe: (profile: string) => ["artifacts", "probe", profile] as const,
  lists: () => ["artifacts", "list"] as const,
  list: (profile: string, filter: ArtifactsListFilter) =>
    ["artifacts", "list", profile, filter] as const,
  infiniteList: (profile: string, filter: ArtifactsInfiniteListFilter) =>
    ["artifacts", "list", "infinite", profile, filter] as const,
  details: () => ["artifacts", "detail"] as const,
  detail: (profile: string, slug: string) => ["artifacts", "detail", profile, slug] as const,
  versions: (profile: string, slug: string) => ["artifacts", "versions", profile, slug] as const,
  content: (profile: string, slug: string, version: number, path?: string | null) =>
    ["artifacts", "content", profile, slug, version, path ?? ""] as const,
  sandbox: ["artifacts", "sandbox-info"] as const,
  sandboxFor: (profile: string, switchGeneration = 0) =>
    ["artifacts", "sandbox-info", profile, switchGeneration] as const,
  reportPreflight: (profile: string, path: string, sessionId?: string | null) =>
    ["artifacts", "report-preflight", profile, path, sessionId ?? ""] as const,
};

// ── Report Export Schemas (matches Core `report_export.py`) ───────────

export type ReportExportFormat = "md" | "docx" | "pdf";

export const ReportFormatAvailability = z
  .object({
    available: z.boolean(),
    reason: z.string().optional(),
  })
  .passthrough();
export type ReportFormatAvailability = z.infer<typeof ReportFormatAvailability>;

export const ReportExportPreflightResponse = z
  .object({
    formats: z.record(z.string(), ReportFormatAvailability).default({}),
  })
  .passthrough();
export type ReportExportPreflightResponse = z.infer<typeof ReportExportPreflightResponse>;

export const ReportExportResponse = z
  .object({
    ok: z.boolean().optional(),
    out_dir: z.string().optional(),
    writes: z.array(z.string()).optional(),
    error: z.string().optional(),
    formats: z.record(z.string(), ReportFormatAvailability).optional(),
  })
  .passthrough();
export type ReportExportResponse = z.infer<typeof ReportExportResponse>;

export interface ReportExportRequest {
  path: string;
  content: string;
  formats: ReportExportFormat[];
  session_id?: string | null;
}

// ── Error & Helper Utilities ──────────────────────────────────────────

export function extractHttpStatus(error: unknown): number | null {
  if (!(error instanceof Error)) return null;
  const match = error.message.match(/^HTTP\s+(\d{3})\b/);
  return match ? Number(match[1]) : null;
}

export function isHttpNotFoundError(error: unknown): boolean {
  const status = extractHttpStatus(error);
  return status === 404 || status === 405 || status === 501;
}

function buildQuery(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    sp.set(key, String(value));
  }
  const str = sp.toString();
  return str ? `?${str}` : "";
}

// ── Core REST Calls (always via `@/lib/transport`) ────────────────────

export async function listArtifacts(
  filter: ArtifactsListFilter = {},
  signal?: AbortSignal,
): Promise<ArtifactListResponse> {
  const query = buildQuery({
    q: filter.q?.trim() || undefined,
    kind: filter.kind || undefined,
    source: filter.source && filter.source !== "all" ? filter.source : undefined,
    project: filter.project || undefined,
    session_id: filter.session_id || undefined,
    limit: filter.limit ?? 50,
    offset: filter.offset ?? 0,
    profile: wireProfile(filter.profile),
  });
  return fetchJSON(`/api/artifacts${query}`, { signal }, ArtifactListResponse);
}

export async function getArtifactDetail(slug: string, profile?: string, signal?: AbortSignal): Promise<ArtifactDetail> {
  recordFeatureUsed("artifacts_hub");
  return fetchJSON(`/api/artifacts/${encodeURIComponent(slug)}${buildQuery({ profile: wireProfile(profile) })}`, { signal }, ArtifactDetail);
}

export async function getArtifactVersions(slug: string, profile?: string, signal?: AbortSignal): Promise<ArtifactVersionsResponse> {
  return fetchJSON(`/api/artifacts/${encodeURIComponent(slug)}/versions${buildQuery({ profile: wireProfile(profile) })}`, { signal }, ArtifactVersionsResponse);
}

export async function getArtifactContent(slug: string, version: number, path?: string | null, profile?: string, signal?: AbortSignal): Promise<ArtifactContentResponse> {
  const query = buildQuery({ path: path || undefined, profile: wireProfile(profile) });
  return fetchJSON(`/api/artifacts/${encodeURIComponent(slug)}/versions/${version}/content${query}`, { signal }, ArtifactContentResponse);
}

export async function createArtifact(body: CreateArtifactRequest, profile?: string): Promise<ArtifactDetail> {
  recordFeatureUsed("artifacts_hub");
  return postJSON(`/api/artifacts${buildQuery({ profile: wireProfile(profile) })}`, body, ArtifactDetail);
}

export async function editArtifact(slug: string, body: EditArtifactRequest, profile?: string): Promise<ArtifactDetail> {
  return patchJSON(`/api/artifacts/${encodeURIComponent(slug)}/edit${buildQuery({ profile: wireProfile(profile) })}`, body, ArtifactDetail);
}

export async function patchArtifactMeta(slug: string, body: UpdateArtifactMetaRequest, profile?: string): Promise<ArtifactDetail> {
  return patchJSON(`/api/artifacts/${encodeURIComponent(slug)}${buildQuery({ profile: wireProfile(profile) })}`, body, ArtifactDetail);
}

export async function deleteArtifact(slug: string, profile?: string): Promise<DeleteArtifactResponse> {
  return deleteJSON(`/api/artifacts/${encodeURIComponent(slug)}${buildQuery({ profile: wireProfile(profile) })}`, undefined, DeleteArtifactResponse);
}

export async function reindexArtifacts(body: ReindexArtifactsRequest = { full: false }, profile?: string): Promise<ReindexArtifactsResponse> {
  return postJSON(`/api/artifacts/reindex${buildQuery({ profile: wireProfile(profile) })}`, body, ReindexArtifactsResponse);
}

export async function getReportExportPreflight(
  path: string,
  options?: { sessionId?: string | null; profile?: string; signal?: AbortSignal },
): Promise<ReportExportPreflightResponse> {
  const query = buildQuery({ path, session_id: options?.sessionId || undefined, profile: wireProfile(options?.profile) });
  return fetchJSON(`/api/fs/export-report/preflight${query}`, { signal: options?.signal }, ReportExportPreflightResponse);
}

export async function exportMarkdownReport(body: ReportExportRequest, profile?: string): Promise<ReportExportResponse> {
  return postJSON(`/api/fs/export-report${buildQuery({ profile: wireProfile(profile) })}`, body, ReportExportResponse);
}

// ── Tauri Native Bridge Wrappers (graceful browser fallback) ──────────

export function hasArtifactSandboxBridge(): boolean {
  return typeof window !== "undefined" && typeof window.hermesDesktop?.artifactSandboxInfo === "function";
}

export function hasRevealInFileManagerBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    !runtime.isRemote() &&
    typeof window.hermesDesktop?.revealInFileManager === "function"
  );
}

export async function fetchArtifactSandboxInfo(): Promise<ArtifactSandboxInfo | null> {
  const fn = typeof window !== "undefined" ? window.hermesDesktop?.artifactSandboxInfo : undefined;
  if (typeof fn !== "function") return null;
  const raw = await fn();
  return parseArtifactSandboxInfo(raw);
}

export async function updateArtifactSandboxOffline(offline: boolean): Promise<ArtifactSandboxInfo> {
  const fn =
    typeof window !== "undefined" ? window.hermesDesktop?.setArtifactSandboxOffline : undefined;
  if (typeof fn !== "function") {
    throw new Error("当前运行环境不是桌面端，无法切换本地预览沙箱模式");
  }
  const raw = await fn(offline);
  return parseArtifactSandboxInfo(raw);
}

export async function revealArtifactInFileManager(path: string): Promise<void> {
  const fn = typeof window !== "undefined" ? window.hermesDesktop?.revealInFileManager : undefined;
  if (typeof fn !== "function") {
    throw new Error("仅桌面端本地模式下支持在访达/资源管理器中显示文件");
  }
  await fn(path);
}

export function isSafeBrowserArtifactUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === "https:") return Boolean(parsed.hostname);
    if (
      parsed.protocol === "http:" &&
      parsed.hostname === "127.0.0.1" &&
      /^\/p\/[0-9a-fA-F]{32}\/a\//.test(parsed.pathname)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function openArtifactUrlInBrowser(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!isSafeBrowserArtifactUrl(trimmed)) {
    throw new Error("仅允许打开本机产物预览沙箱链接或合法 https:// 链接");
  }
  const fn =
    typeof window !== "undefined" ? window.hermesDesktop?.openArtifactInBrowser : undefined;
  if (typeof fn === "function") {
    await fn(trimmed);
    return;
  }
  if (typeof window !== "undefined") {
    window.open(trimmed, "_blank", "noopener,noreferrer");
  }
}

export function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  return btoa(chunks.join(""));
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function saveArtifactExportFile(
  defaultFilename: string,
  contentBase64: string,
  mimeType = "application/octet-stream",
): Promise<string | null> {
  const fn = typeof window !== "undefined" ? window.hermesDesktop?.saveArtifactExport : undefined;
  if (typeof fn === "function") {
    return fn(defaultFilename, contentBase64);
  }
  // Browser preview fallback: trigger native download via Blob URL.
  if (typeof document === "undefined" || typeof URL === "undefined") return null;
  const bytes = decodeBase64ToBytes(contentBase64);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = defaultFilename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return defaultFilename;
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

export async function saveArtifactTextExport(
  defaultFilename: string,
  text: string,
  mimeType = "text/plain;charset=utf-8",
): Promise<string | null> {
  return saveArtifactExportFile(defaultFilename, encodeUtf8ToBase64(text), mimeType);
}

// ── Gateway WS Real-time Sync (ref-counted singleton) ─────────────────

let wsSyncListeners = 0;
let stopWsSync: (() => void) | null = null;

function isArtifactEventName(type: unknown): boolean {
  return (
    type === "artifact.created" ||
    type === "artifact.updated" ||
    type === "artifact.deleted"
  );
}

export function retainArtifactWsSync(queryClient: QueryClient): () => void {
  wsSyncListeners += 1;
  if (wsSyncListeners === 1) {
    const client = getGatewayClient();
    stopWsSync = client.onAny((event) => {
      if (!isArtifactEventName(event.type)) return;
      void queryClient.invalidateQueries({ queryKey: artifactKeys.all });

      if (event.type === "artifact.deleted") {
        const rawPayload = event.payload as Record<string, unknown> | undefined;
        const deletedSlug = isArtifactWsEvent(event)
          ? event.payload.slug
          : typeof rawPayload?.slug === "string"
            ? String(rawPayload.slug)
            : null;
        const deletedProfile =
          typeof rawPayload?.profile === "string" && rawPayload.profile.trim()
            ? rawPayload.profile.trim()
            : null;
        if (deletedSlug) {
          const store = getDefaultStore();
          const current = store.get(activeArtifactSelectionAtom);
          const currentProfile = current?.profile?.trim() || current?.inlineDraft?.profile?.trim() || null;
          const profileMatches = deletedProfile
            ? !currentProfile || currentProfile === deletedProfile
            : !isExplicitProfileRouting() && (!currentProfile || currentProfile === launchProfile());
          if (current?.slug === deletedSlug && profileMatches) {
            store.set(activeArtifactSelectionAtom, null);
          }
        }
      }
    });
  }
  return () => {
    wsSyncListeners = Math.max(0, wsSyncListeners - 1);
    if (wsSyncListeners === 0) {
      stopWsSync?.();
      stopWsSync = null;
    }
  };
}

export function useArtifactWsSync(): void {
  const queryClient = useQueryClient();
  useEffect(() => retainArtifactWsSync(queryClient), [queryClient]);
}

// ── Capability Detection (Compatible with legacy cn.13 Core) ──────────

export interface ArtifactCapabilities {
  /** True when `/api/status` reports `capabilities.artifacts` or `/api/artifacts?limit=1` returns 200. */
  artifactsSupported: boolean;
  /** True when `/api/status` reports `capabilities.report_export === true`. */
  reportExportSupported: boolean;
  /** True while capability probe is still in flight. */
  isChecking: boolean;
  /** True when backend definitely returned 404 (older Core such as cn.13). */
  needsKernelUpgrade: boolean;
}

export function useArtifactCapabilities(
  profileOverride?: string | null,
  enabled = true,
): ArtifactCapabilities {
  const activeProfile = useActiveProfileName();
  const ctxProfile = useContext(ArtifactOwnerProfileContext);
  const profile = profileOverride?.trim() || ctxProfile?.trim() || activeProfile;
  const statusQuery = useStatus();
  const statusCaps = statusQuery.data?.capabilities;
  const declaredArtifacts = statusCaps?.artifacts;
  const reportExportSupported = statusCaps?.report_export === true;

  // Fallback probe when `/api/status` does not explicitly advertise `capabilities.artifacts`.
  // Wait for `/api/status` to finish loading first so new kernels never issue a redundant probe.
  const shouldProbe =
    enabled &&
    runtime.isBackendReady() &&
    !statusQuery.isLoading &&
    declaredArtifacts !== true &&
    declaredArtifacts !== false;

  const probeQuery = useQuery<boolean>({
    queryKey: artifactKeys.probe(profile),
    enabled: shouldProbe,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      try {
        await listArtifacts({ limit: 1, profile }, signal);
        return true;
      } catch (error) {
        if (isHttpNotFoundError(error)) return false;
        throw error;
      }
    },
  });

  const resolved = declaredArtifacts ?? probeQuery.data;
  if (resolved === true) {
    return { artifactsSupported: true, reportExportSupported, isChecking: false, needsKernelUpgrade: false };
  }
  if (resolved === false) {
    return { artifactsSupported: false, reportExportSupported, isChecking: false, needsKernelUpgrade: true };
  }
  return {
    artifactsSupported: false,
    reportExportSupported,
    isChecking: statusQuery.isLoading || probeQuery.isLoading,
    needsKernelUpgrade: false,
  };
}

// ── TanStack Query Hooks ──────────────────────────────────────────────

export function useArtifactsList(
  filter: ArtifactsListFilter = {},
  options?: { enabled?: boolean },
) {
  const activeProfile = useActiveProfileName();
  const profile = filter.profile?.trim() || activeProfile;
  useArtifactWsSync();
  const enabled = (options?.enabled ?? true) && runtime.isBackendReady();
  return useQuery<ArtifactListResponse>({
    queryKey: artifactKeys.list(profile, filter),
    queryFn: ({ signal }) => listArtifacts({ ...filter, profile }, signal),
    enabled,
    staleTime: 15_000,
    retry: (count, error) => !isHttpNotFoundError(error) && count < 1,
  });
}

export function useInfiniteArtifactsList(
  filter: ArtifactsInfiniteListFilter = {},
  options?: { enabled?: boolean },
) {
  const activeProfile = useActiveProfileName();
  const profile = filter.profile?.trim() || activeProfile;
  const limit = filter.limit ?? ARTIFACTS_LIBRARY_PAGE_SIZE;
  const normalizedFilter: ArtifactsInfiniteListFilter = {
    q: filter.q?.trim() || undefined,
    kind: filter.kind || undefined,
    source: filter.source && filter.source !== "all" ? filter.source : undefined,
    project: filter.project || undefined,
    session_id: filter.session_id || undefined,
    limit,
  };
  useArtifactWsSync();
  const enabled = (options?.enabled ?? true) && runtime.isBackendReady();
  return useInfiniteQuery<
    ArtifactListResponse,
    Error,
    InfiniteData<ArtifactListResponse, number>,
    ReturnType<typeof artifactKeys.infiniteList>,
    number
  >({
    queryKey: artifactKeys.infiniteList(profile, normalizedFilter),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      listArtifacts({ ...normalizedFilter, offset: pageParam, profile }, signal),
    getNextPageParam: (lastPage, _allPages, lastPageParam) => {
      if (lastPage.items.length === 0) return undefined;
      const nextOffset = lastPageParam + lastPage.items.length;
      return nextOffset < lastPage.total ? nextOffset : undefined;
    },
    enabled,
    staleTime: 15_000,
    retry: (count, error) => !isHttpNotFoundError(error) && count < 1,
  });
}

export function useSessionArtifacts(
  sessionId: string | null | undefined,
  options?: { enabled?: boolean; profile?: string },
) {
  const trimmed = sessionId?.trim() || "";
  return useArtifactsList(
    { session_id: trimmed, limit: 100, profile: options?.profile },
    { enabled: Boolean(trimmed) && (options?.enabled ?? true) },
  );
}

export function useArtifactDetail(
  slug: string | null | undefined,
  options?: { enabled?: boolean; profile?: string },
) {
  const activeProfile = useActiveProfileName();
  const profile = options?.profile?.trim() || activeProfile;
  useArtifactWsSync();
  const trimmed = slug?.trim() || "";
  return useQuery<ArtifactDetail>({
    queryKey: artifactKeys.detail(profile, trimmed),
    queryFn: ({ signal }) => getArtifactDetail(trimmed, profile, signal),
    enabled: Boolean(trimmed) && (options?.enabled ?? true) && runtime.isBackendReady(),
    staleTime: 10_000,
    retry: (count, error) => !isHttpNotFoundError(error) && count < 1,
  });
}

export function useArtifactVersions(
  slug: string | null | undefined,
  options?: { enabled?: boolean; profile?: string },
) {
  const activeProfile = useActiveProfileName();
  const profile = options?.profile?.trim() || activeProfile;
  const trimmed = slug?.trim() || "";
  return useQuery<ArtifactVersionsResponse>({
    queryKey: artifactKeys.versions(profile, trimmed),
    queryFn: ({ signal }) => getArtifactVersions(trimmed, profile, signal),
    enabled: Boolean(trimmed) && (options?.enabled ?? true) && runtime.isBackendReady(),
    staleTime: 15_000,
    retry: false,
  });
}

export function useArtifactContent(
  slug: string | null | undefined,
  version: number | null | undefined,
  path?: string | null,
  options?: { enabled?: boolean; profile?: string },
) {
  const activeProfile = useActiveProfileName();
  const profile = options?.profile?.trim() || activeProfile;
  const trimmed = slug?.trim() || "";
  const validVersion = typeof version === "number" && version >= 1 ? version : 0;
  return useQuery<ArtifactContentResponse>({
    queryKey: artifactKeys.content(profile, trimmed, validVersion, path),
    queryFn: ({ signal }) =>
      getArtifactContent(trimmed, validVersion, path, profile, signal),
    enabled:
      Boolean(trimmed) &&
      validVersion >= 1 &&
      (options?.enabled ?? true) &&
      runtime.isBackendReady(),
    staleTime: 30_000,
    retry: false,
  });
}

export function useCreateArtifact() {
  const queryClient = useQueryClient();
  const activeProfile = useActiveProfileName();
  return useMutation({
    mutationFn: (input: { body: CreateArtifactRequest; profile?: string }) =>
      createArtifact(input.body, input.profile?.trim() || activeProfile),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: artifactKeys.all }),
  });
}

export function useEditArtifact() {
  const queryClient = useQueryClient();
  const activeProfile = useActiveProfileName();
  return useMutation({
    mutationFn: (input: { slug: string; body: EditArtifactRequest; profile?: string }) =>
      editArtifact(input.slug, input.body, input.profile?.trim() || activeProfile),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: artifactKeys.all }),
  });
}

export function usePatchArtifactMeta() {
  const queryClient = useQueryClient();
  const activeProfile = useActiveProfileName();
  return useMutation({
    mutationFn: (input: { slug: string; body: UpdateArtifactMetaRequest; profile?: string }) =>
      patchArtifactMeta(input.slug, input.body, input.profile?.trim() || activeProfile),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: artifactKeys.all }),
  });
}

export function useDeleteArtifact() {
  const queryClient = useQueryClient();
  const activeProfile = useActiveProfileName();
  return useMutation({
    mutationFn: (input: { slug: string; profile?: string }) =>
      deleteArtifact(input.slug, input.profile?.trim() || activeProfile),
    onSuccess: (_result, variables) => {
      const deletedProfile = variables.profile?.trim() || activeProfile;
      const store = getDefaultStore();
      const current = store.get(activeArtifactSelectionAtom);
      const currentProfile =
        current?.profile?.trim() || current?.inlineDraft?.profile?.trim() || activeProfile;
      if (current?.slug === variables.slug && currentProfile === deletedProfile) {
        store.set(activeArtifactSelectionAtom, null);
      }
      void queryClient.invalidateQueries({ queryKey: artifactKeys.all });
    },
  });
}

export function useReindexArtifacts() {
  const queryClient = useQueryClient();
  const activeProfile = useActiveProfileName();
  return useMutation({
    mutationFn: (input?: { full?: boolean; profile?: string }) =>
      reindexArtifacts({ full: input?.full ?? false }, input?.profile?.trim() || activeProfile),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: artifactKeys.all });
    },
  });
}

let sandboxWriteEpoch = 0;
let sandboxWriteSeq = 0;

export function useArtifactSandboxInfo(enabled = true) {
  const queryClient = useQueryClient();
  const profile = useActiveProfileName();
  const switchGeneration = useProfileSwitchGeneration();
  const queryKey = artifactKeys.sandboxFor(profile, switchGeneration);
  return useQuery<ArtifactSandboxInfo | null>({
    queryKey,
    queryFn: async () => {
      const readEpoch = sandboxWriteEpoch;
      const info = await fetchArtifactSandboxInfo();
      if (sandboxWriteEpoch !== readEpoch) {
        const cached = queryClient.getQueryData<ArtifactSandboxInfo | null>(queryKey);
        if (cached !== undefined) return cached;
      }
      return info;
    },
    enabled,
    staleTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
}

export function useSetArtifactSandboxOffline() {
  const queryClient = useQueryClient();
  const profile = useActiveProfileName();
  const switchGeneration = useProfileSwitchGeneration();
  const latestScopeRef = useRef({ profile, switchGeneration });
  latestScopeRef.current = { profile, switchGeneration };

  type SandboxCtx = {
    originProfile: string;
    originGeneration: number;
    originQueryKey: ReturnType<typeof artifactKeys.sandboxFor>;
    writeSeq: number;
  };
  return useMutation<ArtifactSandboxInfo, Error, boolean, SandboxCtx>({
    onMutate: async () => {
      const { profile: originProfile, switchGeneration: originGeneration } = latestScopeRef.current;
      const originQueryKey = artifactKeys.sandboxFor(originProfile, originGeneration);
      const writeSeq = ++sandboxWriteSeq;
      sandboxWriteEpoch += 1;
      await queryClient.cancelQueries({ queryKey: originQueryKey, exact: true });
      return { originProfile, originGeneration, originQueryKey, writeSeq };
    },
    mutationFn: (offline: boolean) => updateArtifactSandboxOffline(offline),
    onSuccess: (info, _offline, context) => {
      if (!context) return;
      const sameScope =
        latestScopeRef.current.profile === context.originProfile &&
        latestScopeRef.current.switchGeneration === context.originGeneration &&
        isCurrentProfileGeneration(context.originGeneration);
      sandboxWriteEpoch += 1;
      if (!sameScope || sandboxWriteSeq !== context.writeSeq) {
        void queryClient.invalidateQueries({ queryKey: artifactKeys.sandbox });
        return;
      }
      void queryClient.cancelQueries({ queryKey: context.originQueryKey, exact: true });
      queryClient.setQueryData(context.originQueryKey, info);
    },
    onError: () => {
      sandboxWriteEpoch += 1;
      void queryClient.invalidateQueries({ queryKey: artifactKeys.sandbox });
    },
  });
}

export function useReportExportPreflight(
  filePath: string | null | undefined,
  sessionId?: string | null,
  enabled = true,
  profileOverride?: string | null,
) {
  const activeProfile = useActiveProfileName();
  const ctxProfile = useContext(ArtifactOwnerProfileContext);
  const profile =
    profileOverride?.trim() || ctxProfile?.trim() || (sessionId ? sessionProfileOf(sessionId) : undefined) || activeProfile;
  const path = filePath?.trim() || "";
  return useQuery<ReportExportPreflightResponse>({
    queryKey: artifactKeys.reportPreflight(profile, path, sessionId),
    queryFn: ({ signal }) => getReportExportPreflight(path, { sessionId, profile, signal }),
    enabled: Boolean(path) && enabled && runtime.isBackendReady(),
    staleTime: 30_000,
    retry: false,
  });
}

export function useExportReport(profileOverride?: string | null) {
  const activeProfile = useActiveProfileName();
  const ctxProfile = useContext(ArtifactOwnerProfileContext);
  return useMutation({
    mutationFn: (input: { body: ReportExportRequest; profile?: string }) => {
      const targetProfile =
        input.profile?.trim() ||
        profileOverride?.trim() ||
        ctxProfile?.trim() ||
        (input.body.session_id ? sessionProfileOf(input.body.session_id) : undefined) ||
        activeProfile;
      return exportMarkdownReport(input.body, targetProfile);
    },
  });
}
