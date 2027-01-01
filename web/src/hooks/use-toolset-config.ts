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
      void qc.invalidateQueries({
        queryKey: ["actions", "tools-post-setup"],
        predicate: (query) =>
          query.queryKey.length === 2 ||
          (query.queryKey.length === 3 && typeof query.queryKey[2] === "number"),
      });
    },
  });
}

export function isPostSetupRunning(data?: ToolsPostSetupActionStatus): boolean {
  if (!data) return false;
  if (data.running === true) return true;
  const st = (data.status ?? "").toLowerCase();
  return st === "running" || st === "started" || st === "in_progress";
}

export function useToolsPostSetupStatus(active: boolean, activationKey = 0) {
  const qc = useQueryClient();
  const query = useQuery<ToolsPostSetupActionStatus>({
    queryKey:
      activationKey > 0
        ? ["actions", "tools-post-setup", activationKey]
        : ["actions", "tools-post-setup"],
    queryFn: ({ signal }) =>
      fetchJSON("/api/actions/tools-post-setup/status?lines=40", { signal }, ToolsPostSetupActionStatus),
    enabled: active && runtime.isBackendReady(),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (q) => (active && isPostSetupRunning(q.state.data) ? 1_500 : false),
  });

  const wasActiveRef = useRef(false);
  const lastActivationKeyRef = useRef(activationKey);
  const wasFetchingRef = useRef(false);
  const needsInvalidationRef = useRef(false);
  const lastInvalidatedAtRef = useRef(0);
  const lastInvalidatedDataRef = useRef<ToolsPostSetupActionStatus | undefined>(undefined);
  const runningNow = isPostSetupRunning(query.data);

  useEffect(() => {
    if (!active) {
      wasActiveRef.current = false;
      wasFetchingRef.current = false;
      needsInvalidationRef.current = false;
      return;
    }

    if (!wasActiveRef.current || lastActivationKeyRef.current !== activationKey) {
      wasActiveRef.current = true;
      lastActivationKeyRef.current = activationKey;
      needsInvalidationRef.current = true;
    }

    const startedFetching = query.isFetching && !wasFetchingRef.current;
    wasFetchingRef.current = query.isFetching;
    if (startedFetching || runningNow) {
      needsInvalidationRef.current = true;
    }

    const hasFreshTerminalFetch =
      Boolean(query.data) &&
      !runningNow &&
      !query.isFetching &&
      !query.isError &&
      (needsInvalidationRef.current ||
        (query.dataUpdatedAt > 0 && query.dataUpdatedAt !== lastInvalidatedAtRef.current) ||
        (query.data !== undefined && query.data !== lastInvalidatedDataRef.current));

    if (hasFreshTerminalFetch) {
      needsInvalidationRef.current = false;
      lastInvalidatedAtRef.current = query.dataUpdatedAt;
      lastInvalidatedDataRef.current = query.data;
      void qc.invalidateQueries({ queryKey: ["toolsets"] });
      void qc.invalidateQueries({ queryKey: ["config"] });
    }
  }, [
    active,
    activationKey,
    qc,
    query.data,
    query.dataUpdatedAt,
    query.isError,
    query.isFetching,
    runningNow,
  ]);

  return query;
}
