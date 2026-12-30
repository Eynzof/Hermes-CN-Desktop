import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "jotai";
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
import { formatOperationError } from "@/lib/error-normalizer";
import { RECOMMENDED_LOCAL_CONTEXT_LENGTH } from "@/lib/local-provider-context";
import { hasConfiguredModel } from "@/lib/onboarding-state";
import {
  customProviderPresetsFromConfig,
  desktopRuntimeProvider, detectCustomApiModeFromUrl, getProviderCredentialPreview,
  getProviderEntry, getStoredProviderApiKey, providerApiKeyLabels,
  providerHasSavedCredentials, sortProvidersForModelsPage, type ProviderApiMode, type ProviderPreset,
} from "@/lib/provider-catalog";
import { planProviderWrite, writeProviderEnv } from "@/lib/provider-settings-write";
import { getProviderIconUrl } from "@/lib/provider-icons";
import {
  collectProbeSecrets, isCommandCodeBaseUrl, probeAnthropicMessagesProvider, probeChatCompletionsProvider,
  probeGeminiProvider, probeResponsesProvider, redactProbeSecret, resolveProviderProbeExtraHeaders, sanitizeProbeResult,
} from "@/lib/provider-probe";
import { getProfileSwitchGeneration, isCurrentProfileGeneration, withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import { activeProfileAtom } from "@/stores/ui";
import { OAuthProvidersSection } from "@/routes/settings-oauth-section";
import { findCatalogProvider, formatFriendlyModelLabel, isCatalogModelAvailable, isValidHttpUrl, isWritableEnvKey, ONBOARDING_CODING_PLANS, ONBOARDING_DIRECT_PROVIDERS, ONBOARDING_LOCAL_PRESETS, resolveOnboardingPresetPath } from "./onboarding-presets";
import { buildOnboardingProbeErrorFeedback, CustomEndpointForm, LocalModelForm, ModelProbeRow, type ProbeFeedback } from "./step-model-extra-paths";
import { LocalDiscoveryCard } from "./local-discovery-card";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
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

export function StepModelSetup(props: StepModelSetupProps) {
  const profile = useActiveProfileName();
  return <StepModelSetupInner key={profile} profile={profile} {...props} />;
}

function StepModelSetupInner({
  profile,
  backendReady,
  replay,
  onBack,
  onSkip,
  onSaved,
}: StepModelSetupProps & { profile: string }) {
  const store = useStore();
  const initialStoreProfileRef = useRef(store.get(activeProfileAtom));
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const isScopeActive = useCallback(
    (startGen: number) =>
      mountedRef.current &&
      isCurrentProfileGeneration(startGen) &&
      store.get(activeProfileAtom) === initialStoreProfileRef.current,
    [store],
  );
  const { catalog } = useProviderCatalog();
  const { data: config } = useConfig(backendReady, profile);
  const { data: modelInfo, isLoading: loadingModel } = useModelInfo(profile);
  const { data: envVars } = useEnvVars(profile);
  const [path, setPath] = useState<ModelSetupPath>("direct");
  const { data: oauthProviders } = useOAuthProviders(backendReady && path === "subscription");
  const saveConfig = useSaveConfig(profile);
  const setEnv = useSetEnv(profile);
  const revealEnv = useRevealEnv(profile);
  const { probeProvider, setRuntimeModel } = useGateway();

  const [directProviderId, setDirectProviderId] = useState<string>("deepseek");
  const [codingPlanId, setCodingPlanId] = useState<string>("alibaba-coding-cn");
  const [localPresetId, setLocalPresetId] = useState<string>("ollama");
  const [directTouched, setDirectTouched] = useState(false);
  const [codingPlanTouched, setCodingPlanTouched] = useState(false);
  const [subscriptionChoice, setSubscriptionChoice] = useState<"coding_plan" | "oauth" | null>(null);
  const [latestOauthId, setLatestOauthId] = useState<string | null>(null);
  const seenOauthIdsRef = useRef<Set<string> | null>(null);

  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [selectedModel, setSelectedModel] = useState("deepseek-v4-flash");
  const [modelUserSelected, setModelUserSelected] = useState(false);
  const [staleModelNotice, setStaleModelNotice] = useState("");
  const prevPresetIdRef = useRef<string | undefined>(undefined);
  const selectionEpochRef = useRef(0);
  const probeOpRef = useRef(0);
  const saveOpRef = useRef(0);
  const catalogProvidersRef = useRef(catalog.providers);
  catalogProvidersRef.current = catalog.providers;
  const pathRef = useRef(path);
  pathRef.current = path;
  const activeProviderIdRef = useRef(path === "direct" ? directProviderId : path === "subscription" ? codingPlanId : "");
  activeProviderIdRef.current = path === "direct" ? directProviderId : path === "subscription" ? codingPlanId : "";
  const isCatalogSelectionValid = useCallback(
    (startGen: number, startEpoch: number, expectedPath: ModelSetupPath, expectedProviderId: string, expectedModel: string) =>
      isScopeActive(startGen) &&
      selectionEpochRef.current === startEpoch &&
      pathRef.current === expectedPath &&
      activeProviderIdRef.current === expectedProviderId &&
      isCatalogModelAvailable(catalogProvidersRef.current, expectedProviderId, expectedModel),
    [isScopeActive],
  );

  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customApiMode, setCustomApiMode] = useState<ProviderApiMode>("chat_completions");
  const [customApiModeTouched, setCustomApiModeTouched] = useState(false);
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

  const activeDirectMeta = useMemo(() => ONBOARDING_DIRECT_PROVIDERS.find((item) => item.id === directProviderId) ?? ONBOARDING_DIRECT_PROVIDERS[0], [directProviderId]);
  const activeCodingMeta = useMemo(() => ONBOARDING_CODING_PLANS.find((item) => item.id === codingPlanId) ?? ONBOARDING_CODING_PLANS[0], [codingPlanId]);
  const activeLocalPreset = useMemo(() => ONBOARDING_LOCAL_PRESETS.find((item) => item.id === localPresetId) ?? ONBOARDING_LOCAL_PRESETS[0], [localPresetId]);

  const activeCatalogPreset = useMemo<ProviderPreset | undefined>(() => {
    if (path === "direct") return findCatalogProvider(catalog.providers, directProviderId);
    if (path === "subscription") return findCatalogProvider(catalog.providers, codingPlanId);
    return undefined;
  }, [catalog.providers, codingPlanId, directProviderId, path]);

  useEffect(() => {
    if (!activeCatalogPreset) {
      prevPresetIdRef.current = undefined;
      return;
    }
    if (prevPresetIdRef.current !== activeCatalogPreset.id) {
      prevPresetIdRef.current = activeCatalogPreset.id;
      selectionEpochRef.current += 1;
      setSelectedModel(activeCatalogPreset.defaultModel); setModelUserSelected(false); setStaleModelNotice("");
      setApiKey(""); setShowKey(false); setProbe({ status: "idle" }); setSaveError("");
      return;
    }
    // Same provider after a late remote catalog refresh: sync untouched default,
    // preserve valid user picks, or warn & require re-selection if removed.
    const validIds = new Set(activeCatalogPreset.models.map((item) => item.id));
    if (!modelUserSelected) {
      if (selectedModel !== activeCatalogPreset.defaultModel) { selectionEpochRef.current += 1; setProbe({ status: "idle" }); }
      setSelectedModel(activeCatalogPreset.defaultModel); setStaleModelNotice("");
    } else if (selectedModel && validIds.has(selectedModel)) {
      setStaleModelNotice("");
    } else if (selectedModel) {
      selectionEpochRef.current += 1; setProbe({ status: "idle" });
      setStaleModelNotice(`你之前选择的模型「${selectedModel}」已从最新目录中移除，请重新选择一个可用模型。`);
      setSelectedModel("");
    }
  }, [activeCatalogPreset, modelUserSelected, selectedModel]);

  const handleCustomBaseUrlChange = (nextUrl: string) => {
    setCustomBaseUrl(nextUrl);
    if (!customApiModeTouched) setCustomApiMode(detectCustomApiModeFromUrl(nextUrl));
  };
  const handleCustomApiModeChange = (mode: ProviderApiMode) => {
    setCustomApiMode(mode); setCustomApiModeTouched(true); setProbe({ status: "idle" }); setSaveError("");
  };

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
    if (!oauthProviders) return;
    const currentIds = new Set(loggedInOauthProviders.map((provider) => provider.id));
    if (seenOauthIdsRef.current === null) {
      seenOauthIdsRef.current = currentIds;
      return;
    }
    const newlyLoggedIn = loggedInOauthProviders.find((p) => !seenOauthIdsRef.current!.has(p.id));
    seenOauthIdsRef.current = currentIds;
    if (newlyLoggedIn) {
      setLatestOauthId(newlyLoggedIn.id);
      setSubscriptionChoice("oauth");
      setSaveError("");
    } else if (latestOauthId && !currentIds.has(latestOauthId)) {
      setLatestOauthId(null);
      setSubscriptionChoice((prev) => (prev === "oauth" ? null : prev));
    }
  }, [latestOauthId, loggedInOauthProviders, oauthProviders]);

  const alreadyConfigured = hasConfiguredModel(modelInfo);
  const oauthToActivate = useMemo(() => {
    if (latestOauthId) {
      const matched = loggedInOauthProviders.find((p) => p.id === latestOauthId);
      if (matched) return matched;
    }
    return !alreadyConfigured ? loggedInOauthProviders[0] : undefined;
  }, [alreadyConfigured, latestOauthId, loggedInOauthProviders]);

  const resolveSavedPresetKey = async (preset: ProviderPreset, isStillValid: () => boolean): Promise<string> => {
    const canReveal = typeof revealEnv?.mutateAsync === "function";
    const entry = getProviderEntry(config, preset.id);
    const savedKeyEnv = String(entry.key_env || entry.api_key_env || "").trim();
    if (savedKeyEnv && canReveal) {
      const revealed = await revealEnv.mutateAsync(savedKeyEnv);
      if (!isStillValid()) return "";
      if (revealed?.value?.trim()) return revealed.value.trim();
    }
    if (canReveal) {
      for (const envKey of providerApiKeyLabels(preset)) {
        if (!isWritableEnvKey(envKey) || !envVars?.[envKey]?.is_set) continue;
        const revealed = await revealEnv.mutateAsync(envKey);
        if (!isStillValid()) return "";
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
    const startGen = getProfileSwitchGeneration();
    const startEpoch = selectionEpochRef.current;
    const opId = ++probeOpRef.current;

    if (path === "direct" || path === "subscription") {
      if (!activeCatalogPreset) return;
      const startPath = path;
      const targetProvider = activeCatalogPreset.id.trim();
      const trimmedKey = apiKey.trim();
      const targetModel = selectedModel.trim();
      if (staleModelNotice || !targetModel || !isCatalogModelAvailable(catalogProvidersRef.current, targetProvider, targetModel)) {
        setProbe({ status: "error", message: staleModelNotice || "请先从最新目录中选择一个可用模型。" });
        return;
      }
      if (!trimmedKey && !activeHasSavedCredential) {
        setProbe({ status: "error", message: "请先粘贴 API Key 再测试连通。" });
        return;
      }

      const isProbeValid = () =>
        probeOpRef.current === opId && isCatalogSelectionValid(startGen, startEpoch, startPath, targetProvider, targetModel);
      setProbe({ status: "pending" });
      let submittedSecrets = collectProbeSecrets(trimmedKey);
      try {
        const extraHeaders = resolveProviderProbeExtraHeaders(getProviderEntry(config, activeCatalogPreset.id), { expectedBaseUrl: activeCatalogPreset.baseUrl });
        const resolvedKey = trimmedKey || (activeHasSavedCredential ? await resolveSavedPresetKey(activeCatalogPreset, isProbeValid) : "");
        submittedSecrets = collectProbeSecrets(resolvedKey, extraHeaders);
        if (!isProbeValid()) {
          if (isScopeActive(startGen) && probeOpRef.current === opId) setProbe({ status: "idle" });
          return;
        }
        const directInput = { apiKey: resolvedKey, baseUrl: activeCatalogPreset.baseUrl, model: targetModel, ...(extraHeaders ? { extraHeaders } : {}) };
        const directHeaderProbe = Boolean(extraHeaders) || isCommandCodeBaseUrl(activeCatalogPreset.baseUrl);
        let rawResult: ProviderProbeResult;
        if (activeCatalogPreset.id === "gemini") {
          rawResult = await probeGeminiProvider(directInput);
        } else if (activeCatalogPreset.apiMode === "anthropic_messages" && (activeCatalogPreset.supportsModelListing !== true || directHeaderProbe)) {
          rawResult = await probeAnthropicMessagesProvider(directInput);
        } else if (activeCatalogPreset.apiMode === "codex_responses" && (activeCatalogPreset.supportsModelListing === false || directHeaderProbe)) {
          rawResult = await probeResponsesProvider(directInput);
        } else if (activeCatalogPreset.supportsModelListing === false || !backendReady || directHeaderProbe) {
          rawResult = await probeChatCompletionsProvider(directInput);
        } else {
          rawResult = await probeProvider({
            provider: desktopRuntimeProvider(activeCatalogPreset.id), api_key: resolvedKey || undefined,
            base_url: activeCatalogPreset.baseUrl, api_mode: activeCatalogPreset.apiMode, timeout_ms: 8000,
          });
        }
        if (!isProbeValid()) {
          if (isScopeActive(startGen) && probeOpRef.current === opId) setProbe({ status: "idle" });
          return;
        }
        const result = sanitizeProbeResult(rawResult, submittedSecrets);
        if (result.ok) {
          const catalogModel = activeCatalogPreset.models.find((m) => m.id === targetModel);
          setProbe({ status: "ok", modelLabel: formatFriendlyModelLabel(targetModel, catalogModel?.label), latencyMs: result.latency_ms });
        } else {
          setProbe(buildOnboardingProbeErrorFeedback(result));
        }
      } catch (error) {
        if (!isProbeValid()) { if (isScopeActive(startGen) && probeOpRef.current === opId) setProbe({ status: "idle" }); return; }
        // copy-allow: redacted before passing to buildOnboardingProbeErrorFeedback
        const rawErr = error instanceof Error ? error.message : String(error);
        setProbe(buildOnboardingProbeErrorFeedback(null, new Error(redactProbeSecret(rawErr, submittedSecrets))));
      }
      return;
    }

    const isLocal = path === "local";
    const baseUrl = (isLocal ? localBaseUrl : customBaseUrl).trim();
    const model = (isLocal ? localModel : customModel).trim();
    const key = (isLocal ? localApiKey : customApiKey).trim();
    if (!isValidHttpUrl(baseUrl)) {
      setProbe({ status: "error", message: isLocal ? "请填入有效的本机服务地址（如 http://127.0.0.1:11434/v1）。" : "请填入以 http:// 或 https:// 开头的接口地址。" });
      return;
    }
    if (!model) {
      setProbe({ status: "error", message: "请填写要使用的模型名称。" });
      return;
    }

    setProbe({ status: "pending" });
    try {
      const rawResult = !isLocal && customApiMode === "anthropic_messages"
        ? await probeAnthropicMessagesProvider({ apiKey: key, baseUrl, model })
        : !isLocal && customApiMode === "codex_responses"
          ? await probeResponsesProvider({ apiKey: key, baseUrl, model })
          : await probeChatCompletionsProvider({ apiKey: key, baseUrl, model });
      if (!isScopeActive(startGen) || selectionEpochRef.current !== startEpoch || probeOpRef.current !== opId) {
        if (isScopeActive(startGen) && probeOpRef.current === opId) setProbe({ status: "idle" });
        return;
      }
      const result = sanitizeProbeResult(rawResult, key);
      if (result.ok) {
        setProbe({ status: "ok", modelLabel: model, latencyMs: result.latency_ms });
      } else {
        setProbe(buildOnboardingProbeErrorFeedback(result));
      }
    } catch (error) {
      if (!isScopeActive(startGen) || selectionEpochRef.current !== startEpoch || probeOpRef.current !== opId) {
        if (isScopeActive(startGen) && probeOpRef.current === opId) setProbe({ status: "idle" });
        return;
      }
      // copy-allow: redacted before passing to buildOnboardingProbeErrorFeedback
      const rawErr = error instanceof Error ? error.message : String(error);
      setProbe(buildOnboardingProbeErrorFeedback(null, new Error(redactProbeSecret(rawErr, key))));
    }
  };

  // A quick click on cold start can beat /api/model/info. Only an untouched
  // choice depends on the existing model. Explicit edits and Skip stay usable.
  const canReuseModel = !apiKey.trim() && (
    (path === "direct" && !directTouched) ||
    (path === "subscription" && subscriptionChoice === null && !codingPlanTouched && !oauthToActivate)
  );

  const handleSaveAndNext = async () => {
    setSaveError("");
    const startGen = getProfileSwitchGeneration();
    const startEpoch = selectionEpochRef.current;
    const opId = ++saveOpRef.current;
    const isSimpleSaveValid = () =>
      saveOpRef.current === opId && isScopeActive(startGen) && selectionEpochRef.current === startEpoch;
    const trimmedKey = apiKey.trim();
    const shouldActivateOauth =
      path === "subscription" &&
      Boolean(oauthToActivate) &&
      (subscriptionChoice === "oauth" || (subscriptionChoice === null && !trimmedKey && !codingPlanTouched));
    if (canReuseModel && alreadyConfigured) {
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
        let recReturnedEmpty = false;
        try {
          const rec = await fetchJSON<{ model?: string }>(
            withProfileQuery(`/api/model/recommended-default?provider=${encodeURIComponent(oauthToActivate.id)}`, profile),
          );
          targetModel = rec?.model?.trim() || "";
          if (!targetModel) recReturnedEmpty = true;
        } catch { /* fallback below */ }
        if (!isSimpleSaveValid()) return;
        if (!targetModel && !recReturnedEmpty) {
          targetModel = OAUTH_FALLBACK_MODELS[oauthToActivate.id] || "";
        }
        const targetProvider = oauthToActivate.id.trim();
        if (!targetProvider || !targetModel) {
          setSaveError(`未能获取「${oauthToActivate.name}」的可用默认模型，请重试或在「配置 → 模型」中手动选择。`);
          return;
        }
        const prevModel = config.model && typeof config.model === "object" && !Array.isArray(config.model)
          ? (config.model as Record<string, unknown>) : {};
        const nextConfig = {
          model: { ...prevModel, provider: targetProvider, default: targetModel, base_url: null, api_key: null, key_env: null, api_key_env: null },
        };
        await saveConfig.mutateAsync(nextConfig);
        if (!isSimpleSaveValid()) return;
        void syncDefaultModelToFollowingAgents({ config: nextConfig, providerId: targetProvider, modelChanged: true });
        rememberLastUsedModel({ model: targetModel, provider: targetProvider, providerName: oauthToActivate.name });
        try { await setRuntimeModel(targetModel, targetProvider); } catch { /* best-effort */ }
        if (isSimpleSaveValid()) onSaved();
      } catch (error) {
        if (isSimpleSaveValid()) setSaveError(formatOperationError(error, "保存订阅模型"));
      } finally {
        if (isScopeActive(startGen) && saveOpRef.current === opId) setSaving(false);
      }
      return;
    }

    if (path === "direct" || path === "subscription") {
      if (!activeCatalogPreset) return;
      const startPath = path;
      const targetProvider = activeCatalogPreset.id.trim();
      const targetModel = selectedModel.trim();
      if (staleModelNotice || !targetProvider || !targetModel || !isCatalogModelAvailable(catalogProvidersRef.current, targetProvider, targetModel)) {
        setSaveError(staleModelNotice || "请先从最新目录中选择有效的服务商与模型名称。");
        return;
      }
      if (!trimmedKey && !activeHasSavedCredential) {
        setSaveError("请先粘贴 API Key，或点击左侧「先跳过逛逛」稍后再配。");
        return;
      }

      const isSaveValid = () =>
        saveOpRef.current === opId && isCatalogSelectionValid(startGen, startEpoch, startPath, targetProvider, targetModel);
      setSaving(true);
      try {
        const plan = planProviderWrite(config, catalog.providers, envVars, {
          changes: [{ preset: activeCatalogPreset, current: true, input: {
            apiKey: trimmedKey, baseUrl: activeCatalogPreset.baseUrl, model: targetModel,
          } }],
        });
        if (!await writeProviderEnv(plan, setEnv.mutateAsync, isSaveValid) || !isSaveValid()) return;
        const envUpdates = plan.selectedEnv ? [plan.selectedEnv] : undefined;
        const nextConfig = plan.patch;
        await saveConfig.mutateAsync(nextConfig);
        if (!isSaveValid()) return;
        void syncDefaultModelToFollowingAgents({ envUpdates, config: nextConfig, providerId: activeCatalogPreset.id, modelChanged: true });
        rememberLastUsedModel({
          model: targetModel, provider: desktopRuntimeProvider(activeCatalogPreset.id), providerName: activeCatalogPreset.name,
        });
        try { await setRuntimeModel(targetModel, desktopRuntimeProvider(activeCatalogPreset.id)); } catch { /* best-effort */ }
        if (isSaveValid()) onSaved();
      } catch (error) {
        if (isSaveValid()) setSaveError(formatOperationError(error, "保存模型配置"));
      } finally {
        if (isScopeActive(startGen) && saveOpRef.current === opId) setSaving(false);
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
      const slug = host.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/(^-|-$)/g, "");
      const existingCustom = customProviderPresetsFromConfig(config, catalog.providers);
      const allProviders = sortProvidersForModelsPage([...catalog.providers, ...existingCustom], config);
      const existingIds = new Set(allProviders.map((item) => item.id));
      let candidate = `custom:${slug || "endpoint"}`;
      let suffix = 2;
      while (existingIds.has(candidate) || existingIds.has(candidate.slice(7))) candidate = `custom:${slug || "endpoint"}-${suffix++}`;

      const apiMode: ProviderApiMode = isLocal ? "chat_completions" : customApiMode;
      const presetName = isLocal ? `${activeLocalPreset.name} 本机模型` : `自定义接口 (${host})`;
      const customPreset: ProviderPreset = {
        id: candidate, name: presetName, vendor: isLocal ? "本地部署" : "自定义", region: "cn",
        baseUrl, apiMode, transport: apiMode === "chat_completions" ? "openai_chat" : apiMode,
        apiKeyLabel: "API Key", defaultModel: model, models: [{ id: model, supportsTools: true }], isCustom: true,
      };
      const plan = planProviderWrite(config, catalog.providers, envVars, {
        changes: [{ preset: customPreset, input: { apiKey: key, baseUrl, model, contextWindow }, current: true }],
        order: [candidate, ...allProviders.map((item) => item.id)],
      });
      if (!await writeProviderEnv(plan, setEnv.mutateAsync, isSimpleSaveValid) || !isSimpleSaveValid()) return;
      const nextConfig = plan.patch;
      await saveConfig.mutateAsync(nextConfig);
      if (!isSimpleSaveValid()) return;
      void syncDefaultModelToFollowingAgents({
        config: nextConfig, providerId: candidate, modelChanged: true,
        envUpdates: plan.selectedEnv ? [plan.selectedEnv] : undefined,
      });
      rememberLastUsedModel({ model, provider: candidate, providerName: presetName });
      try { await setRuntimeModel(model, candidate); } catch { /* best-effort live switch */ }
      if (isSimpleSaveValid()) onSaved();
    } catch (error) {
      if (isSimpleSaveValid()) setSaveError(formatOperationError(error, "保存模型配置"));
    } finally {
      if (isScopeActive(startGen) && saveOpRef.current === opId) setSaving(false);
    }
  };

  const switchPath = (next: ModelSetupPath) => {
    selectionEpochRef.current += 1; setPath(next); setProbe({ status: "idle" }); setSaveError("");
  };

  return (
    <div className={s.stepWrap} data-testid="onboarding-step-model">
      <div className={s.stepHeader}>
        <h1>给 Hermes 接通一个 AI 大脑</h1>
        <p>只需选择最顺手的一种方式，随时可在「配置 → 模型」新增或切换其他模型。</p>
      </div>
      <PlacementSlot slot="onboarding.model_setup" variant="compact" requireVerified configured={alreadyConfigured} onApplyPreset={(preset) => {
        if (preset.kind !== "select_model_provider") return;
        const targetPath = resolveOnboardingPresetPath(preset.providerId);
        if (targetPath === "direct") { switchPath("direct"); setDirectProviderId(preset.providerId); setDirectTouched(true); }
        else if (targetPath === "subscription") { switchPath("subscription"); setCodingPlanId(preset.providerId); setCodingPlanTouched(true); setSubscriptionChoice("coding_plan"); }
      }} />

      <LocalDiscoveryCard
        variant="onboarding"
        backendReady={backendReady}
        onConnected={() => onSaved()}
        onPrefillCustomEndpoint={({ baseUrl }) => {
          setPath("custom"); setCustomBaseUrl(baseUrl);
          setCustomApiMode(detectCustomApiModeFromUrl(baseUrl)); setCustomApiModeTouched(false);
          setProbe({ status: "idle" }); setSaveError("");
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
                    <button key={item.id} type="button" role="radio" aria-checked={selected} className={s.providerPill} data-active={selected ? "true" : undefined} onClick={() => { setDirectProviderId(item.id); setDirectTouched(true); }}>
                      {iconUrl ? <img className={s.providerPillIcon} src={iconUrl} alt="" aria-hidden="true" /> : <span className={s.providerPillDot} aria-hidden="true" />}
                      <span>{item.shortName}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={s.fieldBlock}>
              <div className={s.fieldHeader}>
                <label className={s.fieldLabel} htmlFor="onboarding-direct-key">2. 粘贴 API Key</label>
                <button type="button" className={s.fieldLink} onClick={() => void openExternalUrl(activeDirectMeta.signupUrl)}>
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
                  placeholder={savedCredentialPreview ? `已保存密钥（${savedCredentialPreview}），留空沿用或粘贴新密钥` : `粘贴你的 ${activeDirectMeta.shortName} API Key（例如 sk-...）`}
                  onChange={(event) => setApiKey(event.target.value)}
                />
                <button type="button" className={s.eyeBtn} aria-label={showKey ? "隐藏 API Key" : "显示 API Key"} onClick={() => setShowKey((prev) => !prev)}>
                  {showKey ? <UiEyeOffIcon size={16} /> : <UiEyeIcon size={16} />}
                </button>
              </div>
            </div>

            <div className={s.fieldBlock}>
              <div className={s.fieldHeader}>
                <label className={s.fieldLabel} htmlFor="onboarding-direct-model">3. 默认模型（已自动推荐）</label>
                <span className={s.modelTag}>{activeDirectMeta.recommendedModelTag}</span>
              </div>
              <select id="onboarding-direct-model" className={s.select} value={selectedModel} onChange={(event) => { selectionEpochRef.current += 1; probeOpRef.current += 1; setProbe({ status: "idle" }); setSelectedModel(event.target.value); setModelUserSelected(true); setStaleModelNotice(""); setSaveError(""); setDirectTouched(true); }}>
                {!selectedModel && <option value="" disabled>原模型已下线，请重新选择…</option>}
                {activeCatalogPreset.models.map((item) => (
                  <option key={item.id} value={item.id}>{formatFriendlyModelLabel(item.id, item.label)}</option>
                ))}
              </select>
              {staleModelNotice && <Alert tone="warning" size="sm">{staleModelNotice}</Alert>}
            </div>

            <ModelProbeRow probe={probe} disabled={saving} onProbe={() => void runProbe()} />
          </div>
        )}

        {path === "subscription" && activeCatalogPreset && (
          <div className={s.formStack}>
            <div className={s.fieldBlock}>
              <div className={s.fieldHeader}>
                <label className={s.fieldLabel}>国内 Coding Plan 快捷配置</label>
                <button type="button" className={s.fieldLink} onClick={() => void openExternalUrl(activeCodingMeta.signupUrl)}>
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
                    <button key={plan.id} type="button" className={s.codingPlanBtn} data-active={selected ? "true" : undefined} onClick={() => { setCodingPlanId(plan.id); setCodingPlanTouched(true); setSubscriptionChoice("coding_plan"); }}>
                      {iconUrl && <img className={s.providerPillIcon} src={iconUrl} alt="" aria-hidden="true" />}
                      <span>{plan.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={s.fieldBlock}>
              <label className={s.fieldLabel} htmlFor="onboarding-coding-key">套餐专属 API Key</label>
              <div className={s.secretField}>
                <input
                  id="onboarding-coding-key"
                  className={s.input}
                  type={showKey ? "text" : "password"}
                  value={apiKey}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={savedCredentialPreview ? `已保存套餐密钥（${savedCredentialPreview}），留空可沿用` : `粘贴 ${activeCodingMeta.label} API Key`}
                  onChange={(event) => {
                    setApiKey(event.target.value);
                    if (event.target.value.trim()) setSubscriptionChoice("coding_plan");
                  }}
                />
                <button type="button" className={s.eyeBtn} aria-label={showKey ? "隐藏 API Key" : "显示 API Key"} onClick={() => setShowKey((prev) => !prev)}>
                  {showKey ? <UiEyeOffIcon size={16} /> : <UiEyeIcon size={16} />}
                </button>
              </div>
            </div>

            <div className={s.fieldBlock}>
              <label className={s.fieldLabel} htmlFor="onboarding-coding-model">推荐默认模型</label>
              <select id="onboarding-coding-model" className={s.select} value={selectedModel} onChange={(event) => { selectionEpochRef.current += 1; probeOpRef.current += 1; setProbe({ status: "idle" }); setSelectedModel(event.target.value); setModelUserSelected(true); setStaleModelNotice(""); setSaveError(""); setCodingPlanTouched(true); setSubscriptionChoice("coding_plan"); }}>
                {!selectedModel && <option value="" disabled>原模型已下线，请重新选择…</option>}
                {activeCatalogPreset.models.map((item) => (
                  <option key={item.id} value={item.id}>{formatFriendlyModelLabel(item.id, item.label)}</option>
                ))}
              </select>
              {staleModelNotice && <Alert tone="warning" size="sm">{staleModelNotice}</Alert>}
            </div>

            <ModelProbeRow probe={probe} disabled={saving} onProbe={() => void runProbe()} />
            <div className={s.oauthDivider}><span>或通过浏览器一键授权登录账号</span></div>
            {backendReady ? (
              <div className={s.oauthWrap}><OAuthProvidersSection excludeProviders={["claude-code", "anthropic"]} /></div>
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
            apiMode={customApiMode}
            apiModeTouched={customApiModeTouched}
            probe={probe}
            saving={saving}
            onBaseUrlChange={handleCustomBaseUrlChange}
            onApiModeChange={handleCustomApiModeChange}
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
          <Button variant="solid" tone="accent" size="lg" loading={saving || (canReuseModel && loadingModel)} trailingIcon={<CtrlArrowRightIcon size={16} />} onClick={() => void handleSaveAndNext()}>
            保存并下一步
          </Button>
        </div>
      </footer>
    </div>
  );
}
