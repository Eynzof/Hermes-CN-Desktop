import { useCallback, useState } from "react";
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
import { withProfileQuery } from "@/lib/session-profile";
import {
  buildSubscriptionDefaultModelPatch,
  findSubscriptionModelProviderRow,
  isSubscriptionProviderExpired,
} from "@/lib/subscription-providers";
import { fetchJSON } from "@/lib/transport";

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

export function useSubscriptionModelOptions(profile: string, enabled = true) {
  const { getModelOptions } = useGateway();
  const scope = backendScopeKey();
  return useQuery<ModelOptionsResult>({
    queryKey: modelOptionsQueryKey(profile, scope),
    enabled,
    queryFn: async () => {
      const result = await getModelOptions();
      return result ?? { providers: [] };
    },
    staleTime: MODEL_OPTIONS_CACHE_TTL_MS,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function useSetSubscriptionDefaultModel(profile: string) {
  const queryClient = useQueryClient();
  const { data: config } = useConfig(true, profile);
  const saveConfig = useSaveConfig(profile);
  const { setRuntimeModel } = useGateway();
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
        ]);
        void refreshModelOptions(queryClient);

        if (typeof setRuntimeModel === "function") {
          try {
            await setRuntimeModel(model, providerId);
          } catch (runtimeError) {
            console.warn("设置订阅默认模型后热切换运行模型失败（默认配置已保存）", runtimeError);
          }
        }

        setSavedModel(model);
        return true;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause || "设置默认模型失败，请重试。"));
        return false;
      } finally {
        setIsPending(false);
      }
    },
    [config, profile, queryClient, saveConfig, setRuntimeModel],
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
  const queryClient = useQueryClient();
  const { getModelOptions } = useGateway();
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
      if (restResult && Array.isArray(restResult.providers)) {
        invalidateModelOptionsCache();
        queryClient.setQueryData(modelOptionsQueryKey(profile), restResult);
        return restResult;
      }
    } catch {
      // Fall back to gateway model.options RPC when REST refresh is unavailable.
    }
    invalidateModelOptionsCache();
    const gwResult = (await getModelOptions()) ?? { providers: [] };
    queryClient.setQueryData(modelOptionsQueryKey(profile), gwResult);
    return gwResult;
  }, [getModelOptions, profile, queryClient]);

  const refreshModels = useCallback(async () => {
    setIsRefreshing(true);
    setRefreshError("");
    try {
      await fetchFreshModelOptions();
    } catch (cause) {
      setRefreshError(cause instanceof Error ? cause.message : String(cause || "刷新模型列表失败，请重试。"));
    } finally {
      setIsRefreshing(false);
    }
  }, [fetchFreshModelOptions]);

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

      setIsTesting(true);
      setTestResult(null);
      const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
      try {
        let freshProvider: OAuthProvider = provider;
        try {
          const oauthRes = await fetchJSON(
            withProfileQuery("/api/providers/oauth?refresh=true", profile),
            undefined,
            OAuthProvidersResponse,
          );
          if (oauthRes && Array.isArray(oauthRes.providers)) {
            queryClient.setQueryData<OAuthProvider[]>(["oauth-providers", profile], oauthRes.providers);
            const matched = oauthRes.providers.find((item) => item.id === provider.id);
            if (matched) freshProvider = matched;
          }
        } catch (oauthCause) {
          const res: SubscriptionConnectionTestResult = {
            ok: false,
            kind: "error",
            message: oauthCause instanceof Error ? oauthCause.message : String(oauthCause || "无法读取订阅授权状态"),
          };
          setTestResult(res);
          return res;
        }

        if (!freshProvider.status.logged_in) {
          const res: SubscriptionConnectionTestResult = {
            ok: false,
            kind: "auth",
            message: "订阅登录态已失效，请前往「账号订阅」重新登录。",
          };
          setTestResult(res);
          return res;
        }
        if (isSubscriptionProviderExpired(freshProvider)) {
          const res: SubscriptionConnectionTestResult = {
            ok: false,
            kind: "auth",
            message: "订阅授权已过期，请前往「账号订阅」重新登录。",
          };
          setTestResult(res);
          return res;
        }
        if (freshProvider.status.error) {
          const res: SubscriptionConnectionTestResult = {
            ok: false,
            kind: "auth",
            message: freshProvider.status.error,
          };
          setTestResult(res);
          return res;
        }

        const options = await fetchFreshModelOptions();
        const row = findSubscriptionModelProviderRow(options, freshProvider);
        if (row?.catalog_state === "reauth") {
          const res: SubscriptionConnectionTestResult = {
            ok: false,
            kind: "auth",
            message: "订阅授权需要重新验证，请前往「账号订阅」重新登录。",
          };
          setTestResult(res);
          return res;
        }
        if (row?.catalog_state === "error") {
          const res: SubscriptionConnectionTestResult = {
            ok: false,
            kind: "error",
            message: row.warning || "拉取订阅模型列表失败，请检查网络后重试。",
          };
          setTestResult(res);
          return res;
        }

        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        const latencyMs = Math.max(1, Math.round(now - startedAt));
        const models = row?.models ?? [];
        const trimmedTarget = (targetModel ?? "").trim();
        const res: SubscriptionConnectionTestResult = {
          ok: true,
          latencyMs,
          modelCount: models.length,
          modelListed: trimmedTarget ? models.includes(trimmedTarget) : true,
          accountEmail: freshProvider.status.account_email || freshProvider.status.email || null,
          warning: row?.warning,
        };
        setTestResult(res);
        return res;
      } catch (cause) {
        const res: SubscriptionConnectionTestResult = {
          ok: false,
          kind: "error",
          message: cause instanceof Error ? cause.message : String(cause || "连接测试失败，请稍后重试。"),
        };
        setTestResult(res);
        return res;
      } finally {
        setIsTesting(false);
      }
    },
    [fetchFreshModelOptions, profile, queryClient],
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
