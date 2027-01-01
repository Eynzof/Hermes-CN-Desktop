import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  MutationOkResponse,
  ToolsPostSetupActionStatus,
  ToolsetConfig,
  ToolsetEnvUpdateResponse,
  ToolsetModelsResponse,
  ToolsetPostSetupResponse,
  ToolsetProviderSelectResponse,
} from "@hermes/protocol";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { runtime } from "@/lib/runtime";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { trackToolsetConfigured } from "@/lib/telemetry-hooks";

export type ConfigurableToolsetName = "web" | "browser" | "image_gen" | "vision" | "tts" | "stt";

export function useToolsetConfig(name: ConfigurableToolsetName, enabled = true, profileOverride?: string | null) {
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useQuery<ToolsetConfig>({
    queryKey: ["toolsets", profile, "config", name],
    queryFn: ({ signal }) =>
      fetchJSON(
        withProfileQuery(`/api/tools/toolsets/${encodeURIComponent(name)}/config`, profile),
        { signal },
        ToolsetConfig,
      ),
    enabled: enabled && runtime.isBackendReady(),
    staleTime: 60_000,
    gcTime: CONFIG_GC_TIME_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useToolsetModels(
  name: "image_gen",
  provider?: string | null,
  enabled = true,
  profileOverride?: string | null,
) {
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useQuery<ToolsetModelsResponse>({
    queryKey: ["toolsets", profile, "models", name, provider ?? ""],
    queryFn: ({ signal }) => {
      const base = `/api/tools/toolsets/${encodeURIComponent(name)}/models`;
      const params = new URLSearchParams();
      if (provider?.trim()) params.set("provider", provider.trim());
      if (profile && profile !== "default") params.set("profile", profile);
      const url = params.toString() ? `${base}?${params.toString()}` : base;
      return fetchJSON(url, { signal }, ToolsetModelsResponse);
    },
    enabled: enabled && runtime.isBackendReady(),
    staleTime: 60_000,
    gcTime: CONFIG_GC_TIME_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useSelectToolsetProvider(name: ConfigurableToolsetName, profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (body: { provider: string; capability?: "search" | "extract" }) =>
      putJSON(
        withProfileQuery(`/api/tools/toolsets/${encodeURIComponent(name)}/provider`, profile),
        { ...body, ...(profile ? { profile } : {}) },
        ToolsetProviderSelectResponse,
      ),
    onSuccess: () => {
      trackToolsetConfigured(name, true);
      void qc.invalidateQueries({ queryKey: ["toolsets"] });
      void qc.invalidateQueries({ queryKey: ["config"] });
    },
  });
}

export function useSelectToolsetModel(name: "image_gen", profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (body: { model: string; provider?: string }) =>
      putJSON(
        withProfileQuery(`/api/tools/toolsets/${encodeURIComponent(name)}/model`, profile),
        { ...body, ...(profile ? { profile } : {}) },
        MutationOkResponse,
      ),
    onSuccess: () => {
      trackToolsetConfigured(name, true);
      void qc.invalidateQueries({ queryKey: ["toolsets"] });
      void qc.invalidateQueries({ queryKey: ["config"] });
    },
  });
}

export function useSaveToolsetEnv(name: ConfigurableToolsetName, profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (env: Record<string, string>) =>
      putJSON(
        withProfileQuery(`/api/tools/toolsets/${encodeURIComponent(name)}/env`, profile),
        { env, ...(profile ? { profile } : {}) },
        ToolsetEnvUpdateResponse,
      ),
    onSuccess: () => {
      trackToolsetConfigured(name, true);
      void qc.invalidateQueries({ queryKey: ["env"] });
      void qc.invalidateQueries({ queryKey: ["toolsets"] });
      void qc.invalidateQueries({ queryKey: ["config"] });
    },
  });
}

export function useRunToolsetPostSetup(name: ConfigurableToolsetName, profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (key: string) =>
      postJSON(
        withProfileQuery(`/api/tools/toolsets/${encodeURIComponent(name)}/post-setup`, profile),
        { key, ...(profile ? { profile } : {}) },
        ToolsetPostSetupResponse,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["toolsets"] });
    },
  });
}

export function isPostSetupRunning(data?: ToolsPostSetupActionStatus): boolean {
  if (!data) return false;
  if (data.running === true) return true;
  const st = (data.status ?? "").toLowerCase();
  return st === "running" || st === "started" || st === "in_progress";
}

export function useToolsPostSetupStatus(active: boolean) {
  const qc = useQueryClient();
  const query = useQuery<ToolsPostSetupActionStatus>({
    queryKey: ["actions", "tools-post-setup"],
    queryFn: ({ signal }) =>
      fetchJSON("/api/actions/tools-post-setup/status?lines=40", { signal }, ToolsPostSetupActionStatus),
    enabled: active && runtime.isBackendReady(),
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (q) => (active && isPostSetupRunning(q.state.data) ? 1_500 : false),
  });

  const wasRunning = useRef(false);
  const runningNow = isPostSetupRunning(query.data);
  useEffect(() => {
    if (wasRunning.current && !runningNow && query.data) {
      void qc.invalidateQueries({ queryKey: ["toolsets"] });
      void qc.invalidateQueries({ queryKey: ["config"] });
    }
    wasRunning.current = runningNow;
  }, [qc, query.data, runningNow]);

  return query;
}
