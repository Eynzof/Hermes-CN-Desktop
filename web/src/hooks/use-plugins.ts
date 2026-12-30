import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { deleteJSON, fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { recordFeatureUsed, setFeatureConfigured } from "@/lib/telemetry-features";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { withProfileQuery } from "@/lib/session-profile";
import {
  AgentPluginDeleteResponse,
  AgentPluginInstallResponse,
  AgentPluginToggleResponse,
  AgentPluginUpdateResponse,
  AgentPluginsUpdateAllResponse,
  PluginAutoUpdateState,
  PluginsCatalogResponse,
  PluginsHubResponse,
  PluginsRescanResponse,
  type AgentPluginInstallRequest,
  type AgentPluginUpdateRequest,
} from "@hermes/protocol";

export const PLUGINS_HUB_QUERY_KEY = "plugins-hub";
export const PLUGINS_CATALOG_QUERY_KEY = "plugins-catalog";
export const PLUGINS_AUTO_UPDATE_QUERY_KEY = "plugins-auto-update";

/**
 * Encode a plugin name/key segment-by-segment for FastAPI `{name:path}` routes
 * (e.g. `web/firecrawl` stays `web/firecrawl`, spaces encode to `%20`).
 */
export function pluginApiPath(name: string): string {
  return name
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
}

/** True when an older external Core does not expose the plugin dashboard endpoints. */
export function isUnsupportedPluginEndpointError(error: unknown): boolean {
  return error instanceof Error && /^HTTP (404|405|501):/.test(error.message);
}

/** Parse FastAPI `HTTP <status>: {"detail":"..."}` errors into plain display text. */
export function extractPluginErrorDetail(error: unknown): string {
  if (!(error instanceof Error)) return String(error ?? "操作失败");
  const raw = error.message || "操作失败";
  const match = raw.match(/^HTTP\s+\d+:\s*([\s\S]*)$/);
  if (!match) return raw;
  const body = match[1].trim();
  if (!body) return raw;
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      if (typeof record.detail === "string" && record.detail.trim()) return record.detail.trim();
      if (typeof record.error === "string" && record.error.trim()) return record.error.trim();
    }
  } catch {
    // Non-JSON response body: return as-is.
  }
  return body;
}

export interface DetectedHttpScanBlock {
  verdict: "caution" | "dangerous";
  detail: string;
}

/**
 * Core `cn.17` returns HTTP 400 with `detail: "Security scan blocked plugin install: ..."`
 * when `POST /api/dashboard/agent-plugins/install` hits a security scan block.
 * Detect that response so the UI can surface the interactive review modal and allow
 * retrying a `caution` verdict with `force: true`.
 */
export function detectScanBlockFromHttpError(error: unknown): DetectedHttpScanBlock | null {
  const detail = extractPluginErrorDetail(error);
  if (!/security scan blocked plugin install/i.test(detail)) return null;
  const verdict = /\bdangerous verdict\b|\bverdict:\s*dangerous\b/i.test(detail)
    ? "dangerous"
    : "caution";
  return { verdict, detail };
}

export function usePluginsHub() {
  const profile = useActiveProfileName();
  return useQuery<PluginsHubResponse>({
    queryKey: [PLUGINS_HUB_QUERY_KEY, profile],
    queryFn: ({ signal }) =>
      fetchJSON(
        withProfileQuery("/api/dashboard/plugins/hub", profile),
        { signal },
        PluginsHubResponse,
      ),
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
    retry: false,
  });
}

export function usePluginsCatalog(enabled = true) {
  const profile = useActiveProfileName();
  return useQuery<PluginsCatalogResponse>({
    queryKey: [PLUGINS_CATALOG_QUERY_KEY, profile],
    queryFn: ({ signal }) =>
      fetchJSON("/api/dashboard/plugins/catalog", { signal }, PluginsCatalogResponse),
    enabled,
    staleTime: 60_000,
    gcTime: CONFIG_GC_TIME_MS,
    retry: false,
  });
}

export function usePluginAutoUpdate(enabled = true) {
  const profile = useActiveProfileName();
  return useQuery<PluginAutoUpdateState>({
    queryKey: [PLUGINS_AUTO_UPDATE_QUERY_KEY, profile],
    queryFn: ({ signal }) =>
      fetchJSON("/api/dashboard/plugins/auto-update", { signal }, PluginAutoUpdateState),
    enabled,
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
    retry: false,
  });
}

