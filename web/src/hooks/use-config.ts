import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchJSON, putJSON } from "@/lib/transport";
import { refreshModelOptions } from "@/lib/model-options-cache";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { runtime } from "@/lib/runtime";
import {
  ConfigResponse,
  ConfigSchemaResponse,
  ConfigUpdateRequest,
  ModelInfo,
  MutationOkResponse,
} from "@hermes/protocol";

export function buildConfigUpdateRequest(
  config: Record<string, any>,
  deletedPaths?: string[],
): ConfigUpdateRequest {
  return ConfigUpdateRequest.parse(
    deletedPaths?.length ? { config, deleted_paths: deletedPaths } : { config },
  );
}

/** 带显式删除的保存输入：config 为删除后的完整配置，deletedPaths 是被删 key 的
 * 点分路径。后端深合并无法表达删除（P-042），必须显式声明。 */
export interface SaveConfigDeletion {
  config: Record<string, any>;
  deletedPaths: string[];
}

function isSaveConfigDeletion(
  input: Record<string, any> | SaveConfigDeletion,
): input is SaveConfigDeletion {
  return (
    Array.isArray((input as SaveConfigDeletion).deletedPaths)
    && typeof (input as SaveConfigDeletion).config === "object"
    && (input as SaveConfigDeletion).config !== null
  );
}

export function useConfig(enabled = true) {
  const profile = useActiveProfileName();
  return useQuery<Record<string, any>>({
    queryKey: ["config", profile],
    queryFn: ({ signal }) => fetchJSON("/api/config", { signal }, ConfigResponse),
    enabled: enabled && runtime.isBackendReady(),
    // Config changes only via saves (which invalidate this query), so avoid the
    // focus-refetch storm that re-hits the Models page's backing endpoints.
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

export function useConfigSchema() {
  // schema 是上游 hermes-agent 代码里的 dataclass，与具体 profile 无关
  return useQuery<ConfigSchemaResponse>({
    queryKey: ["config-schema"],
    queryFn: ({ signal }) => fetchJSON("/api/config/schema", { signal }, ConfigSchemaResponse),
    enabled: runtime.isBackendReady(),
    staleTime: 5 * 60_000,
  });
}

export function useModelInfo() {
  const profile = useActiveProfileName();
  return useQuery<ModelInfo>({
    queryKey: ["model-info", profile],
    queryFn: ({ signal }) => fetchJSON("/api/model/info", { signal }, ModelInfo),
    enabled: runtime.isBackendReady(),
    // Model metadata changes via config saves (which invalidate this) or an
    // explicit model switch (via CLI or WS event); poll every 15s so the UI
    // catches CLI switches even if the WebSocket event is missed.
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });
}

export function useSaveConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Record<string, any> | SaveConfigDeletion) => {
      const config = isSaveConfigDeletion(input) ? input.config : input;
      const deletedPaths = isSaveConfigDeletion(input) ? input.deletedPaths : undefined;
      return putJSON(
        "/api/config",
        buildConfigUpdateRequest(config, deletedPaths),
        MutationOkResponse,
      );
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["config"] });
      qc.invalidateQueries({ queryKey: ["model-info"] });
      // 服务商已变更，工作台须重新请求模型清单。
      void refreshModelOptions(qc);
    },
  });
}
