import { useEffect, useMemo, useRef, useState } from "react";
import { AiTurboIcon, CtrlArrowLeftIcon, CtrlArrowRightIcon, ImDriveIcon, NavExternalIcon, NavUserIcon, SysKeyIcon, SysLockIcon, UiEyeIcon, UiEyeOffIcon } from "@hermes/icons";
import type { ProviderProbeResult } from "@hermes/protocol";
import { Alert, Button } from "@hermes/shared-ui";
import { useConfig, useModelInfo, useSaveConfig } from "@/hooks/use-config";
import { useEnvVars, useRevealEnv, useSetEnv } from "@/hooks/use-env";
import { useGateway } from "@/hooks/use-gateway";
import { useOAuthProviders } from "@/hooks/use-oauth-providers";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useProviderCatalog } from "@/hooks/use-provider-catalog";
import { openExternalUrl } from "@/lib/external-links";
import { syncDefaultModelToFollowingAgents } from "@/lib/bots/default-chief-of-staff";
import { rememberLastUsedModel } from "@/lib/last-used-model";
import { RECOMMENDED_LOCAL_CONTEXT_LENGTH } from "@/lib/local-provider-context";
import { hasConfiguredModel, translateOnboardingProbeError } from "@/lib/onboarding-state";
import {
  buildProviderConfigUpdate, buildProviderOrderUpdate, customProviderPresetsFromConfig,
  desktopRuntimeProvider, detectCustomApiModeFromUrl, getProviderCredentialPreview,
  getProviderEntry, getStoredProviderApiKey, providerApiKeyLabels,
  providerHasSavedCredentials, sortProvidersForModelsPage, type ProviderPreset,
} from "@/lib/provider-catalog";
import { getProviderIconUrl } from "@/lib/provider-icons";
import { probeAnthropicMessagesProvider, probeChatCompletionsProvider, probeGeminiProvider } from "@/lib/provider-probe";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import { OAuthProvidersSection } from "@/routes/settings-oauth-section";
import { findCatalogProvider, formatFriendlyModelLabel, isWritableEnvKey, ONBOARDING_CODING_PLANS, ONBOARDING_DIRECT_PROVIDERS, ONBOARDING_LOCAL_PRESETS } from "./onboarding-presets";
import { CustomEndpointForm, LocalModelForm, ModelProbeRow, type ProbeFeedback } from "./step-model-extra-paths";
import { LocalDiscoveryCard } from "./local-discovery-card";
import s from "./onboarding-steps.module.css";

const OAUTH_FALLBACK_MODELS: Record<string, string> = {
  "openai-codex": "gpt-6.3-astra",
  "google-ai-ultra": "gemini-4-neon",
  xai: "grok-4.6",
  nous: "hermes-4-70b",
};

export type ModelSetupPath = "direct" | "subscription" | "custom" | "local";

export interface StepModelSetupProps {
  backendReady: boolean;
  replay: boolean;
  onBack: () => void;
  onSkip: () => void;
  onSaved: () => void;
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function StepModelSetup({
  backendReady,
  replay,
  onBack,
  onSkip,
  onSaved,
}: StepModelSetupProps) {
  const profile = useActiveProfileName();
  const { catalog } = useProviderCatalog();
  const { data: config } = useConfig(backendReady);
  const { data: modelInfo } = useModelInfo();
  const { data: envVars } = useEnvVars();
  const [path, setPath] = useState<ModelSetupPath>("direct");
  const { data: oauthProviders } = useOAuthProviders(backendReady && path === "subscription");
  const saveConfig = useSaveConfig();
  const setEnv = useSetEnv();
  const revealEnv = useRevealEnv();
  const { probeProvider, setRuntimeModel } = useGateway();

  const [directProviderId, setDirectProviderId] = useState<string>("deepseek");
  const [codingPlanId, setCodingPlanId] = useState<string>("alibaba-coding-cn");
  const [localPresetId, setLocalPresetId] = useState<string>("ollama");
  const [directTouched, setDirectTouched] = useState(false);
  const [codingPlanTouched, setCodingPlanTouched] = useState(false);
  const initialOauthIdsRef = useRef<Set<string> | null>(null);

  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [selectedModel, setSelectedModel] = useState("deepseek-v4-flash");

  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customApiKey, setCustomApiKey] = useState("");
  const [customModel, setCustomModel] = useState("");
  const [showCustomKey, setShowCustomKey] = useState(false);