export function useSetPluginAutoUpdate() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation<PluginAutoUpdateState, Error, boolean>({
    mutationFn: (enabled) =>
      putJSON("/api/dashboard/plugins/auto-update", { enabled }, PluginAutoUpdateState),
    onSuccess: (state) => {
      qc.setQueryData([PLUGINS_AUTO_UPDATE_QUERY_KEY, profile], state);
      void qc.invalidateQueries({ queryKey: [PLUGINS_AUTO_UPDATE_QUERY_KEY, profile] });
    },
  });
}

export function useRescanPlugins() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation<PluginsRescanResponse, Error, void>({
    mutationFn: () =>
      fetchJSON(
        withProfileQuery("/api/dashboard/plugins/rescan", profile),
        undefined,
        PluginsRescanResponse,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [PLUGINS_HUB_QUERY_KEY] });
      void qc.invalidateQueries({ queryKey: [PLUGINS_CATALOG_QUERY_KEY] });
    },
  });
}

export interface TogglePluginEnabledInput {
  name: string;
  enabled: boolean;
}

export function useTogglePluginEnabled() {
  const qc = useQueryClient();
  return useMutation<AgentPluginToggleResponse, Error, TogglePluginEnabledInput>({
    mutationFn: ({ name, enabled }) =>
      postJSON(
        `/api/dashboard/agent-plugins/${pluginApiPath(name)}/${enabled ? "enable" : "disable"}`,
        {},
        AgentPluginToggleResponse,
      ),
    onSuccess: (res, vars) => {
      if (!res.ok) return;
      if (vars.enabled) recordFeatureUsed("plugins");
      else setFeatureConfigured("plugins", false);
      void qc.invalidateQueries({ queryKey: [PLUGINS_HUB_QUERY_KEY] });
      void qc.invalidateQueries({ queryKey: [PLUGINS_CATALOG_QUERY_KEY] });
    },
  });
}

export function useInstallPlugin() {
  const qc = useQueryClient();
  return useMutation<AgentPluginInstallResponse, Error, AgentPluginInstallRequest>({
    mutationFn: (body) =>
      postJSON("/api/dashboard/agent-plugins/install", body, AgentPluginInstallResponse),
    onSuccess: (res) => {
      if (!res.ok) return;
      recordFeatureUsed("plugins");
      void qc.invalidateQueries({ queryKey: [PLUGINS_HUB_QUERY_KEY] });
      void qc.invalidateQueries({ queryKey: [PLUGINS_CATALOG_QUERY_KEY] });
    },
  });
}

export interface UpdatePluginInput extends AgentPluginUpdateRequest {
  name: string;
}

export function useUpdatePlugin() {
  const qc = useQueryClient();
  return useMutation<AgentPluginUpdateResponse, Error, UpdatePluginInput>({
    mutationFn: ({ name, accept_capabilities, force }) =>
      postJSON(
        `/api/dashboard/agent-plugins/${pluginApiPath(name)}/update`,
        {
          ...(accept_capabilities !== undefined ? { accept_capabilities } : {}),
          ...(force !== undefined ? { force } : {}),
        },
        AgentPluginUpdateResponse,
      ),
    onSuccess: (res) => {
      if (!res.ok) return;
      void qc.invalidateQueries({ queryKey: [PLUGINS_HUB_QUERY_KEY] });
      void qc.invalidateQueries({ queryKey: [PLUGINS_CATALOG_QUERY_KEY] });
    },
  });
}

export function useUpdateAllPlugins() {
  const qc = useQueryClient();
  return useMutation<AgentPluginsUpdateAllResponse, Error, void>({
    mutationFn: () =>
      postJSON("/api/dashboard/agent-plugins/update-all", {}, AgentPluginsUpdateAllResponse),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [PLUGINS_HUB_QUERY_KEY] });
      void qc.invalidateQueries({ queryKey: [PLUGINS_CATALOG_QUERY_KEY] });
    },
  });
}

export function useRemovePlugin() {
  const qc = useQueryClient();
  return useMutation<AgentPluginDeleteResponse, Error, string>({
    mutationFn: (name) =>
      deleteJSON(
        `/api/dashboard/agent-plugins/${pluginApiPath(name)}`,
        undefined,
        AgentPluginDeleteResponse,
      ),
    onSuccess: (res) => {
      if (!res.ok) return;
      void qc.invalidateQueries({ queryKey: [PLUGINS_HUB_QUERY_KEY] });
      void qc.invalidateQueries({ queryKey: [PLUGINS_CATALOG_QUERY_KEY] });
    },
  });
}
