import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "jotai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ModelOptionsResult,
  OAuthProvidersResponse,
  type OAuthProvider,
} from "@hermes/protocol";
import { useConfig, useSaveConfig } from "@/hooks/use-config";
import { useGateway } from "@/hooks/use-gateway";
import { modelOptionsQueryKey } from "@/hooks/use-model-options";
import { syncDefaultModelToFollowingAgents } from "@/lib/bots/default-chief-of-staff";
import { rememberLastUsedModel } from "@/lib/last-used-model";
import {
  backendScopeKey,
  invalidateModelOptionsCache,
  MODEL_OPTIONS_CACHE_TTL_MS,
  refreshModelOptions,
} from "@/lib/model-options-cache";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import {
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
  withProfileQuery,
} from "@/lib/session-profile";
import {
  buildSubscriptionDefaultModelPatch,
  findSubscriptionModelProviderRow,
  isSubscriptionProviderExpired,
} from "@/lib/subscription-providers";
import { fetchJSON } from "@/lib/transport";
import { activeProfileAtom } from "@/stores/ui";

export interface SubscriptionConnectionTestResult {
  ok: boolean;
  kind?: "auth" | "error";
  latencyMs?: number;
  modelCount?: number;
  modelListed?: boolean;
  accountEmail?: string | null;
  warning?: string;
  message?: string;
}

function isRouteMissingError(cause: unknown): boolean {
  if (cause && typeof cause === "object" && "status" in cause) {
    const status = Number((cause as { status?: unknown }).status);
    if (status === 404 || status === 405) return true;
  }
  const message = cause instanceof Error ? cause.message : String(cause ?? "");
  return /\bHTTP\s+(?:404|405)\b/i.test(message);
}

function useProfileScopeGuard(profile: string) {
  const store = useStore();
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  return useCallback(
    (startGen: number, expectedStoreProfile: string) =>
      mountedRef.current &&
      isCurrentProfileGeneration(startGen) &&
      profileRef.current === profile &&
      store.get(activeProfileAtom) === expectedStoreProfile,
    [profile, store],
  );
}

export function useSubscriptionModelOptions(profile: string, enabled = true) {
  const { getModelOptions } = useGateway();
  const scope = backendScopeKey();
  return useQuery<ModelOptionsResult>({
    queryKey: modelOptionsQueryKey(profile, scope),
    enabled,
    queryFn: async () => {
      const result = await getModelOptions(undefined, profile);
      return result ?? { providers: [] };
    },
    staleTime: MODEL_OPTIONS_CACHE_TTL_MS,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function useSetSubscriptionDefaultModel(profile: string) {
  const store = useStore();
  const queryClient = useQueryClient();
  const { data: config } = useConfig(true, profile);
  const saveConfig = useSaveConfig(profile);
  const isScopeActive = useProfileScopeGuard(profile);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string>("");
  const [savedModel, setSavedModel] = useState<string | null>(null);

  const setDefaultModel = useCallback(
    async (params: { providerId: string; providerName: string; model: string }) => {
      const model = params.model.trim();
      const providerId = params.providerId.trim();
      if (!providerId || !model) {
        setError("请先选择或输入模型 ID。");
        return false;
      }
      const startGen = getProfileSwitchGeneration();
      const startStoreProfile = store.get(activeProfileAtom);
      setIsPending(true);
      setError("");
      setSavedModel(null);
      try {
        const patch = buildSubscriptionDefaultModelPatch(config, { providerId, model });
        if (typeof saveConfig.mutateAsync === "function") {
          await saveConfig.mutateAsync(patch);
        } else if (typeof saveConfig.mutate === "function") {
          await new Promise<void>((resolve, reject) => {
            saveConfig.mutate(patch, {
              onSuccess: () => resolve(),
              onError: (err) => reject(err),
            });
          });
        }

        if (!isScopeActive(startGen, startStoreProfile)) return false;

        rememberLastUsedModel({
          model,
          provider: providerId,
          providerName: params.providerName,
        });

        if (profile === "default") {
          void syncDefaultModelToFollowingAgents({
            config: patch,
            providerId,
            modelChanged: true,
          });
        }

        invalidateModelOptionsCache();
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["config"] }),
          queryClient.invalidateQueries({ queryKey: ["model-info"] }),
          queryClient.invalidateQueries({ queryKey: ["model-options"] }),
          queryClient.invalidateQueries({ queryKey: ["profiles"] }),
        ]);
        void refreshModelOptions(queryClient);

        if (!isScopeActive(startGen, startStoreProfile)) return false;
        setSavedModel(model);
        return true;
      } catch (cause) {
        if (isScopeActive(startGen, startStoreProfile)) {
          setError(cause instanceof Error ? cause.message : String(cause || "设置默认模型失败，请重试。"));
        }
        return false;
      } finally {
        if (isScopeActive(startGen, startStoreProfile)) {
          setIsPending(false);
        }
      }
    },
    [config, isScopeActive, profile, queryClient, saveConfig, store],
  );

  const resetFeedback = useCallback(() => {
    setError("");
    setSavedModel(null);
  }, []);

  return {
    setDefaultModel,
    isPending,
    error,
    savedModel,
    resetFeedback,
  };
}