  const [localBaseUrl, setLocalBaseUrl] = useState(ONBOARDING_LOCAL_PRESETS[0].baseUrl);
  const [localModel, setLocalModel] = useState(ONBOARDING_LOCAL_PRESETS[0].model);
  const [localContextWindow, setLocalContextWindow] = useState(
    String(RECOMMENDED_LOCAL_CONTEXT_LENGTH),
  );
  const [localApiKey, setLocalApiKey] = useState("");

  const [probe, setProbe] = useState<ProbeFeedback>({ status: "idle" });
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);

  const activeDirectMeta = useMemo(
    () =>
      ONBOARDING_DIRECT_PROVIDERS.find((item) => item.id === directProviderId) ??
      ONBOARDING_DIRECT_PROVIDERS[0],
    [directProviderId],
  );

  const activeCodingMeta = useMemo(
    () =>
      ONBOARDING_CODING_PLANS.find((item) => item.id === codingPlanId) ??
      ONBOARDING_CODING_PLANS[0],
    [codingPlanId],
  );

  const activeLocalPreset = useMemo(
    () =>
      ONBOARDING_LOCAL_PRESETS.find((item) => item.id === localPresetId) ??
      ONBOARDING_LOCAL_PRESETS[0],
    [localPresetId],
  );

  const activeCatalogPreset = useMemo<ProviderPreset | undefined>(() => {
    if (path === "direct") return findCatalogProvider(catalog.providers, directProviderId);
    if (path === "subscription") return findCatalogProvider(catalog.providers, codingPlanId);
    return undefined;
  }, [catalog.providers, codingPlanId, directProviderId, path]);

  useEffect(() => {
    if (!activeCatalogPreset) return;
    setSelectedModel(activeCatalogPreset.defaultModel);
    setApiKey("");
    setShowKey(false);
    setProbe({ status: "idle" });
    setSaveError("");
  }, [activeCatalogPreset?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const detectedCustomApiMode = useMemo(
    () => detectCustomApiModeFromUrl(customBaseUrl),
    [customBaseUrl],
  );

  const activeHasSavedCredential = useMemo(() => {
    if (!activeCatalogPreset) return false;
    return providerHasSavedCredentials(config, activeCatalogPreset.id, envVars, activeCatalogPreset);
  }, [activeCatalogPreset, config, envVars]);

  const savedCredentialPreview = useMemo(() => {
    if (!activeCatalogPreset) return undefined;
    return getProviderCredentialPreview(config, envVars, activeCatalogPreset);
  }, [activeCatalogPreset, config, envVars]);

  const loggedInOauthProviders = useMemo(
    () => (oauthProviders ?? []).filter((provider) => provider.status.logged_in),
    [oauthProviders],
  );
  useEffect(() => {
    if (oauthProviders && initialOauthIdsRef.current === null) {
      initialOauthIdsRef.current = new Set(loggedInOauthProviders.map((provider) => provider.id));
    }
  }, [loggedInOauthProviders, oauthProviders]);

  const alreadyConfigured = hasConfiguredModel(modelInfo);
  const newlyLoggedInOauth = useMemo(
    () => loggedInOauthProviders.find((p) => initialOauthIdsRef.current && !initialOauthIdsRef.current.has(p.id)),
    [loggedInOauthProviders],
  );
  const oauthToActivate = newlyLoggedInOauth ?? (!alreadyConfigured ? loggedInOauthProviders[0] : undefined);

  const resolveSavedPresetKey = async (preset: ProviderPreset): Promise<string> => {
    const canReveal = typeof revealEnv?.mutateAsync === "function";
    const entry = getProviderEntry(config, preset.id);
    const savedKeyEnv = String(entry.key_env || entry.api_key_env || "").trim();
    if (savedKeyEnv && canReveal) {
      const revealed = await revealEnv.mutateAsync(savedKeyEnv);
      if (revealed?.value?.trim()) return revealed.value.trim();
    }
    if (canReveal) {
      for (const envKey of providerApiKeyLabels(preset)) {
        if (!isWritableEnvKey(envKey) || !envVars?.[envKey]?.is_set) continue;
        const revealed = await revealEnv.mutateAsync(envKey);
        if (revealed?.value?.trim()) return revealed.value.trim();
      }
    }
    return config ? getStoredProviderApiKey(config, preset.id) : "";
  };

  const handleSelectLocalPreset = (presetId: string) => {
    const preset = ONBOARDING_LOCAL_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    setLocalPresetId(preset.id);
    setLocalBaseUrl(preset.baseUrl);
    setLocalModel(preset.model);
    setProbe({ status: "idle" });
    setSaveError("");
  };

  const runProbe = async () => {
    setSaveError("");

    if (path === "direct" || path === "subscription") {
      if (!activeCatalogPreset) return;
      const trimmedKey = apiKey.trim();
      const targetModel = selectedModel.trim() || activeCatalogPreset.defaultModel;
      if (!trimmedKey && !activeHasSavedCredential) {
        setProbe({ status: "error", message: "请先粘贴 API Key 再测试连通。" });
        return;
      }

      setProbe({ status: "pending" });
      try {
        const resolvedKey = trimmedKey || (activeHasSavedCredential ? await resolveSavedPresetKey(activeCatalogPreset) : "");
        let result: ProviderProbeResult;
        if (activeCatalogPreset.id === "gemini") {
          result = await probeGeminiProvider({ apiKey: resolvedKey, baseUrl: activeCatalogPreset.baseUrl, model: targetModel });
        } else if (activeCatalogPreset.apiMode === "anthropic_messages" && activeCatalogPreset.supportsModelListing !== true) {
          result = await probeAnthropicMessagesProvider({ apiKey: resolvedKey, baseUrl: activeCatalogPreset.baseUrl, model: targetModel });
        } else if (activeCatalogPreset.supportsModelListing === false || !backendReady) {
          result = await probeChatCompletionsProvider({ apiKey: resolvedKey, baseUrl: activeCatalogPreset.baseUrl, model: targetModel });
        } else {
          result = await probeProvider({
            provider: desktopRuntimeProvider(activeCatalogPreset.id),
            api_key: resolvedKey || undefined,
            base_url: activeCatalogPreset.baseUrl,
            api_mode: activeCatalogPreset.apiMode,
            timeout_ms: 8000,
          });
        }

        if (result.ok) {
          const catalogModel = activeCatalogPreset.models.find((m) => m.id === targetModel);
          setProbe({
            status: "ok",
            modelLabel: formatFriendlyModelLabel(targetModel, catalogModel?.label),
            latencyMs: result.latency_ms,
          });
        } else {
          setProbe({ status: "error", message: translateOnboardingProbeError(result) });
        }
      } catch (error) {
        setProbe({ status: "error", message: translateOnboardingProbeError(null, error) });
      }
      return;
    }

    const isLocal = path === "local";
    const baseUrl = (isLocal ? localBaseUrl : customBaseUrl).trim();
    const model = (isLocal ? localModel : customModel).trim();
    const key = (isLocal ? localApiKey : customApiKey).trim();
    if (!isValidHttpUrl(baseUrl)) {
      setProbe({
        status: "error",
        message: isLocal
          ? "请填入有效的本机服务地址（如 http://127.0.0.1:11434/v1）。"
          : "请填入以 http:// 或 https:// 开头的接口地址。",
      });
      return;
    }
    if (!model) {
      setProbe({ status: "error", message: "请填写要使用的模型名称。" });
      return;
    }

    setProbe({ status: "pending" });
    try {
      const result = !isLocal && detectedCustomApiMode === "anthropic_messages"
        ? await probeAnthropicMessagesProvider({ apiKey: key, baseUrl, model })
        : await probeChatCompletionsProvider({ apiKey: key, baseUrl, model });
      if (result.ok) {
        setProbe({ status: "ok", modelLabel: model, latencyMs: result.latency_ms });
      } else {
        setProbe({ status: "error", message: translateOnboardingProbeError(result) });
      }
    } catch (error) {
      setProbe({ status: "error", message: translateOnboardingProbeError(null, error) });
    }
  };

  const handleSaveAndNext = async () => {
    setSaveError("");
    const trimmedKey = apiKey.trim();
    const shouldActivateOauth = path === "subscription" && !trimmedKey && !codingPlanTouched && Boolean(oauthToActivate);
    if (
      (path === "direct" && !trimmedKey && !directTouched && alreadyConfigured) ||
      (path === "subscription" && !trimmedKey && !codingPlanTouched && !oauthToActivate && alreadyConfigured)
    ) {
      onSaved();
      return;
    }

    if (!backendReady || !config) {
      setSaveError("本地引擎正在完成最后准备，请稍候 2 秒再保存，或先点「先跳过逛逛」。");
      return;
    }

    if (shouldActivateOauth && oauthToActivate) {
      setSaving(true);
      try {
        let targetModel = "";
        try {
          const rec = await fetchJSON<{ model?: string }>(
            withProfileQuery(`/api/model/recommended-default?provider=${encodeURIComponent(oauthToActivate.id)}`, profile),
          );
          targetModel = rec?.model?.trim() || "";
        } catch { /* fallback below */ }
        targetModel = targetModel || OAUTH_FALLBACK_MODELS[oauthToActivate.id] || "";
        const prevModel = config.model && typeof config.model === "object" && !Array.isArray(config.model)
          ? (config.model as Record<string, unknown>) : {};
        const nextConfig = {
          ...config,
          model: { ...prevModel, provider: oauthToActivate.id, ...(targetModel ? { default: targetModel } : {}), base_url: null, api_key: null },
        };
        await saveConfig.mutateAsync(nextConfig);
        void syncDefaultModelToFollowingAgents({ config: nextConfig, providerId: oauthToActivate.id, modelChanged: true });
        if (targetModel) {
          rememberLastUsedModel({ model: targetModel, provider: oauthToActivate.id, providerName: oauthToActivate.name });
          try { await setRuntimeModel(targetModel, oauthToActivate.id); } catch { /* best-effort */ }
        }
        onSaved();
      } catch (error) {
        setSaveError(error instanceof Error ? error.message : "保存订阅模型失败，请重试。");
      } finally {
        setSaving(false);
      }
      return;
    }

    if (path === "direct" || path === "subscription") {
      if (!activeCatalogPreset) return;
      const targetModel = selectedModel.trim() || activeCatalogPreset.defaultModel;
      if (!trimmedKey && !activeHasSavedCredential) {
        setSaveError("请先粘贴 API Key，或点击左侧「先跳过逛逛」稍后再配。");
        return;
      }

      setSaving(true);
      try {
        const envUpdates: Array<{ key: string; value: string }> = [];
        if (trimmedKey && isWritableEnvKey(activeCatalogPreset.apiKeyLabel)) {
          await setEnv.mutateAsync({ key: activeCatalogPreset.apiKeyLabel, value: trimmedKey });
          envUpdates.push({ key: activeCatalogPreset.apiKeyLabel, value: trimmedKey });
        }
        const nextConfig = buildProviderConfigUpdate(config, activeCatalogPreset, {
          apiKey: trimmedKey,
          baseUrl: activeCatalogPreset.baseUrl,
          model: targetModel,
        });
        await saveConfig.mutateAsync(nextConfig);
        void syncDefaultModelToFollowingAgents({ envUpdates, config: nextConfig, providerId: activeCatalogPreset.id, modelChanged: true });
        rememberLastUsedModel({
          model: targetModel,
          provider: desktopRuntimeProvider(activeCatalogPreset.id),
          providerName: activeCatalogPreset.name,
        });
        try {
          await setRuntimeModel(targetModel, desktopRuntimeProvider(activeCatalogPreset.id));
        } catch {
          // Best-effort hot switch; config.yaml already persisted.
        }
        onSaved();
      } catch (error) {
        setSaveError(error instanceof Error ? error.message : "保存失败，请重试。");
      } finally {
        setSaving(false);
      }
      return;
    }

    const isLocal = path === "local";
    const baseUrl = (isLocal ? localBaseUrl : customBaseUrl).trim();
    const model = (isLocal ? localModel : customModel).trim();
    const key = (isLocal ? localApiKey : customApiKey).trim();
    const contextWindow = isLocal ? localContextWindow.trim() : "";

    if (!isValidHttpUrl(baseUrl)) {
      setSaveError("请填写以 http:// 或 https:// 开头的接口地址。");
      return;
    }
    if (!model) {
      setSaveError("请填写模型名称。");
      return;
    }

    setSaving(true);
    try {
      const host = new URL(baseUrl).host || "endpoint";
      const slug = host
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/(^-|-$)/g, "");
      const existingCustom = customProviderPresetsFromConfig(config, catalog.providers);
      const allProviders = sortProvidersForModelsPage(
        [...catalog.providers, ...existingCustom],
        config,
      );
      const existingIds = new Set(allProviders.map((item) => item.id));
      let candidate = `custom:${slug || "endpoint"}`;
      let suffix = 2;
      while (existingIds.has(candidate)) {
        candidate = `custom:${slug || "endpoint"}-${suffix++}`;
      }

      const apiMode = isLocal ? "chat_completions" : detectedCustomApiMode;
      const presetName = isLocal ? `${activeLocalPreset.name} 本机模型` : `自定义接口 (${host})`;
      const customPreset: ProviderPreset = {
        id: candidate,
        name: presetName,
        vendor: isLocal ? "本地部署" : "自定义",
        region: "cn",
        baseUrl,
        apiMode,
        transport: apiMode === "anthropic_messages" ? "anthropic_messages" : "openai_chat",
        apiKeyLabel: "API Key",
        defaultModel: model,
        models: [{ id: model, supportsTools: true }],
        isCustom: true,
      };
      const nextConfig = buildProviderOrderUpdate(
        buildProviderConfigUpdate(config, customPreset, {
          apiKey: key,
          baseUrl,
          model,
          contextWindow,
        }),
        [candidate, ...allProviders.map((item) => item.id)],
      );
      await saveConfig.mutateAsync(nextConfig);
      void syncDefaultModelToFollowingAgents({ config: nextConfig, providerId: candidate, modelChanged: true });
      rememberLastUsedModel({ model, provider: candidate, providerName: presetName });
      try {
        await setRuntimeModel(model, candidate);
      } catch {
        // Best-effort live switch.
      }
      onSaved();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "保存模型配置失败，请重试。");
    } finally {
      setSaving(false);
    }
  };

  const switchPath = (next: ModelSetupPath) => {
    setPath(next);
    setProbe({ status: "idle" });
    setSaveError("");
  };

  return (
    <div className={s.stepWrap} data-testid="onboarding-step-model">
      <div className={s.stepHeader}>
        <h1>给 Hermes 接通一个 AI 大脑</h1>
        <p>只需选择最顺手的一种方式，随时可在「配置 → 模型」新增或切换其他模型。</p>
      </div>

      <LocalDiscoveryCard
        variant="onboarding"
        backendReady={backendReady}
        onConnected={() => onSaved()}
        onPrefillCustomEndpoint={({ baseUrl }) => {
          setPath("custom");
          setCustomBaseUrl(baseUrl);
          setProbe({ status: "idle" });
          setSaveError("");
        }}
      />

      <div className={s.pathGrid} role="tablist" aria-label="模型接入方式">
        <button type="button" role="tab" aria-selected={path === "direct"} className={s.pathCard} data-active={path === "direct" ? "true" : undefined} onClick={() => switchPath("direct")}>
          <div className={s.pathCardTop}>
            <span className={s.pathIcon} data-active={path === "direct" ? "true" : undefined}><AiTurboIcon size={16} /></span>
            <span className={s.recommendPill}>推荐</span>
          </div>
          <strong>国内主流直连</strong>
          <span>DeepSeek、通义、智谱、Kimi、豆包</span>
        </button>

        <button type="button" role="tab" aria-selected={path === "subscription"} className={s.pathCard} data-active={path === "subscription" ? "true" : undefined} onClick={() => switchPath("subscription")}>
          <div className={s.pathCardTop}>
            <span className={s.pathIcon} data-active={path === "subscription" ? "true" : undefined}><NavUserIcon size={16} /></span>
          </div>
          <strong>订阅账号登录</strong>
          <span>Coding Plan 或浏览器一键授权</span>
        </button>

        <button type="button" role="tab" aria-selected={path === "custom"} className={s.pathCard} data-active={path === "custom" ? "true" : undefined} onClick={() => switchPath("custom")}>
          <div className={s.pathCardTop}>
            <span className={s.pathIcon} data-active={path === "custom" ? "true" : undefined}><SysKeyIcon size={16} /></span>
          </div>
          <strong>已有 Key / 中转</strong>
          <span>填兼容地址与 Key 自动识别</span>
        </button>

        <button type="button" role="tab" aria-selected={path === "local"} className={s.pathCard} data-active={path === "local" ? "true" : undefined} onClick={() => switchPath("local")}>
          <div className={s.pathCardTop}>
            <span className={s.pathIcon} data-active={path === "local" ? "true" : undefined}><ImDriveIcon size={16} /></span>
          </div>
          <strong>本机私有模型</strong>
          <span>Ollama / LM Studio / vLLM</span>
        </button>
      </div>

      <section className={s.modelCard}>
        {path === "direct" && activeCatalogPreset && (
          <div className={s.formStack}>
            <div className={s.fieldBlock}>
              <div className={s.fieldHeader}>
                <label className={s.fieldLabel}>1. 选择服务商</label>
                <span className={s.fieldHint}>已自动预填官方直连地址</span>
              </div>
              <div className={s.providerPills} role="radiogroup" aria-label="选择国内主流服务商">
                {ONBOARDING_DIRECT_PROVIDERS.map((item) => {
                  const preset = findCatalogProvider(catalog.providers, item.id);
                  const iconUrl = getProviderIconUrl(preset?.icon);
                  const selected = directProviderId === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={s.providerPill}
                      data-active={selected ? "true" : undefined}
                      onClick={() => { setDirectProviderId(item.id); setDirectTouched(true); }}
                    >
                      {iconUrl ? (
                        <img className={s.providerPillIcon} src={iconUrl} alt="" aria-hidden="true" />
                      ) : (
                        <span className={s.providerPillDot} aria-hidden="true" />
                      )}
                      <span>{item.shortName}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={s.fieldBlock}>
              <div className={s.fieldHeader}>
                <label className={s.fieldLabel} htmlFor="onboarding-direct-key">2. 粘贴 API Key</label>
                <button
                  type="button"
                  className={s.fieldLink}
                  onClick={() => void openExternalUrl(activeDirectMeta.signupUrl)}
                >
                  <span>还没有？去 {activeDirectMeta.platformName} 获取</span>
                  <NavExternalIcon size={12} aria-hidden="true" />
                </button>
              </div>
              <div className={s.secretField}>
                <input
                  id="onboarding-direct-key"
                  className={s.input}
                  type={showKey ? "text" : "password"}
                  value={apiKey}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    savedCredentialPreview
                      ? `已保存密钥（${savedCredentialPreview}），留空沿用或粘贴新密钥`
                      : `粘贴你的 ${activeDirectMeta.shortName} API Key（例如 sk-...）`
                  }
                  onChange={(event) => setApiKey(event.target.value)}
                />
                <button
                  type="button"
                  className={s.eyeBtn}
                  aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
                  onClick={() => setShowKey((prev) => !prev)}
                >
                  {showKey ? <UiEyeOffIcon size={16} /> : <UiEyeIcon size={16} />}
                </button>
              </div>
            </div>

            <div className={s.fieldBlock}>
              <div className={s.fieldHeader}>
                <label className={s.fieldLabel} htmlFor="onboarding-direct-model">
                  3. 默认模型（已自动推荐）
                </label>
                <span className={s.modelTag}>{activeDirectMeta.recommendedModelTag}</span>
              </div>
              <select
                id="onboarding-direct-model"
                className={s.select}
                value={selectedModel}
                onChange={(event) => { setSelectedModel(event.target.value); setDirectTouched(true); }}
              >
                {activeCatalogPreset.models.map((item) => (
                  <option key={item.id} value={item.id}>
                    {formatFriendlyModelLabel(item.id, item.label)}
                  </option>
                ))}
              </select>
            </div>

            <ModelProbeRow probe={probe} disabled={saving} onProbe={() => void runProbe()} />
          </div>
        )}

        {path === "subscription" && activeCatalogPreset && (
          <div className={s.formStack}>
            <div className={s.fieldBlock}>
              <div className={s.fieldHeader}>
                <label className={s.fieldLabel}>国内 Coding Plan 快捷配置</label>
                <button
                  type="button"
                  className={s.fieldLink}
                  onClick={() => void openExternalUrl(activeCodingMeta.signupUrl)}
                >
                  <span>前往 {activeCodingMeta.platformName}</span>
                  <NavExternalIcon size={12} aria-hidden="true" />
                </button>
              </div>
              <div className={s.codingPlanGrid}>
                {ONBOARDING_CODING_PLANS.map((plan) => {
                  const preset = findCatalogProvider(catalog.providers, plan.id);
                  const iconUrl = getProviderIconUrl(preset?.icon);
                  const selected = codingPlanId === plan.id;
                  return (
                    <button
                      key={plan.id}
                      type="button"
                      className={s.codingPlanBtn}
                      data-active={selected ? "true" : undefined}
                      onClick={() => { setCodingPlanId(plan.id); setCodingPlanTouched(true); }}
                    >
                      {iconUrl && <img className={s.providerPillIcon} src={iconUrl} alt="" aria-hidden="true" />}
                      <span>{plan.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={s.fieldBlock}>
              <label className={s.fieldLabel} htmlFor="onboarding-coding-key">
                套餐专属 API Key
              </label>
              <div className={s.secretField}>
                <input
                  id="onboarding-coding-key"
                  className={s.input}
                  type={showKey ? "text" : "password"}
                  value={apiKey}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    savedCredentialPreview
                      ? `已保存套餐密钥（${savedCredentialPreview}），留空可沿用`
                      : `粘贴 ${activeCodingMeta.label} API Key`
                  }
                  onChange={(event) => setApiKey(event.target.value)}
                />
                <button
                  type="button"
                  className={s.eyeBtn}
                  aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
                  onClick={() => setShowKey((prev) => !prev)}
                >
                  {showKey ? <UiEyeOffIcon size={16} /> : <UiEyeIcon size={16} />}
                </button>
              </div>
            </div>

            <div className={s.fieldBlock}>
              <label className={s.fieldLabel} htmlFor="onboarding-coding-model">
                推荐默认模型
              </label>
              <select
                id="onboarding-coding-model"
                className={s.select}
                value={selectedModel}
                onChange={(event) => { setSelectedModel(event.target.value); setCodingPlanTouched(true); }}
              >
                {activeCatalogPreset.models.map((item) => (
                  <option key={item.id} value={item.id}>
                    {formatFriendlyModelLabel(item.id, item.label)}
                  </option>
                ))}
              </select>
            </div>

            <ModelProbeRow probe={probe} disabled={saving} onProbe={() => void runProbe()} />

            <div className={s.oauthDivider}>
              <span>或通过浏览器一键授权登录账号</span>
            </div>

            {backendReady ? (
              <div className={s.oauthWrap}>
                <OAuthProvidersSection excludeProviders={["claude-code", "anthropic"]} />
              </div>
            ) : (
              <p className={s.fieldHint}>本地引擎就绪后即可显示浏览器一键授权登录入口。</p>
            )}
          </div>
        )}

        {path === "custom" && (
          <CustomEndpointForm
            baseUrl={customBaseUrl}
            apiKey={customApiKey}
            model={customModel}
            showKey={showCustomKey}
            detectedApiMode={detectedCustomApiMode}
            probe={probe}
            saving={saving}
            onBaseUrlChange={setCustomBaseUrl}
            onApiKeyChange={setCustomApiKey}
            onModelChange={setCustomModel}
            onToggleShowKey={() => setShowCustomKey((prev) => !prev)}
            onProbe={() => void runProbe()}
          />
        )}

        {path === "local" && (
          <LocalModelForm
            presetId={localPresetId}
            activePreset={activeLocalPreset}
            baseUrl={localBaseUrl}
            model={localModel}
            contextWindow={localContextWindow}
            apiKey={localApiKey}
            probe={probe}
            saving={saving}
            onSelectPreset={handleSelectLocalPreset}
            onBaseUrlChange={setLocalBaseUrl}
            onModelChange={setLocalModel}
            onContextWindowChange={setLocalContextWindow}
            onApiKeyChange={setLocalApiKey}
            onProbe={() => void runProbe()}
          />
        )}

        <div className={s.privacyBar}>
          <SysLockIcon size={16} aria-hidden="true" />
          <span>你的 API Key 仅保存在本机，不会上传至任何第三方社区服务器。</span>
        </div>
      </section>

      {saveError && <Alert tone="danger" size="sm">{saveError}</Alert>}

      <footer className={s.stepFooter}>
        <Button variant="ghost" size="md" disabled={saving} leadingIcon={<CtrlArrowLeftIcon size={16} />} onClick={onBack}>上一步</Button>
        <div className={s.stepFooterRight}>
          <Button variant="ghost" size="md" disabled={saving} onClick={onSkip}>
            {replay ? "直接看下一步" : "先跳过逛逛"}
          </Button>
          <Button variant="solid" tone="accent" size="lg" loading={saving} trailingIcon={<CtrlArrowRightIcon size={16} />} onClick={() => void handleSaveAndNext()}>
            保存并下一步
          </Button>
        </div>
      </footer>
    </div>
  );
}
