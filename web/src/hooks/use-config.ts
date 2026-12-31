import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchJSON, putJSON } from "@/lib/transport";
import { refreshModelOptions } from "@/lib/model-options-cache";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { runtime } from "@/lib/runtime";
import { withProfileQuery } from "@/lib/session-profile";
import {
  ConfigResponse,
  ConfigSchemaResponse,
  ConfigUpdateRequest,
  ModelInfo,
  MutationOkResponse,
} from "@hermes/protocol";

export function buildConfigUpdateRequest(
  config: Record<string, any>,
  unset?: string[][],
): ConfigUpdateRequest {
  return ConfigUpdateRequest.parse(
    unset && unset.length > 0 ? { config, unset } : { config },
  );
}

/** `profileOverride` 读别的档案的配置（新对话发给别的档案时用）；不传是当前档案，和以前一样。 */
export function useConfig(enabled = true, profileOverride?: string | null) {
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useQuery<Record<string, any>>({
    queryKey: ["config", profile],
    queryFn: ({ signal }) => fetchJSON(withProfileQuery("/api/config", profile), { signal }, ConfigResponse),
    enabled: enabled && runtime.isBackendReady(),
    // Config changes only via saves (which invalidate this query), so avoid the
    // focus-refetch storm that re-hits the Models page's backing endpoints.
    staleTime: 60_000,
    gcTime: CONFIG_GC_TIME_MS,
    refetchOnWindowFocus: false,
  });
}

export function useConfigDefaults() {
  // 内核的 DEFAULT_CONFIG，与 profile 无关。设置页用它标“默认”，不在前端写死。
  return useQuery<Record<string, unknown>>({
    queryKey: ["config-defaults"],
    queryFn: ({ signal }) => fetchJSON<Record<string, unknown>>("/api/config/defaults", { signal }),
    enabled: runtime.isBackendReady(),
    staleTime: 5 * 60_000,
    gcTime: CONFIG_GC_TIME_MS,
    retry: 1,
  });
}

export function useConfigSchema() {
  // schema 是上游 hermes-agent 代码里的 dataclass，与具体 profile 无关
  return useQuery<ConfigSchemaResponse>({
    queryKey: ["config-schema"],
    queryFn: ({ signal }) => fetchJSON("/api/config/schema", { signal }, ConfigSchemaResponse),
    enabled: runtime.isBackendReady(),
    staleTime: 5 * 60_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function modelInfoQueryKey(profile: string) {
  return ["model-info", profile] as const;
}

export function fetchModelInfo(profile: string, signal?: AbortSignal): Promise<ModelInfo> {
  return fetchJSON(withProfileQuery("/api/model/info", profile), { signal }, ModelInfo);
}

export function useModelInfo(profileOverride?: string | null) {
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useQuery<ModelInfo>({
    queryKey: modelInfoQueryKey(profile),
    queryFn: ({ signal }) => fetchModelInfo(profile, signal),
    enabled: runtime.isBackendReady(),
    // Model metadata changes via config saves (which invalidate this) or an
    // explicit model switch (via CLI or WS event); poll every 15s so the UI
    // catches CLI switches even if the WebSocket event is missed.
    staleTime: 15_000,
    gcTime: CONFIG_GC_TIME_MS,
    refetchOnWindowFocus: true,
  });
}

export function useSaveConfig(
  profileOverride?: string | null,
  options?: { preserveLanguage?: boolean },
) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (config: Record<string, any>) => {
      const base = withProfileQuery("/api/config", profile);
      const url = options?.preserveLanguage
        ? `${base}${base.includes("?") ? "&" : "?"}preserve_language=true`
        : base;
      return putJSON(url, buildConfigUpdateRequest(config), MutationOkResponse);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["config"] });
      qc.invalidateQueries({ queryKey: ["model-info"] });
      qc.invalidateQueries({ queryKey: ["toolsets"] });
      // 服务商已变更，工作台须重新请求模型清单。
      void refreshModelOptions(qc);
    },
  });
}

/**
 * 稀疏补丁写入 `PUT /api/config`（Core 端执行 deep-merge）。
 * 相比整包 `{ ...config }`，仅提交改动分支，防止陈旧缓存覆盖其它页面刚写入的 toolset 选型。
 */
export function usePatchConfig(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (patch: Record<string, any>) =>
      putJSON(
        withProfileQuery("/api/config", profile),
        buildConfigUpdateRequest(patch),
        MutationOkResponse,
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["config"] });
      qc.invalidateQueries({ queryKey: ["model-info"] });
      qc.invalidateQueries({ queryKey: ["toolsets"] });
      qc.invalidateQueries({ queryKey: ["auxiliary-models"] });
      void refreshModelOptions(qc);
    },
  });
}