export function useSubscriptionConnectionTools(profile: string) {
  const store = useStore();
  const queryClient = useQueryClient();
  const { getModelOptions } = useGateway();
  const isScopeActive = useProfileScopeGuard(profile);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState("");
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<SubscriptionConnectionTestResult | null>(null);

  const fetchFreshModelOptions = useCallback(async (): Promise<ModelOptionsResult> => {
    try {
      const restResult = await fetchJSON(
        withProfileQuery("/api/model/options?refresh=true", profile),
        undefined,
        ModelOptionsResult,
      );
      if (!restResult || !Array.isArray(restResult.providers)) {
        throw new Error("服务返回了无效的模型列表响应");
      }
      invalidateModelOptionsCache();
      queryClient.setQueryData(modelOptionsQueryKey(profile), restResult);
      return restResult;
    } catch (cause) {
      // Only fall back to gateway WS model.options when an older backend lacks
      // the REST /api/model/options route (HTTP 404/405). Never mask 5xx,
      // timeout, or network failures with a potentially cached WS response.
      if (!isRouteMissingError(cause)) {
        throw cause;
      }
      invalidateModelOptionsCache();
      const gwResult = await getModelOptions(undefined, profile);
      if (!gwResult || !Array.isArray(gwResult.providers)) {
        throw new Error("无法获取订阅模型列表");
      }
      queryClient.setQueryData(modelOptionsQueryKey(profile), gwResult);
      return gwResult;
    }
  }, [getModelOptions, profile, queryClient]);

  const refreshModels = useCallback(async () => {
    const startGen = getProfileSwitchGeneration();
    const startStoreProfile = store.get(activeProfileAtom);
    setIsRefreshing(true);
    setRefreshError("");
    try {
      await fetchFreshModelOptions();
    } catch (cause) {
      if (isScopeActive(startGen, startStoreProfile)) {
        setRefreshError(cause instanceof Error ? cause.message : String(cause || "刷新模型列表失败，请重试。"));
      }
    } finally {
      if (isScopeActive(startGen, startStoreProfile)) {
        setIsRefreshing(false);
      }
    }
  }, [fetchFreshModelOptions, isScopeActive, store]);

  const testConnection = useCallback(
    async (provider: OAuthProvider, targetModel?: string): Promise<SubscriptionConnectionTestResult> => {
      if (!provider.status.logged_in) {
        const res: SubscriptionConnectionTestResult = {
          ok: false,
          kind: "auth",
          message: "当前订阅尚未登录，请前往「账号订阅」完成登录后再测试连接。",
        };
        setTestResult(res);
        return res;
      }

      const startGen = getProfileSwitchGeneration();
      const startStoreProfile = store.get(activeProfileAtom);
      setIsTesting(true);
      setTestResult(null);
      const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
      const commitResult = (res: SubscriptionConnectionTestResult) => {
        if (isScopeActive(startGen, startStoreProfile)) setTestResult(res);
        return res;
      };

      try {
        let freshProvider: OAuthProvider | undefined;
        try {
          const oauthRes = await fetchJSON(
            withProfileQuery("/api/providers/oauth?refresh=true", profile),
            undefined,
            OAuthProvidersResponse,
          );
          if (!oauthRes || !Array.isArray(oauthRes.providers)) {
            return commitResult({
              ok: false,
              kind: "error",
              message: "无法解析订阅授权状态，请稍后重试。",
            });
          }
          if (!isScopeActive(startGen, startStoreProfile)) {
            return { ok: false, kind: "error", message: "档案已切换" };
          }
          queryClient.setQueryData<OAuthProvider[]>(["oauth-providers", profile], oauthRes.providers);
          freshProvider = oauthRes.providers.find((item) => item.id === provider.id);
        } catch (oauthCause) {
          return commitResult({
            ok: false,
            kind: "error",
            message: oauthCause instanceof Error ? oauthCause.message : String(oauthCause || "无法读取订阅授权状态"),
          });
        }

        if (!freshProvider) {
          return commitResult({
            ok: false,
            kind: "auth",
            message: "内核未返回该订阅服务商的授权状态，请前往「账号订阅」确认登录。",
          });
        }

        if (!freshProvider.status.logged_in) {
          return commitResult({
            ok: false,
            kind: "auth",
            message: "订阅登录态已失效，请前往「账号订阅」重新登录。",
          });
        }
        if (isSubscriptionProviderExpired(freshProvider)) {
          return commitResult({
            ok: false,
            kind: "auth",
            message: "订阅授权已过期，请前往「账号订阅」重新登录。",
          });
        }
        if (freshProvider.status.error) {
          return commitResult({
            ok: false,
            kind: "auth",
            message: freshProvider.status.error,
          });
        }

        const options = await fetchFreshModelOptions();
        if (!isScopeActive(startGen, startStoreProfile)) {
          return { ok: false, kind: "error", message: "档案已切换" };
        }
        const row = findSubscriptionModelProviderRow(options, freshProvider);
        if (!row || (row as { authenticated?: unknown }).authenticated === false) {
          return commitResult({
            ok: false,
            kind: "auth",
            message: "订阅未通过内核鉴权或登录态已失效，请前往「账号订阅」重新登录。",
          });
        }
        if (row.catalog_state === "reauth") {
          return commitResult({
            ok: false,
            kind: "auth",
            message: "订阅授权需要重新验证，请前往「账号订阅」重新登录。",
          });
        }
        if (row.catalog_state === "error") {
          return commitResult({
            ok: false,
            kind: "error",
            message: row.warning || "拉取订阅模型列表失败，请检查网络后重试。",
          });
        }

        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        const latencyMs = Math.max(1, Math.round(now - startedAt));
        const models = row.models ?? [];
        const trimmedTarget = (targetModel ?? "").trim();
        return commitResult({
          ok: true,
          latencyMs,
          modelCount: models.length,
          modelListed: trimmedTarget ? models.includes(trimmedTarget) : true,
          accountEmail: freshProvider.status.account_email || freshProvider.status.email || null,
          warning: row.warning,
        });
      } catch (cause) {
        return commitResult({
          ok: false,
          kind: "error",
          message: cause instanceof Error ? cause.message : String(cause || "连接测试失败，请稍后重试。"),
        });
      } finally {
        if (isScopeActive(startGen, startStoreProfile)) {
          setIsTesting(false);
        }
      }
    },
    [fetchFreshModelOptions, isScopeActive, profile, queryClient, store],
  );

  const clearTestResult = useCallback(() => {
    setTestResult(null);
    setRefreshError("");
  }, []);

  return {
    refreshModels,
    testConnection,
    isRefreshing,
    refreshError,
    isTesting,
    testResult,
    clearTestResult,
  };
}
