import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import type { Dispatch, KeyboardEvent as ReactKeyboardEvent, SetStateAction } from "react";
import { useAtomValue, useStore } from "jotai";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  closestCenter,
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
} from "@dnd-kit/sortable";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { getProfileSwitchGeneration, isCurrentProfileGeneration, withProfileQuery } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import { fetchJSON } from "@/lib/transport";
import { planProviderWrite, writeProviderEnv } from "@/lib/provider-settings-write";
import { inlineProviderApiKey, modelProviderId, providerKeyEnv } from "@/lib/provider-catalog-parts/config-updates";
import { backendScopeKey } from "@/lib/model-options-cache";
import { isMissingFromListing, providerListingRoute, recordProviderListing, useProviderListings } from "@/lib/provider-listings";
import { useConfig, useModelInfo, useSaveConfig } from "@/hooks/use-config";
import { useDeleteEnv, useEnvVars, useRevealEnv, useSetEnv } from "@/hooks/use-env";
import { useGateway } from "@/hooks/use-gateway";
import { codingPlanModelOptions, providerModelsErrorText, useProviderModels } from "@/hooks/use-provider-models";
import { ModelBrandIcon } from "@hermes/icons";
import type { ModelInfo, ProviderProbeResult } from "@hermes/protocol";
import {
  apiModeDisplayName,
  BUILTIN_PROVIDER_CATALOG,
  buildProviderOrderUpdate,
  desktopRuntimeProvider,
  needsStepfunPaygRepair,
  stepfunPaygRepairUpdate,
  type CurrentEndpoint,
  chatEndpointPreviewUrl,
  customProviderPresetsFromConfig,
  detectCustomApiModeFromUrl,
  getProviderCredentialPreview,
  getProviderEntry,
  GLM_CODING_PLAN_INCLUDED_MODELS,
  isCodingPlanProvider,
  isPromotionActive,
  modelLifecycleNotice,
  getStoredProviderApiKey,
  parseContextWindowInput,
  providerApiKeyLabels,
  providerHasSavedCredentials,
  resolveSelectedProvider,
  shouldUpdateDefaultModelOnSave,
  sortProvidersForModelsPage,
  TOP5_PROVIDER_IDS,
  type ProviderPreset,
} from "@/lib/provider-catalog";
import {
  collectProbeSecrets, hasConfiguredExtraHeaders, isCommandCodeBaseUrl,
  probeAnthropicMessagesProvider, probeChatCompletionsProvider, probeGeminiProvider,
  probeResponsesProvider, redactProbeSecret, resolveProviderProbeExtraHeaders, sanitizeProbeResult,
} from "@/lib/provider-probe";
import { useProviderCatalog } from "@/hooks/use-provider-catalog";
import { useOAuthProviders } from "@/hooks/use-oauth-providers";
import { ModelCombobox } from "@/components/settings/model-combobox";
import { ModelDiagnosticsPanel } from "@/components/settings/model-diagnostics-panel";
import {
  ProbeResultRow,
  ProviderCardIcon,
  SortableProviderPresetCard,
  SubscriptionProviderCard,
} from "@/components/settings/model-provider-card";
import { SubscriptionModelDetailPanel } from "@/components/settings/subscription-model-detail-panel";
import { useSubscriptionModelOptions } from "@/components/settings/use-subscription-model-actions";
import { FallbackChainPanel } from "@/components/settings/fallback-chain-panel";
import { isCleanModelUrl } from "@/lib/model-diagnostics";
import { translateEnvCategory, translateEnvVar } from "@/lib/env-translations";
import { rememberLastUsedModel } from "@/lib/last-used-model";
import { isSyncableProviderEnvKey, syncDefaultModelToFollowingAgents } from "@/lib/bots/default-chief-of-staff";
import { useConfirm } from "@/lib/use-confirm";
import { reportPromoClick } from "@/lib/telemetry";
import { openExternalUrl } from "@/lib/external-links";
import {
  getLocalContextWarning,
  HERMES_CONTEXT_REQUIREMENTS_URL,
  RECOMMENDED_LOCAL_CONTEXT_LENGTH,
} from "@/lib/local-provider-context";
import type { EnvVarInfo } from "@hermes/protocol";
import { CopyButton } from "@/components/ui/copy-button";
import { LocalDiscoveryCard } from "@/components/onboarding/local-discovery-card";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import {
  areCommunityRecommendationsVisible,
  hideCommunityRecommendationsAtom,
} from "@/lib/recommendations";
import {
  classifyProviderGroup,
  filterVisibleCatalogProviders,
  groupProvidersForDisplay,
} from "./settings-models-helpers";
import { Alert, Button, ButtonGroup, Dialog, Field, Input, LoadingState, Select, Textarea } from "@hermes/shared-ui";
import {
  deduplicateCatalogAgainstSubscriptions,
  findSubscriptionModelProviderRow,
  getLinkableSubscriptionProviders,
  getSubscriptionDisplayMeta,
  isSubscriptionProviderSlug,
  matchesSubscriptionProviderId,
} from "@/lib/subscription-providers";
import { MoaPanel } from "./settings-moa-panel";
import { ImageGenPanel } from "./settings-image-gen-panel";
import { describeImageGen, imageGenStateFromConfig } from "@/lib/image-gen-config";
import { useMoaConfig } from "@/hooks/use-moa-config";
import {
  AUXILIARY_TASKS,
  initialCustomProviderForm,
  LOCAL_PROVIDER_PRESETS,
  PROVIDER_GROUPS,
  type AuxiliaryTaskDefinition,
  type AuxiliaryTaskForm,
  type AuxiliaryTaskId,
  type CustomProviderApiMode,
  type CustomProviderMode,
  type LocalProviderPreset,
  type ModelSettingsTab,
} from "./settings-models-constants";
import s from "./settings.module.css";
import split from "./settings-models-split.module.css";

// Minimum on-screen time for the save / set-current spinner. Purely
// anti-flicker — keep it small. It used to be 450ms to mask a slow backend,
// but the model save/switch round-trip is fast now (Core P-027 took the
// blocking models.dev fetch off the critical path), so the old floor just
// added dead wait to every action.
const PROVIDER_ACTION_LOADING_MIN_MS = 150;
const PROVIDER_ORDER_SAVE_DEBOUNCE_MS = 320;
const EMPTY_ENV_VARS: Record<string, EnvVarInfo> = {};

function LocalProviderDocLinks() {
  return (
    <div className={split.localDocActions}>
      <a
        className={split.localDocActionBtn}
        href={HERMES_CONTEXT_REQUIREMENTS_URL}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          event.preventDefault();
          void openExternalUrl(HERMES_CONTEXT_REQUIREMENTS_URL);
        }}
      >
        打开快速上手文档 ↗
      </a>
      <CopyButton
        className={split.localDocActionBtn}
        text={HERMES_CONTEXT_REQUIREMENTS_URL}
        showStatusIcon={false}
      >
        复制文档链接
      </CopyButton>
    </div>
  );
}

const AUXILIARY_TASK_BY_ID = Object.fromEntries(
  AUXILIARY_TASKS.map((task) => [task.id, task]),
) as Record<AuxiliaryTaskId, AuxiliaryTaskDefinition>;

const AUXILIARY_PROVIDER_PRESETS: { id: string; name: string; hint: string; models: string[] }[] = [
  {
    id: "auto",
    name: "自动选择",
    hint: "优先用主模型，不行时自动换一个可用的服务商。",
    models: [],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    hint: "适合看图、上下文压缩、智能审批等辅助任务。",
    models: [
      "claude-haiku-4-5-20251001",
      "claude-sonnet-4-5-20250929",
      "claude-3-5-haiku-latest",
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    hint: "可以选用 Gemini、Claude 等支持看图或又快又便宜的模型。",
    models: [
      "google/gemini-3-flash-preview",
      "google/gemini-2.5-flash",
      "anthropic/claude-haiku-4.5",
      "openrouter/auto",
    ],
  },
  {
    id: "nous",
    name: "Nous Portal",
    hint: "使用已登录的 Nous 账号及其额度。",
    models: [
      "google/gemini-3-flash-preview",
      "google/gemini-2.5-flash",
      "anthropic/claude-haiku-4.5",
    ],
  },
];

const TEXT_ONLY_VISION_PROVIDERS = new Set([
  "deepseek",
  "minimax",
  "minimax-cn",
  "minimax-oauth",
  "kimi-for-coding",
  "kimi-coding",
  "kimi-coding-cn",
]);

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function getAuxiliarySlot(config: Record<string, any> | undefined, task: AuxiliaryTaskId): Record<string, any> {
  const auxiliary = asRecord(config?.auxiliary);
  return asRecord(auxiliary[task]);
}

function auxiliaryFormFromConfig(
  config: Record<string, any> | undefined,
  task: AuxiliaryTaskId,
): AuxiliaryTaskForm {
  const slot = getAuxiliarySlot(config, task);
  const def = AUXILIARY_TASK_BY_ID[task];
  const extraBody = asRecord(slot.extra_body);
  return {
    provider: String(slot.provider || "auto"),
    model: String(slot.model || ""),
    timeout: String(slot.timeout ?? def.defaultTimeout),
    baseUrl: String(slot.base_url || ""),
    apiKey: "",
    downloadTimeout: String(slot.download_timeout ?? 30),
    extraBody: Object.keys(extraBody).length > 0
      ? JSON.stringify(extraBody, null, 2)
      : "",
  };
}

function getImageInputMode(config: Record<string, any> | undefined): "auto" | "native" | "text" {
  const mode = String(asRecord(config?.agent).image_input_mode || "auto");
  return mode === "native" || mode === "text" ? mode : "auto";
}

function parsePositiveNumber(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseExtraBody(value: string): Record<string, unknown> {
  const trimmed = value.trim();
  if (!trimmed) return {};
  const parsed = JSON.parse(trimmed) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("额外请求参数必须是 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

function buildAuxiliaryTaskUpdate(
  config: Record<string, any>,
  task: AuxiliaryTaskId,
  form: AuxiliaryTaskForm,
): Record<string, any> {
  const def = AUXILIARY_TASK_BY_ID[task];
  const auxiliary = asRecord(config.auxiliary);
  const current = getAuxiliarySlot(config, task);
  const provider = form.provider.trim() || "auto";
  const nextSlot: Record<string, any> = {
    ...current,
    provider,
    model: provider === "auto" ? "" : form.model.trim(),
    timeout: parsePositiveNumber(form.timeout, def.defaultTimeout),
    base_url: form.baseUrl.trim(),
    extra_body: parseExtraBody(form.extraBody),
  };

  if (task === "vision") {
    nextSlot.download_timeout = parsePositiveNumber(form.downloadTimeout, 30);
  } else {
    delete nextSlot.download_timeout;
  }

  if (provider === "auto") {
    nextSlot.base_url = "";
    nextSlot.model = "";
    delete nextSlot.api_key;
  } else if (form.apiKey.trim()) {
    nextSlot.api_key = form.apiKey.trim();
  }

  return {
    ...config,
    auxiliary: {
      ...auxiliary,
      [task]: nextSlot,
    },
  };
}

function buildAuxiliaryTaskReset(config: Record<string, any>, task: AuxiliaryTaskId): Record<string, any> {
  const auxiliary = asRecord(config.auxiliary);
  const current = getAuxiliarySlot(config, task);
  return {
    ...config,
    auxiliary: {
      ...auxiliary,
      [task]: {
        ...current,
        provider: "auto",
        model: "",
        base_url: "",
        extra_body: {},
        timeout: AUXILIARY_TASK_BY_ID[task].defaultTimeout,
        ...(task === "vision" ? { download_timeout: 30 } : {}),
      },
    },
  };
}

function buildAllAuxiliaryReset(config: Record<string, any>): Record<string, any> {
  return AUXILIARY_TASKS.reduce(
    (next, task) => buildAuxiliaryTaskReset(next, task.id),
    config,
  );
}

function buildImageInputModeUpdate(
  config: Record<string, any>,
  mode: "auto" | "native" | "text",
): Record<string, any> {
  const agent = asRecord(config.agent);
  return {
    ...config,
    agent: {
      ...agent,
      image_input_mode: mode,
    },
  };
}

function describeAuxiliarySlot(config: Record<string, any> | undefined, task: AuxiliaryTaskId): string {
  const slot = getAuxiliarySlot(config, task);
  const provider = String(slot.provider || "auto");
  const model = String(slot.model || "");
  if (provider === "auto") return "Auto";
  return model ? `${provider} · ${model}` : provider;
}

function getProviderDisplayName(providerId: string, providers: ProviderPreset[]): string {
  if (providerId === "auto") return "自动选择";
  const preset = AUXILIARY_PROVIDER_PRESETS.find((p) => p.id === providerId);
  if (preset) return preset.name;
  const provider = providers.find((p) => p.id === providerId);
  return provider ? provider.name : providerId;
}

function getAuxiliaryModelOptions(providerId: string, providers: ProviderPreset[], currentModel: string): string[] {
  const options = new Set<string>();
  const auxPreset = AUXILIARY_PROVIDER_PRESETS.find((provider) => provider.id === providerId);
  for (const model of auxPreset?.models ?? []) options.add(model);
  const provider = providers.find((item) => item.id === providerId);
  for (const model of provider?.models ?? []) options.add(model.id);
  if (provider?.defaultModel) options.add(provider.defaultModel);
  if (currentModel) options.add(currentModel);
  return Array.from(options);
}

function isLikelyVisionCapable(providerId: string, model: string, providers: ProviderPreset[]): boolean {
  if (!providerId || providerId === "auto") return true;
  if (TEXT_ONLY_VISION_PROVIDERS.has(providerId)) return false;
  if (providerId === "anthropic" || providerId === "openrouter" || providerId === "nous") return true;
  const provider = providers.find((item) => item.id === providerId);
  const modelEntry = provider?.models.find((item) => item.id === model);
  if (modelEntry?.supportsVision) return true;
  const normalized = `${providerId} ${model}`.toLowerCase();
  return /\b(vl|vision|gemini|claude|gpt-4o|pixtral|llava|qwen-vl)\b/.test(normalized);
}

function getProviderGroup(key: string): string {
  for (const g of PROVIDER_GROUPS) {
    if (key.startsWith(g.prefix)) return g.name;
  }
  return "其他";
}

function getProviderPriority(name: string): number {
  return PROVIDER_GROUPS.find((g) => g.name === name)?.priority ?? 99;
}

function isLocalProviderBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".local");
  } catch {
    return false;
  }
}

function isLocalCatalogProvider(
  provider: ProviderPreset,
  config: Record<string, any> | undefined,
): boolean {
  if (provider.vendor === "本地部署") return true;
  const entry = getProviderEntry(config, provider.id);
  return isLocalProviderBaseUrl(String(entry.base_url || entry.api || provider.baseUrl || ""));
}

function isValidProviderBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeProviderBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "").toLowerCase();
}

function isWritableProviderEnvKey(key: string): boolean {
  return /^[A-Z_][A-Z0-9_]*$/u.test(key);
}


export function ModelsSection() {
  const profile = useActiveProfileName();
  return <ModelsSectionInner key={profile} profile={profile} />;
}

function ModelsSectionInner({ profile }: { profile: string }) {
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

  const {
    data: envData,
    isLoading: envLoading,
    isError: envIsError,
    error: envError,
    refetch: refetchEnvVars,
  } = useEnvVars(profile);
  const {
    data: config,
    isLoading: configLoading,
    isError: configIsError,
    error: configError,
    refetch: refetchConfig,
  } = useConfig(true, profile);
  const { data: modelInfo, isLoading: modelInfoLoading } = useModelInfo(profile);
  const { data: oauthProviders, isLoading: oauthProvidersLoading } = useOAuthProviders();
  const hasConnectedSubscription = useMemo(
    () => Boolean(oauthProviders?.some((p) => p.status.logged_in && p.flow !== "external")),
    [oauthProviders],
  );
  const { data: modelOptions, isLoading: modelOptionsLoading } = useSubscriptionModelOptions(
    profile,
    hasConnectedSubscription,
  );
  // MoA tab 徽标用。老后端没有 /api/model/moa 时保持 undefined，徽标隐藏。
  const { data: moaConfig } = useMoaConfig();
  const moaPresetCount = Object.keys(moaConfig?.presets ?? {}).length;
  const saveConfig = useSaveConfig(profile);
  const { confirm } = useConfirm();
  const setEnv = useSetEnv(profile);
  const deleteEnv = useDeleteEnv(profile);
  const revealEnv = useRevealEnv(profile);
  const { probeProvider, listProviderModels, setRuntimeModel } = useGateway();
  const navigate = useNavigate();
  const location = useLocation();
  const appliedProviderLink = useRef<typeof location | null>(null);
  const {
    catalog,
    message: catalogMessage,
    refresh: refreshCatalog,
    featuredOrder,
    hiddenProviderIds,
    modelNotices,
  } = useProviderCatalog();
  const hideCommunityRecommendations = useAtomValue(hideCommunityRecommendationsAtom);
  const showCommunityPromos = areCommunityRecommendationsVisible(hideCommunityRecommendations);
  const envVars = envIsError ? undefined : envData;
  const resolvedEnvVars = envVars ?? EMPTY_ENV_VARS;
  const [activeModelTab, setActiveModelTab] = useState<ModelSettingsTab>("main");
  const [probeState, setProbeState] = useState<{
    providerId: string;
    status: "pending" | "ok" | "error";
    result?: ProviderProbeResult;
    message?: string;
  } | null>(null);
  const initialProvider =
    BUILTIN_PROVIDER_CATALOG.providers.find((p) => p.id === TOP5_PROVIDER_IDS[0]) ??
    BUILTIN_PROVIDER_CATALOG.providers[0];
  // Empty means "follow the runtime's current provider". A concrete id is
  // stored only after the user explicitly opens a different card.
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const selectedProviderIdRef = useRef(selectedProviderId);
  const [providerForm, setProviderForm] = useState({
    apiKey: "",
    baseUrl: initialProvider?.baseUrl ?? "",
    model: initialProvider?.defaultModel ?? "",
    // 上下文窗口覆盖（token）。空串 = 自动。仅对「当前主模型」有效（后端单槽语义）。
    contextWindow: "",
  });
  // Last saved values for the selected provider. Used to compute whether the
  // form is dirty (vs. baseline) so the save button can show an idle "已保存"
  // state until the user actually changes something.
  const [savedSnapshot, setSavedSnapshot] = useState<{
    baseUrl: string;
    model: string;
    contextWindow: string;
    providerId: string;
    profile: string;
  } | null>(null);
  const providerFormRef = useRef(providerForm);
  providerFormRef.current = providerForm;
  const savedSnapshotRef = useRef(savedSnapshot);
  savedSnapshotRef.current = savedSnapshot;
  const [savedFlashFor, setSavedFlashFor] = useState<string | null>(null);
  const [providerSavePending, setProviderSavePending] = useState(false);
  const [providerSetCurrentPending, setProviderSetCurrentPending] = useState(false);
  const [providerDeletePending, setProviderDeletePending] = useState(false);
  const [providerSaveError, setProviderSaveError] = useState("");
  const [customSaving, setCustomSaving] = useState(false);
  const [customSaveError, setCustomSaveError] = useState("");
  const [providerOrderOverride, setProviderOrderOverride] = useState<string[] | null>(null);
  const providerOrderSaveTimerRef = useRef<number | null>(null);
  const providerOrderSaveSeqRef = useRef(0);
  const probeGenerationRef = useRef(0);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [editVal, setEditVal] = useState("");
  const [revealedValues, setRevealedValues] = useState<Record<string, string>>({});
  const [showEnvAdvanced, setShowEnvAdvanced] = useState(false);
  // 工具密钥 / 消息平台等非供应商分区的展开态（默认全部收起，与「高级环境
  // 变量」一致，避免模型页过长）。key 为分区 category。
  const [expandedEnvGroups, setExpandedEnvGroups] = useState<Record<string, boolean>>({});
  const [providerSearch, setProviderSearch] = useState("");
  const [providerGroupFilter, setProviderGroupFilter] = useState<
    "all" | "configured" | "subscription" | "official" | "plan" | "relay" | "local"
  >("all");
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customProviderMode, setCustomProviderMode] = useState<CustomProviderMode>("custom");
  const [customForm, setCustomForm] = useState(() => initialCustomProviderForm("custom"));
  const [selectedAuxTask, setSelectedAuxTask] = useState<AuxiliaryTaskId>("vision");
  const [auxForm, setAuxForm] = useState<AuxiliaryTaskForm>(() =>
    auxiliaryFormFromConfig(config, "vision"));
  const [auxAdvancedOpen, setAuxAdvancedOpen] = useState(false);
  const [auxSavingTask, setAuxSavingTask] = useState<AuxiliaryTaskId | "__all__" | "image_mode" | null>(null);
  const [auxSavedTask, setAuxSavedTask] = useState<AuxiliaryTaskId | "__all__" | "image_mode" | null>(null);
  const [auxError, setAuxError] = useState("");
  const selectProvider = useCallback((providerId: string) => {
    if (!providerId || selectedProviderIdRef.current === providerId) return;
    selectedProviderIdRef.current = providerId;
    setSelectedProviderId(providerId);
  }, []);

  useEffect(() => {
    selectedProviderIdRef.current = selectedProviderId;
  }, [selectedProviderId]);

  const closeCustomForm = useCallback(() => {
    setShowCustomForm(false);
    setCustomProviderMode("custom");
    setCustomForm(initialCustomProviderForm("custom"));
    setCustomSaveError("");
  }, []);

  const openCustomProviderForm = useCallback((mode: CustomProviderMode) => {
    setCustomProviderMode(mode);
    setCustomForm(initialCustomProviderForm(mode));
    setCustomSaveError("");
    setShowCustomForm(true);
  }, []);

  const applyLocalProviderPreset = useCallback((preset: LocalProviderPreset) => {
    setCustomForm((prev) => ({
      ...prev,
      name: preset.name,
      baseUrl: preset.baseUrl,
      model: preset.model,
      contextWindow: String(RECOMMENDED_LOCAL_CONTEXT_LENGTH),
    }));
  }, []);
  const runtimeProviderId = modelInfo?.provider || String(asRecord(config?.model).provider ?? "");
  // /api/config flattens model to its name. This endpoint preserves the actual
  // selected URL, so a CLI Step Plan with a saved PAYG card is not misidentified.
  const legacyEndpoint = useQuery({
    queryKey: ["model-info", profile, "stepfun-endpoint"],
    queryFn: ({ signal }) =>
      fetchJSON<{ current: CurrentEndpoint }>(
        withProfileQuery("/api/providers/custom-endpoints", profile),
        { signal },
      ),
    enabled: runtimeProviderId === "stepfun" && Boolean(getProviderEntry(config, "stepfun").base_url),
  });
  const repairPayg = runtimeProviderId === "stepfun" && needsStepfunPaygRepair(config, legacyEndpoint.data?.current);
  const currentProviderId = runtimeProviderId === "custom:stepfun" || repairPayg
    ? "stepfun"
    : runtimeProviderId === "stepfun" ? "" : modelProviderId(config, runtimeProviderId);
  const customProviders = useMemo(
    () => customProviderPresetsFromConfig(config, catalog.providers, {
      provider: currentProviderId,
      model: modelInfo?.model,
    }),
    [catalog.providers, config, currentProviderId, modelInfo?.model],
  );

  const subscriptionProviders = useMemo(
    () => getLinkableSubscriptionProviders(oauthProviders, currentProviderId),
    [currentProviderId, oauthProviders],
  );

  const visibleCatalogProviders = useMemo(
    () =>
      deduplicateCatalogAgainstSubscriptions(
        filterVisibleCatalogProviders(
          catalog.providers,
          hiddenProviderIds,
          config,
          resolvedEnvVars,
          currentProviderId,
        ),
        subscriptionProviders,
      ),
    [catalog.providers, config, currentProviderId, hiddenProviderIds, resolvedEnvVars, subscriptionProviders],
  );

  const allProviders = useMemo(
    () => [...visibleCatalogProviders, ...customProviders],
    [visibleCatalogProviders, customProviders],
  );
  const customImageProviders = useMemo(
    () => allProviders.filter((provider) => provider.isCustom && provider.id.startsWith("custom:")),
    [allProviders],
  );
  const imageGenSummary = useMemo(
    () => describeImageGen(
      imageGenStateFromConfig(config),
      (id) => customImageProviders.find((provider) => provider.id === id)?.name,
    ),
    [config, customImageProviders],
  );
  const primaryProviders = allProviders;
  const auxiliaryProviderOptions = useMemo(() => {
    const options = new Map<string, { id: string; name: string; hint: string }>();
    for (const provider of AUXILIARY_PROVIDER_PRESETS) {
      options.set(provider.id, { id: provider.id, name: provider.name, hint: provider.hint });
    }
    for (const provider of allProviders) {
      options.set(provider.id, {
        id: provider.id,
        name: provider.name,
        hint: provider.vendor,
      });
    }
    const currentProvider = auxForm.provider.trim();
    if (currentProvider && !options.has(currentProvider)) {
      options.set(currentProvider, {
        id: currentProvider,
        name: currentProvider,
        hint: "当前配置里的服务商",
      });
    }
    return Array.from(options.values());
  }, [allProviders, auxForm.provider]);
  const selectedSubscriptionProvider = useMemo(() => {
    if (selectedProviderId) {
      return subscriptionProviders.find((p) => matchesSubscriptionProviderId(p, selectedProviderId));
    }
    if (currentProviderId) {
      return subscriptionProviders.find((p) => matchesSubscriptionProviderId(p, currentProviderId));
    }
    return undefined;
  }, [currentProviderId, selectedProviderId, subscriptionProviders]);
  const selectedProvider = useMemo<ProviderPreset | undefined>(
    () => selectedSubscriptionProvider
      ? undefined
      : resolveSelectedProvider(primaryProviders, selectedProviderId, currentProviderId),
    [primaryProviders, currentProviderId, selectedProviderId, selectedSubscriptionProvider],
  );
  const providerOrderConfig = useMemo(
    () => providerOrderOverride && config
      ? buildProviderOrderUpdate(config, providerOrderOverride)
      : config,
    [config, providerOrderOverride],
  );
  const orderedProviders = useMemo(
    () => sortProvidersForModelsPage(primaryProviders, providerOrderConfig, featuredOrder),
    [primaryProviders, providerOrderConfig, featuredOrder],
  );
  const canReorderProviders = providerSearch.trim().length === 0 && providerGroupFilter === "all";
  const providerGroupCounts = useMemo(() => {
    let official = 0;
    let plan = 0;
    let relay = 0;
    let configured = 0;
    let local = 0;
    for (const provider of orderedProviders) {
      const g = classifyProviderGroup(provider);
      if (g === "plan") plan += 1;
      else if (g === "relay") relay += 1;
      else official += 1;
      if (providerHasSavedCredentials(config, provider.id, resolvedEnvVars, provider)) configured += 1;
      if (isLocalCatalogProvider(provider, config)) local += 1;
    }
    const connectedSubscriptions = subscriptionProviders.filter((p) => p.status.logged_in).length;
    return {
      all: orderedProviders.length + subscriptionProviders.length,
      configured: configured + connectedSubscriptions,
      subscription: subscriptionProviders.length,
      official,
      plan,
      relay,
      local,
    };
  }, [config, orderedProviders, resolvedEnvVars, subscriptionProviders]);
  const filteredSubscriptionProviders = useMemo(() => {
    const query = providerSearch.trim().toLowerCase();
    return subscriptionProviders.filter((provider) => {
      if (providerGroupFilter === "configured" && !provider.status.logged_in) return false;
      if (
        providerGroupFilter !== "all" &&
        providerGroupFilter !== "configured" &&
        providerGroupFilter !== "subscription"
      ) {
        return false;
      }
      if (!query) return true;
      const display = getSubscriptionDisplayMeta(provider);
      const row = findSubscriptionModelProviderRow(modelOptions, provider);
      const searchable = [
        provider.id,
        provider.name,
        display.title,
        display.subtitle,
        provider.status.account_email ?? "",
        provider.status.email ?? "",
        ...(row?.models ?? []),
      ].join(" ").toLowerCase();
      return searchable.includes(query);
    });
  }, [modelOptions, providerGroupFilter, providerSearch, subscriptionProviders]);
  const filteredProviders = useMemo(() => {
    if (providerGroupFilter === "subscription") return [];
    const query = providerSearch.trim().toLowerCase();
    return orderedProviders.filter((provider) => {
      if (providerGroupFilter === "configured") {
        if (!providerHasSavedCredentials(config, provider.id, resolvedEnvVars, provider)) return false;
      } else if (providerGroupFilter === "local") {
        if (!isLocalCatalogProvider(provider, config)) return false;
      } else if (providerGroupFilter !== "all") {
        if (classifyProviderGroup(provider) !== providerGroupFilter) return false;
      }
      if (!query) return true;
      const searchable = [
        provider.name,
        provider.vendor,
        provider.id,
        provider.defaultModel,
        ...provider.models.map((model) => model.label ?? model.id),
      ].join(" ").toLowerCase();
      return searchable.includes(query);
    });
  }, [config, orderedProviders, providerGroupFilter, providerSearch, resolvedEnvVars]);
  const selectedProviderEntry = selectedProvider
    ? getProviderEntry(config, selectedProvider.id)
    : {};
  const selectedKeyEnv = providerKeyEnv(selectedProviderEntry);
  const selectedHasCredentials = selectedProvider?.isCustom
    ? Boolean(selectedKeyEnv || getStoredProviderApiKey(config ?? {}, selectedProvider.id))
    : Boolean(selectedProvider && providerHasSavedCredentials(config, selectedProvider.id, resolvedEnvVars, selectedProvider));
  const selectedProviderCredentialPreview = selectedProvider
    ? getProviderCredentialPreview(config, resolvedEnvVars, selectedProvider)
    : undefined;
  const selectedProviderIsLocal = selectedProvider
    ? isLocalProviderBaseUrl(providerForm.baseUrl || selectedProvider.baseUrl)
    : false;
  const selectedProviderCanOmitApiKey = selectedProviderIsLocal;
  const customBaseUrl = customForm.baseUrl.trim();
  const customBaseUrlValid = !customBaseUrl || isValidProviderBaseUrl(customBaseUrl);
  const duplicateBaseUrlProvider = useMemo(() => {
    const normalized = normalizeProviderBaseUrl(customBaseUrl);
    if (!normalized) return undefined;
    return allProviders.find((provider) => normalizeProviderBaseUrl(provider.baseUrl) === normalized);
  }, [allProviders, customBaseUrl]);
  const configuredAuxiliaryCount = useMemo(
    () => AUXILIARY_TASKS.filter((task) => {
      const slot = getAuxiliarySlot(config, task.id);
      return String(slot.provider || "auto") !== "auto" || Boolean(String(slot.model || ""));
    }).length,
    [config],
  );
  const configuredCount = providerGroupCounts.configured;
  const currentProviderOAuthLoggedIn = useMemo(
    () => oauthProviders?.some((provider) =>
      provider.status.logged_in &&
      (provider.id === currentProviderId || isSubscriptionProviderSlug(provider.id, oauthProviders))) ?? false,
    [currentProviderId, oauthProviders],
  );
  const providerEnvEntries = useMemo(
    () => Object.entries(resolvedEnvVars)
      .filter(([, v]) => v.category === "provider")
      .sort(([aKey], [bKey]) => getProviderPriority(getProviderGroup(aKey)) - getProviderPriority(getProviderGroup(bKey))),
    [resolvedEnvVars],
  );
  const nonProviderGroups = useMemo(() => {
    return ["tool", "messaging", "setting", "service"]
      .map((cat) => ({
        category: cat,
        label: translateEnvCategory(cat),
        entries: Object.entries(resolvedEnvVars).filter(([, v]) => v.category === cat && !v.advanced),
      }))
      .filter((g) => g.entries.length > 0);
  }, [resolvedEnvVars]);

  const codingPlan = isCodingPlanProvider(selectedProvider?.id);
  const discoveryFormId = useId();
  const [keyRevision, setKeyRevision] = useState(0);
  const savedProviderModel = selectedProviderEntry.model || selectedProviderEntry.default_model;
  const savedBaseUrl = String(selectedProviderEntry.base_url || selectedProviderEntry.api || selectedProvider?.baseUrl || "");
  const usingSavedEndpoint = providerForm.baseUrl.trim().replace(/\/+$/, "") === savedBaseUrl.trim().replace(/\/+$/, "");
  const revealSavedKey = revealEnv.mutateAsync;
  const hasPaygEnv = Boolean(resolvedEnvVars.STEP_API_KEY?.is_set);
  const keyForProviderRequest = useCallback(async (provider: string, key?: string) => {
    if (key || provider !== "custom:stepfun" || !hasPaygEnv) return key;
    return (await revealSavedKey("STEP_API_KEY")).value;
  }, [hasPaygEnv, revealSavedKey]);
  const liveApiKey = providerForm.apiKey.trim() ||
    (usingSavedEndpoint && !codingPlan ? inlineProviderApiKey(selectedProviderEntry) : "");
  const canListCodingModels = isValidProviderBaseUrl(providerForm.baseUrl.trim()) &&
    Boolean(liveApiKey || (usingSavedEndpoint && selectedHasCredentials));
  const supportsModelListing = selectedProvider?.supportsModelListing !== false;
  const client = useQueryClient();
  const listings = useProviderListings();
  const savedRoute = usingSavedEndpoint && !providerForm.apiKey.trim() && selectedProvider && Object.keys(selectedProviderEntry).length
    ? providerListingRoute(backendScopeKey(), profile, desktopRuntimeProvider(selectedProvider.id), savedBaseUrl)
    : undefined;
  const missingFromServer = (id: string) =>
    Boolean(savedRoute && isMissingFromListing(listings, savedRoute, selectedProviderEntry, id));
  const modelsQuery = useProviderModels(
    desktopRuntimeProvider(selectedProvider?.id ?? ""),
    providerForm.baseUrl,
    liveApiKey || undefined,
    async params => {
      const savedKeyEnv = selectedKeyEnv;
      if (!codingPlan && usingSavedEndpoint && !params.api_key && typeof savedKeyEnv === "string" && savedKeyEnv) {
        const startGen = getProfileSwitchGeneration();
        const { value } = await revealEnv.mutateAsync(savedKeyEnv);
        if (!isScopeActive(startGen)) throw new Error("档案已切换");
        if (!value) throw new Error("这个服务商还没有保存 API Key");
        return listProviderModels({ ...params, api_key: value });
      }
      return listProviderModels(usingSavedEndpoint
        ? { ...params, api_key: await keyForProviderRequest(params.provider, params.api_key) }
        : { ...params, provider: "custom-draft" });
    },
    selectedProvider?.apiMode,
    codingPlan || providerForm.apiKey.trim() ? `${profile}-${discoveryFormId}-${keyRevision}` : profile,
  );
  function refreshSelectedModels() {
    return savedRoute
      ? recordProviderListing(client, savedRoute, selectedProviderEntry, modelsQuery.fetchFreshIds)
      : modelsQuery.refetch();
  }
  const customModelsQuery = useProviderModels(
    "custom-draft",
    customForm.baseUrl,
    customForm.apiKey.trim() || undefined,
    listProviderModels,
    customProviderMode === "local" ? "chat_completions" : customForm.apiMode,
  );
  const liveModelIds = supportsModelListing ? modelsQuery.data?.models ?? [] : [];
  const hasLiveCodingList = codingPlan && canListCodingModels && modelsQuery.isSuccess && !modelsQuery.isFetching;
  const mergedModelOptions = useMemo(() => {
    if (codingPlan && selectedProvider) {
      const savedId = String(savedProviderModel || (currentProviderId === selectedProvider.id ? modelInfo?.model ?? "" : ""));
      const editedId = providerForm.model === selectedProvider.defaultModel && !savedId ? "" : providerForm.model;
      return codingPlanModelOptions(
        selectedProvider.models.map((model) => model.id),
        hasLiveCodingList ? liveModelIds : undefined, savedId, editedId,
        GLM_CODING_PLAN_INCLUDED_MODELS,
      );
    }
    const set = new Set(liveModelIds);
    if (selectedProvider) for (const m of selectedProvider.models) set.add(m.id);
    if (providerForm.model) set.add(providerForm.model);
    return Array.from(set);
  }, [codingPlan, hasLiveCodingList, liveModelIds, selectedProvider, savedProviderModel, currentProviderId, modelInfo?.model, providerForm.model]);
  const customModelOptions = useMemo(() => {
    const set = new Set(customModelsQuery.data?.models ?? []);
    if (customForm.model) set.add(customForm.model);
    return Array.from(set);
  }, [customModelsQuery.data?.models, customForm.model]);

  const lifecycleNotice =
    selectedProvider && modelLifecycleNotice(selectedProvider.id, providerForm.model, modelNotices);
  const refreshLabel = modelsQuery.isError
      ? "刷新失败，重试"
      : modelsQuery.data
        ? `已加载 ${modelsQuery.data.models.length} 个`
        : "刷新模型列表";

  const refreshErrorText = useMemo(() => {
    if (!supportsModelListing || !modelsQuery.isError) return "";
    return providerModelsErrorText(modelsQuery.error, providerForm.baseUrl.trim() || selectedProvider?.baseUrl);
  }, [supportsModelListing, modelsQuery.isError, modelsQuery.error, providerForm.baseUrl, selectedProvider?.baseUrl]);

  const customRefreshLabel = customModelsQuery.isError
      ? "刷新失败，重试"
      : customModelsQuery.data
        ? `已加载 ${customModelsQuery.data.models.length} 个`
        : "刷新模型列表";
  const customRefreshErrorText = customModelsQuery.isError
    ? providerModelsErrorText(customModelsQuery.error, customBaseUrl)
    : "";

  useEffect(() => {
    if (!selectedProvider) return;
    const model = typeof savedProviderModel === "string"
      ? savedProviderModel
      : selectedProvider.defaultModel;
    const baseUrl = String(selectedProviderEntry.base_url || selectedProviderEntry.api || selectedProvider.baseUrl);
    // The context-window override lives in a single top-level config field tied
    // to the *current* model. Only backfill it when this provider's model is the
    // active one; otherwise the field stays empty (it applies on set-current).
    const overrideRaw = config?.model_context_length;
    const isCurrentModel =
      currentProviderId === selectedProvider.id && modelInfo?.model === model;
    const contextWindow =
      isCurrentModel && typeof overrideRaw === "number" && overrideRaw > 0
        ? String(overrideRaw)
        : "";
    const prevSnapshot = savedSnapshotRef.current;
    const prevForm = providerFormRef.current;
    const sameProviderDirty = Boolean(
      prevSnapshot &&
      prevSnapshot.profile === profile &&
      prevSnapshot.providerId === selectedProvider.id &&
      (prevForm.apiKey.trim() !== "" ||
        prevForm.baseUrl !== prevSnapshot.baseUrl ||
        prevForm.model !== prevSnapshot.model ||
        prevForm.contextWindow !== prevSnapshot.contextWindow),
    );
    setSavedSnapshot({ baseUrl, model, contextWindow, providerId: selectedProvider.id, profile });
    if (!sameProviderDirty) {
      setProviderForm({ apiKey: "", baseUrl, model, contextWindow });
    }
  }, [
    profile,
    selectedProvider,
    selectedProviderEntry.base_url,
    selectedProviderEntry.api,
    savedProviderModel,
    config?.model_context_length,
    currentProviderId,
    modelInfo?.model,
  ]);

  useEffect(() => {
    setAuxForm(auxiliaryFormFromConfig(config, selectedAuxTask));
    setAuxAdvancedOpen(false);
    setAuxError("");
  }, [config, selectedAuxTask]);

  // Switching to a different provider hides any stale "已保存" indicator.
  useEffect(() => {
    setSavedFlashFor(null);
    setProviderSaveError("");
  }, [selectedProvider?.id]);

  useLayoutEffect(() => {
    probeGenerationRef.current += 1;
    setProbeState(null);
  }, [selectedProvider?.id, selectedProvider?.apiMode, providerForm.baseUrl, providerForm.model, providerForm.apiKey]);

  const resolveProbeApiKey = useCallback(async (provider: ProviderPreset): Promise<string> => {
    const typedKey = providerForm.apiKey.trim();
    if (typedKey) return typedKey;
    if (!usingSavedEndpoint) return "";

    const entry = getProviderEntry(config, provider.id);
    const canReveal = typeof revealSavedKey === "function";

    const savedKeyEnv = providerKeyEnv(entry);
    if (savedKeyEnv && canReveal) {
      const revealed = await revealSavedKey(savedKeyEnv);
      if (revealed?.value?.trim()) return revealed.value.trim();
    }

    if (canReveal) {
      for (const envKey of providerApiKeyLabels(provider)) {
        if (!isWritableProviderEnvKey(envKey) || !resolvedEnvVars?.[envKey]?.is_set) continue;
        const revealed = await revealSavedKey(envKey);
        if (revealed?.value?.trim()) return revealed.value.trim();
      }
    }

    if (desktopRuntimeProvider(provider.id) === "custom:stepfun" && hasPaygEnv && canReveal) {
      const revealed = await revealSavedKey("STEP_API_KEY");
      if (revealed?.value?.trim()) return revealed.value.trim();
    }

    if (typeof entry.api_key === "string" && entry.api_key.trim()) {
      return entry.api_key.trim();
    }
    return config ? getStoredProviderApiKey(config, provider.id) : "";
  }, [config, hasPaygEnv, providerForm.apiKey, resolvedEnvVars, revealSavedKey, usingSavedEndpoint]);

  const canProbeSelected = codingPlan
    ? canListCodingModels
    : Boolean(
      providerForm.apiKey.trim() ||
      (usingSavedEndpoint && (selectedHasCredentials || hasConfiguredExtraHeaders(selectedProviderEntry))) ||
      selectedProviderCanOmitApiKey,
    );

  const handleProbe = useCallback(async () => {
    if (!selectedProvider) return;
    const startGen = getProfileSwitchGeneration();
    const probeGen = ++probeGenerationRef.current;
    const baseUrl = providerForm.baseUrl.trim() || selectedProvider.baseUrl;
    if (!providerForm.apiKey.trim() && !usingSavedEndpoint && !selectedProviderCanOmitApiKey) {
      setProbeState({
        providerId: selectedProvider.id,
        status: "error",
        message: "修改 Base URL 后请先输入新的 API Key，不会向新地址发送旧端点密钥。",
      });
      return;
    }
    setProbeState({ providerId: selectedProvider.id, status: "pending" });
    let submittedSecrets: string[] = [];
    try {
      const savedExtraHeaders = usingSavedEndpoint
        ? resolveProviderProbeExtraHeaders(getProviderEntry(config, selectedProvider.id), { expectedBaseUrl: baseUrl })
        : undefined;
      submittedSecrets = collectProbeSecrets("", savedExtraHeaders);
      const apiKey = await resolveProbeApiKey(selectedProvider);
      submittedSecrets = collectProbeSecrets(apiKey, savedExtraHeaders);
      if (!isScopeActive(startGen) || probeGenerationRef.current !== probeGen) return;
      const probeModel = providerForm.model.trim() || selectedProvider.defaultModel;
      const needsDirectHeaderProbe = Boolean(savedExtraHeaders) || isCommandCodeBaseUrl(baseUrl);
      const shouldProbeAnthropicMessages =
        selectedProvider.apiMode === "anthropic_messages" &&
        (selectedProvider.supportsModelListing !== true || needsDirectHeaderProbe);
      const shouldProbeResponses =
        selectedProvider.apiMode === "codex_responses" &&
        (selectedProvider.supportsModelListing === false || needsDirectHeaderProbe);
      const shouldProbeChatCompletions =
        selectedProvider.apiMode === "chat_completions" &&
        (selectedProvider.supportsModelListing === false || needsDirectHeaderProbe);
      const directInput = { apiKey, baseUrl, model: probeModel, ...(savedExtraHeaders ? { extraHeaders: savedExtraHeaders } : {}) };
      const rawResult = selectedProvider.id === "gemini"
        ? await probeGeminiProvider(directInput)
        : shouldProbeAnthropicMessages
          ? await probeAnthropicMessagesProvider(directInput)
          : shouldProbeResponses
            ? await probeResponsesProvider(directInput)
            : shouldProbeChatCompletions
              ? await probeChatCompletionsProvider(directInput)
              : await probeProvider({
                // Core fills an empty key from the provider registry, even for loopback.
                provider: usingSavedEndpoint ? desktopRuntimeProvider(selectedProvider.id) : "custom-draft",
                api_key: apiKey || undefined,
                base_url: baseUrl || undefined,
                api_mode: selectedProvider.apiMode,
                timeout_ms: 8000,
              });
      if (!isScopeActive(startGen) || probeGenerationRef.current !== probeGen) return;
      const result = sanitizeProbeResult(rawResult, submittedSecrets);
      setProbeState({
        providerId: selectedProvider.id,
        status: result.ok ? "ok" : "error",
        result,
      });
    } catch (error) {
      if (!isScopeActive(startGen) || probeGenerationRef.current !== probeGen) return;
      const msg = formatOperationError(error, "测试连接", "connection");
      setProbeState({
        providerId: selectedProvider.id,
        status: "error",
        message: redactProbeSecret(msg, submittedSecrets),
      });
    }
  }, [
    config,
    isScopeActive,
    probeProvider,
    providerForm.apiKey,
    providerForm.baseUrl,
    providerForm.model,
    resolveProbeApiKey,
    selectedProvider,
    selectedProviderCanOmitApiKey,
    usingSavedEndpoint,
  ]);

  const probeForSelected = probeState && selectedProvider && probeState.providerId === selectedProvider.id
    ? probeState
    : null;

  const isFormDirty = !!(
    selectedProvider &&
    (providerForm.apiKey.trim() !== "" ||
      providerForm.baseUrl !== (savedSnapshot?.baseUrl ?? "") ||
      providerForm.model !== (savedSnapshot?.model ?? "") ||
      providerForm.contextWindow !== (savedSnapshot?.contextWindow ?? ""))
  );
  const showSavedFlash = !isFormDirty && savedFlashFor === selectedProvider?.id;
  const selectedProviderModel = selectedProvider
    ? (providerForm.model.trim() || selectedProvider.defaultModel)
    : "";
  // Base URL 的语义随接口格式变化（Anthropic 自动补 /v1/messages，OpenAI 补
  // /chat/completions），把最终请求端点直接摆给用户看，避免手改 URL 踩坑。
  const selectedProviderEndpointPreview = selectedProvider && isCleanModelUrl(providerForm.baseUrl.trim() || selectedProvider.baseUrl)
    ? chatEndpointPreviewUrl(selectedProvider.apiMode, providerForm.baseUrl.trim() || selectedProvider.baseUrl)
    : "";
  const selectedProviderIsCurrent = Boolean(
    selectedProvider &&
    selectedProviderModel &&
    currentProviderId === selectedProvider.id &&
    modelInfo?.model === selectedProviderModel,
  );
  const selectedLocalContextWarning = getLocalContextWarning({
    isLocalProvider: selectedProviderIsLocal,
    configuredContextWindow: providerForm.contextWindow,
    effectiveContextLength: selectedProviderIsCurrent ? modelInfo?.effective_context_length : undefined,
  });

  useEffect(() => {
    if (location.hash === "#moa") {
      navigate(`/models/moa${location.search}`, { replace: true });
      return;
    }
    if (location.hash === "#image-gen") {
      navigate("/image-gen", { replace: true });
      return;
    }
    if (location.hash === "#tool-keys") {
      navigate("/env-vars", { replace: true });
      return;
    }
    const params = new URLSearchParams(location.search);
    const queryFocus = params.get("focus")?.trim() || "";
    const querySection = params.get("section")?.trim() || "";
    const auxTarget =
      queryFocus ||
      (querySection.startsWith("auxiliary-") ? querySection.slice("auxiliary-".length).trim() : "") ||
      (location.hash.startsWith("#auxiliary-") ? location.hash.slice("#auxiliary-".length).trim() : "");
    if (!auxTarget) return;
    if (auxTarget === "vision") {
      navigate("/vision", { replace: true });
      return;
    }
    if (auxTarget === "compression") {
      navigate("/models/context", { replace: true });
      return;
    }
    if (auxTarget === "web_extract") {
      navigate("/web", { replace: true });
      return;
    }
    navigate(`/models/auxiliary?focus=${encodeURIComponent(auxTarget)}`, { replace: true });
  }, [location.hash, location.search, navigate]);

  // A provider link may arrive before its catalog or OAuth entry. Once resolved, the
  // link must not override a newer selection when the user adds a provider.
  const queryProviderId = new URLSearchParams(location.search).get("provider")?.trim() || "";
  const providerAnchor = location.hash.match(/^#provider-(.+)$/);
  const hashProviderId = providerAnchor ? decodeURIComponent(providerAnchor[1]) : "";
  const isSubscriptionHashAnchor = Boolean(
    !queryProviderId && hashProviderId && isSubscriptionProviderSlug(hashProviderId, oauthProviders),
  );
  const linkedProviderId = queryProviderId || hashProviderId;
  const matchedSubscriptionLink = linkedProviderId
    ? subscriptionProviders.find((p) => matchesSubscriptionProviderId(p, linkedProviderId))
    : undefined;
  const resolvedLinkedProviderId = matchedSubscriptionLink?.id || linkedProviderId;
  const providerLinkReady = Boolean(
    linkedProviderId &&
      !isSubscriptionHashAnchor &&
      (matchedSubscriptionLink || primaryProviders.some((p) => p.id === linkedProviderId)),
  );

  useEffect(() => {
    if (!isSubscriptionHashAnchor) return;
    navigate(`/subscriptions#provider-${encodeURIComponent(hashProviderId)}`, { replace: true });
  }, [hashProviderId, isSubscriptionHashAnchor, navigate]);

  useEffect(() => {
    if (!providerLinkReady || appliedProviderLink.current === location) return;
    const handle = window.requestAnimationFrame(() => {
      appliedProviderLink.current = location;
      selectProvider(resolvedLinkedProviderId);
      const el = document.getElementById(`provider-${resolvedLinkedProviderId}`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(handle);
  }, [location, providerLinkReady, resolvedLinkedProviderId, selectProvider]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(location.search);
    const wantsApproval =
      params.get("section") === "auxiliary-approval" ||
      params.get("focus") === "approval" ||
      location.hash === "#auxiliary-approval";
    if (!wantsApproval) return;
    setActiveModelTab("auxiliary");
    setSelectedAuxTask("approval");
    const rafHandle = window.requestAnimationFrame(() => {
      const el = document.getElementById("auxiliary-approval");
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(rafHandle);
    };
  }, [configLoading, location.hash, location.search]);

  const handleReveal = async (key: string) => {
    if (revealedValues[key]) {
      setRevealedValues((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return;
    }
    const startGen = getProfileSwitchGeneration();
    const result = await revealEnv.mutateAsync(key);
    if (!isScopeActive(startGen)) return;
    setRevealedValues((prev) => ({ ...prev, [key]: result.value }));
  };

  const handleSave = (key: string) => {
    const startGen = getProfileSwitchGeneration();
    const nextValue = editVal;
    const isProviderKey = resolvedEnvVars[key]?.category === "provider";
    setEnv.mutate(
      { key, value: nextValue },
      {
        onSuccess: () => {
          if (!isScopeActive(startGen)) return;
          if (profile === "default" && isProviderKey && isSyncableProviderEnvKey(key)) {
            void syncDefaultModelToFollowingAgents({
              envUpdates: [{ key, value: nextValue }],
            });
          }
        },
      },
    );
    setEditKey(null);
    setEditVal("");
  };

  const handleCatalogRefresh = () => {
    void refreshCatalog();
  };

  useEffect(() => () => {
    if (providerOrderSaveTimerRef.current != null) {
      window.clearTimeout(providerOrderSaveTimerRef.current);
    }
  }, []);

  const saveProviderOrder = useCallback((providerIds: string[]) => {
    if (!config) return;
    const startGen = getProfileSwitchGeneration();
    const saveSeq = providerOrderSaveSeqRef.current + 1;
    providerOrderSaveSeqRef.current = saveSeq;
    setProviderOrderOverride(providerIds);
    setProviderSaveError("");

    if (providerOrderSaveTimerRef.current != null) {
      window.clearTimeout(providerOrderSaveTimerRef.current);
    }

    providerOrderSaveTimerRef.current = window.setTimeout(() => {
      providerOrderSaveTimerRef.current = null;
      if (!isScopeActive(startGen)) return;
      void saveConfig.mutateAsync({ desktop: { models: buildProviderOrderUpdate(config, providerIds).desktop.models } })
        .catch((error) => {
          if (!isScopeActive(startGen) || providerOrderSaveSeqRef.current !== saveSeq) return;
          setProviderOrderOverride(null);
          setProviderSaveError(formatOperationError(error, "保存服务商排序"));
        });
    }, PROVIDER_ORDER_SAVE_DEBOUNCE_MS);
  }, [config, isScopeActive, saveConfig]);

  // 卡片整体即拖拽把手（网格布局没有独立把手的空间），指针位移超过阈值才
  // 进入拖拽，普通点击仍走 onClick 选中。不注册 KeyboardSensor：Enter/空格
  // 保留给键盘选中，避免和 dnd-kit 的键盘拖拽抢按键。
  const providerDndSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
  );

  const handleProviderDragEnd = useCallback((event: DragEndEvent) => {
    if (!canReorderProviders || !config) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const ids = orderedProviders.map((provider) => provider.id);
    const sourceIndex = ids.indexOf(String(active.id));
    const targetIndex = ids.indexOf(String(over.id));
    if (sourceIndex < 0 || targetIndex < 0) return;
    void saveProviderOrder(arrayMove(ids, sourceIndex, targetIndex));
  }, [canReorderProviders, config, orderedProviders, saveProviderOrder]);

  const handleProviderRowKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>, providerId: string) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    selectProvider(providerId);
  };

  const saveSelected = async (provider: ProviderPreset, current: boolean, startGen: number) => {
    if (!config || !isScopeActive(startGen)) return;
    let apiKey = providerForm.apiKey.trim();
    // Older Gemini and Anthropic profiles may have only an alias in .env.
    if (!apiKey && !provider.isCustom && usingSavedEndpoint && !selectedKeyEnv &&
        !resolvedEnvVars[provider.apiKeyLabel]?.is_set && !getStoredProviderApiKey(config, provider.id)) {
      const alias = providerApiKeyLabels(provider).slice(1)
        .find(key => isWritableProviderEnvKey(key) && resolvedEnvVars[key]?.is_set);
      if (alias) apiKey = (await revealEnv.mutateAsync(alias)).value.trim();
    }
    const plan = planProviderWrite(config, catalog.providers, envVars, {
      changes: [{ preset: provider, current, input: { ...providerForm, apiKey } }],
    });
    if (!await writeProviderEnv(plan, setEnv.mutateAsync, () => isScopeActive(startGen))) return;
    await saveConfig.mutateAsync(plan.patch);
    if (!isScopeActive(startGen)) return;
    if (profile === "default") {
      void syncDefaultModelToFollowingAgents({
        envUpdates: plan.selectedEnv ? [plan.selectedEnv] : undefined,
        config: plan.patch, providerId: provider.id, modelChanged: current,
      });
    }
    return true;
  };

  const handleProviderSave = async () => {
    if (!config || !selectedProvider) return;
    const startGen = getProfileSwitchGeneration();
    const pendingStartedAt = performance.now();
    const savedBaseUrl = providerForm.baseUrl.trim() || selectedProvider.baseUrl;
    const savedModel = providerForm.model.trim() || selectedProvider.defaultModel;
    const providerId = selectedProvider.id;
    const providerName = selectedProvider.name;
    const shouldUpdateDefaultModel = shouldUpdateDefaultModelOnSave({
      currentProviderId,
      selectedProviderId: selectedProvider.id,
      modelInfo,
    });
    setProviderSavePending(true);
    setProviderSaveError("");
    try {
      if (!await saveSelected(selectedProvider, shouldUpdateDefaultModel, startGen)) return;
      if (shouldUpdateDefaultModel) {
        rememberLastUsedModel({
          model: savedModel,
          provider: desktopRuntimeProvider(providerId),
          providerName,
        });
        try {
          await setRuntimeModel(savedModel, desktopRuntimeProvider(providerId));
        } catch (error) {
          console.warn("保存默认主模型后热切换运行模型失败（默认配置已保存）", error);
        }
        if (!isScopeActive(startGen)) return;
      }
      setProviderForm((prev) => ({ ...prev, apiKey: "" }));
      setSavedSnapshot({
        baseUrl: savedBaseUrl,
        model: savedModel,
        contextWindow: providerForm.contextWindow,
        providerId,
        profile,
      });
      setSavedFlashFor(providerId);
    } catch (error) {
      if (isScopeActive(startGen)) {
        setProviderSaveError(formatOperationError(error, "保存模型配置"));
      }
    } finally {
      const elapsed = performance.now() - pendingStartedAt;
      if (isScopeActive(startGen) && elapsed < PROVIDER_ACTION_LOADING_MIN_MS) {
        await wait(PROVIDER_ACTION_LOADING_MIN_MS - elapsed);
      }
      if (isScopeActive(startGen)) setProviderSavePending(false);
    }
  };

  const handleSetCurrentModel = async () => {
    if (!config || !selectedProvider) return;
    const startGen = getProfileSwitchGeneration();
    const pendingStartedAt = performance.now();
    const savedBaseUrl = providerForm.baseUrl.trim() || selectedProvider.baseUrl;
    const savedModel = providerForm.model.trim() || selectedProvider.defaultModel;
    const providerId = selectedProvider.id;
    const providerName = selectedProvider.name;
    setProviderSetCurrentPending(true);
    setProviderSaveError("");
    try {
      if (!await saveSelected(selectedProvider, true, startGen)) return;
      setProviderForm((prev) => ({ ...prev, apiKey: "" }));
      setSavedSnapshot({
        baseUrl: savedBaseUrl,
        model: savedModel,
        contextWindow: providerForm.contextWindow,
        providerId,
        profile,
      });
      setSavedFlashFor(providerId);
      rememberLastUsedModel({
        model: savedModel,
        provider: desktopRuntimeProvider(providerId),
        providerName,
      });
      try {
        await setRuntimeModel(savedModel, desktopRuntimeProvider(providerId));
      } catch (error) {
        console.warn("设为当前模型后热切换运行模型失败（默认配置已保存）", error);
      }
    } catch (error) {
      if (isScopeActive(startGen)) {
        setProviderSaveError(formatOperationError(error, "设置当前模型"));
      }
    } finally {
      const elapsed = performance.now() - pendingStartedAt;
      if (isScopeActive(startGen) && elapsed < PROVIDER_ACTION_LOADING_MIN_MS) {
        await wait(PROVIDER_ACTION_LOADING_MIN_MS - elapsed);
      }
      if (isScopeActive(startGen)) setProviderSetCurrentPending(false);
    }
  };

  const handleRepairStepfun = async () => {
    if (!config || !selectedProvider || !repairPayg) return;
    const startGen = getProfileSwitchGeneration();
    setProviderSetCurrentPending(true);
    setProviderSaveError("");
    try {
      if (!envVars) throw new Error("环境变量尚未读取成功，请刷新后重试。");
      const [endpoint, latest] = await Promise.all([legacyEndpoint.refetch(), refetchConfig()]);
      if (!isScopeActive(startGen)) return;
      const current = endpoint.data?.current;
      if (endpoint.isError || latest.isError || !latest.data || !current ||
          !needsStepfunPaygRepair(latest.data, current)) {
        throw new Error("服务商配置刚刚有变化，请重新测试一次。");
      }
      const plan = planProviderWrite(latest.data, catalog.providers, envVars, {
        update: stepfunPaygRepairUpdate(latest.data),
      });
      if (!await writeProviderEnv(plan, setEnv.mutateAsync, () => isScopeActive(startGen))) return;
      await saveConfig.mutateAsync(plan.patch);
      if (!isScopeActive(startGen)) return;
      rememberLastUsedModel({ model: current.model, provider: desktopRuntimeProvider("stepfun"), providerName: selectedProvider.name });
      setSavedFlashFor("stepfun");
    } catch (error) {
      if (isScopeActive(startGen)) {
        setProviderSaveError(formatOperationError(error, "修复服务商配置"));
      }
    } finally {
      if (isScopeActive(startGen)) setProviderSetCurrentPending(false);
    }
  };

  const handleAddCustom = async () => {
    if (!config) return;
    setCustomSaveError("");
    const name = customForm.name.trim();
    const baseUrl = customForm.baseUrl.trim();
    const model = customForm.model.trim();
    const apiKey = customForm.apiKey.trim();
    const contextWindow = customProviderMode === "local" ? customForm.contextWindow.trim() : "";
    if (!name || !baseUrl || !model) {
      setCustomSaveError("请完整填写名称、Base URL 和默认模型。");
      return;
    }
    if (!isValidProviderBaseUrl(baseUrl)) {
      setCustomSaveError("Base URL 需要以 http:// 或 https:// 开头");
      return;
    }
    const host = new URL(baseUrl).host || "endpoint";
    const slug = host.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/(^-|-$)/g, "");
    const existingIds = new Set(allProviders.map((p) => p.id));
    let candidate = `custom:${slug || "endpoint"}`;
    let suffix = 2;
    while (existingIds.has(candidate) || existingIds.has(candidate.slice(7))) {
      candidate = `custom:${slug || "endpoint"}-${suffix++}`;
    }
    // 本地部署（LM Studio / Ollama / vLLM …）只有 OpenAI 兼容接口；
    // 自定义模式跟随用户在「接口格式」里的选择。
    const apiMode: CustomProviderApiMode =
      customProviderMode === "local" ? "chat_completions" : customForm.apiMode;
    const preset: ProviderPreset = {
      id: candidate,
      name,
      vendor: customProviderMode === "local" ? "本地部署" : "自定义",
      region: "cn",
      baseUrl,
      apiMode,
      transport: apiMode === "chat_completions" ? "openai_chat" : apiMode,
      apiKeyLabel: "API Key",
      defaultModel: model,
      models: [{ id: model, supportsTools: true }],
      isCustom: true,
    };
    const startGen = getProfileSwitchGeneration();
    setCustomSaving(true);
    try {
      const plan = planProviderWrite(config, catalog.providers, envVars, {
        changes: [{ preset, input: { apiKey, baseUrl, model, contextWindow }, current: true }],
        order: [candidate, ...orderedProviders.map((p) => p.id)],
      });
      if (!await writeProviderEnv(plan, setEnv.mutateAsync, () => isScopeActive(startGen))) return;
      const nextConfig = plan.patch;
      saveConfig.mutate(
        nextConfig,
        {
          onSuccess: async () => {
            if (!isScopeActive(startGen)) return;
            if (profile === "default") {
              void syncDefaultModelToFollowingAgents({
                config: nextConfig,
                envUpdates: plan.selectedEnv ? [plan.selectedEnv] : undefined,
                providerId: candidate,
                modelChanged: true,
              });
            }
            rememberLastUsedModel({ model, provider: candidate, providerName: name });
            try { await setRuntimeModel(model, candidate); } catch (error) {
              console.warn("保存自定义主模型后热切换失败", error);
            }
            if (!isScopeActive(startGen)) return;
            selectProvider(candidate);
            closeCustomForm();
            setProviderForm({ apiKey: "", baseUrl, model, contextWindow });
          },
          onError: (error) => {
            if (!isScopeActive(startGen)) return;
            setCustomSaveError(formatOperationError(error, "添加服务商"));
          },
        },
      );
    } catch (error) {
      if (isScopeActive(startGen)) setCustomSaveError(formatOperationError(error, "添加服务商"));
    } finally {
      if (isScopeActive(startGen)) setCustomSaving(false);
    }
  };

  const removeCustom = async (provider: ProviderPreset, remove: "provider" | "key", gen: number) => {
    if (!config) return;
    const plan = planProviderWrite(config, catalog.providers, envVars, {
      remove, preset: provider, current: currentProviderId === provider.id,
    });
    const active = () => isScopeActive(gen);
    if (!await writeProviderEnv(plan, setEnv.mutateAsync, active)) return;
    const result = await saveConfig.mutateAsync(plan.patch);
    if (result?.ok === false) throw new Error("配置未保存，已保留原密钥。");
    if (plan.deleteEnv && active()) {
      try {
        const deleted = await deleteEnv.mutateAsync(plan.deleteEnv);
        if (deleted?.ok === false) throw new Error("删除失败");
      } catch {
        throw new Error(`配置已更新，但环境变量 ${plan.deleteEnv} 未能清除，请在环境变量页面检查。`);
      }
    }
  };

  const handleClearKey = async () => {
    if (!selectedProvider?.isCustom) return;
    const gen = getProfileSwitchGeneration();
    const confirmed = await confirm({
      title: "清除已保存密钥", body: `清除「${selectedProvider.name}」的密钥？需要鉴权的请求将暂时无法使用。`,
      confirmLabel: "确认清除", danger: true,
    });
    if (!confirmed || !isScopeActive(gen)) return;
    setProviderSavePending(true);
    setProviderSaveError("");
    try {
      await removeCustom(selectedProvider, "key", gen);
      if (isScopeActive(gen)) setProviderForm(prev => ({ ...prev, apiKey: "" }));
    } catch (error) {
      if (isScopeActive(gen)) setProviderSaveError(formatOperationError(error, "清除密钥"));
    } finally {
      if (isScopeActive(gen)) setProviderSavePending(false);
    }
  };

  const handleDeleteSelectedProvider = async () => {
    if (!config || !selectedProvider?.isCustom) return;
    const startGen = getProfileSwitchGeneration();
    const providerId = selectedProvider.id;
    if (currentProviderId === providerId) {
      setProviderSaveError("主模型正在使用这个服务商，请先换成其他模型再删除。");
      return;
    }
    const referencedTasks = AUXILIARY_TASKS
      .filter((task) => String(getAuxiliarySlot(config, task.id).provider || "") === providerId)
      .map((task) => task.name);
    const confirmMessage = referencedTasks.length > 0
      ? `确定删除「${selectedProvider.name}」吗？用到它的辅助模型（${referencedTasks.join("、")}）会改回自动选择。`
      : `确定删除「${selectedProvider.name}」吗？它的 Base URL、模型和密钥都会一并删除。`;
    const confirmed = await confirm({
      title: "删除服务商",
      body: confirmMessage,
      confirmLabel: "删除",
      danger: true,
    });
    if (!confirmed || !isScopeActive(startGen)) return;

    const nextSelectedProviderId = orderedProviders.find((provider) => provider.id !== providerId)?.id ?? "";
    setProviderDeletePending(true);
    setProviderSaveError("");
    try {
      await removeCustom(selectedProvider, "provider", startGen);
      if (!isScopeActive(startGen)) return;
      if (nextSelectedProviderId) selectProvider(nextSelectedProviderId);
    } catch (error) {
      if (isScopeActive(startGen)) {
        setProviderSaveError(formatOperationError(error, "删除服务商"));
      }
    } finally {
      if (isScopeActive(startGen)) setProviderDeletePending(false);
    }
  };

  const handleSaveAuxiliaryTask = async () => {
    if (!config) return;
    setAuxSavingTask(selectedAuxTask);
    setAuxSavedTask(null);
    setAuxError("");
    try {
      await saveConfig.mutateAsync(buildAuxiliaryTaskUpdate(config, selectedAuxTask, auxForm));
      setAuxForm((prev) => ({ ...prev, apiKey: "" }));
      setAuxSavedTask(selectedAuxTask);
    } catch (error) {
      setAuxError(formatOperationError(error, "保存辅助模型配置"));
    } finally {
      setAuxSavingTask(null);
    }
  };

  const handleResetAuxiliaryTask = async (task: AuxiliaryTaskId) => {
    if (!config) return;
    setAuxSavingTask(task);
    setAuxSavedTask(null);
    setAuxError("");
    try {
      await saveConfig.mutateAsync(buildAuxiliaryTaskReset(config, task));
      setAuxSavedTask(task);
    } catch (error) {
      setAuxError(formatOperationError(error, "恢复辅助模型配置"));
    } finally {
      setAuxSavingTask(null);
    }
  };

  const handleResetAllAuxiliary = async () => {
    if (!config) return;
    setAuxSavingTask("__all__");
    setAuxSavedTask(null);
    setAuxError("");
    try {
      await saveConfig.mutateAsync(buildAllAuxiliaryReset(config));
      setAuxSavedTask("__all__");
    } catch (error) {
      setAuxError(formatOperationError(error, "恢复辅助模型配置"));
    } finally {
      setAuxSavingTask(null);
    }
  };

  const handleImageInputModeChange = async (mode: "auto" | "native" | "text") => {
    if (!config) return;
    setAuxSavingTask("image_mode");
    setAuxSavedTask(null);
    setAuxError("");
    try {
      await saveConfig.mutateAsync(buildImageInputModeUpdate(config, mode));
      setAuxSavedTask("image_mode");
    } catch (error) {
      setAuxError(formatOperationError(error, "保存图片输入模式"));
    } finally {
      setAuxSavingTask(null);
    }
  };

  const envRowProps = (key: string, info: EnvVarInfo) => ({
    envKey: key,
    info,
    revealedValue: revealedValues[key],
    isEditing: editKey === key,
    editVal,
    onEdit: () => { setEditKey(key); setEditVal(""); },
    onEditChange: setEditVal,
    onSave: () => handleSave(key),
    onCancel: () => setEditKey(null),
    onReveal: () => handleReveal(key),
    onDelete: () => deleteEnv.mutate(key),
  });

  if (configLoading && !config) return <LoadingState variant="block" label="正在加载模型配置…" />;
  if (configIsError || !config) {
    const message = configError instanceof Error ? configError.message : "配置没能加载";
    return (
      <Alert
        className={s.modelsLoadError}
        tone="danger"
        title="模型配置加载失败"
        actions={<Button variant="outline" onClick={() => void refetchConfig()}>重试</Button>}
      >
        <p>{message}</p>
      </Alert>
    );
  }

  const envPending = envLoading && !envVars;
  const envLoadWarning = envIsError ? (envError instanceof Error ? envError.message : "环境变量加载失败") : "";
  const needsInitialModelSetup =
    !envPending &&
    !modelInfoLoading &&
    (
      !modelInfo?.model?.trim() ||
      !modelInfo?.provider?.trim() ||
      (!currentProviderOAuthLoggedIn && configuredCount === 0 && !oauthProvidersLoading)
    );
  const customProviderIsLocal = customProviderMode === "local";
  const customProviderIsAnthropic = !customProviderIsLocal && customForm.apiMode === "anthropic_messages";
  const customProviderTitle = customProviderIsLocal ? "添加本地部署服务商" : "添加自定义服务商";
  const customProviderHint =
    "填好接口格式、Base URL 和 API Key，然后刷新模型列表、选好默认模型。服务商不提供模型列表时，也可以手动输入。支持 OpenAI 兼容服务和 Anthropic 格式的 Claude Code 中转站。";
  const customProviderPlaceholders = customProviderIsLocal
    ? {
        name: "例如：LM Studio",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "qwen2.5-coder:7b",
        apiKey: "本地服务一般留空，开了鉴权再填",
        contextWindow: String(RECOMMENDED_LOCAL_CONTEXT_LENGTH),
      }
    : customProviderIsAnthropic
      ? {
          name: "例如：某 Claude Code 中转",
          baseUrl: "https://api.example.com（通常无需以 /v1 结尾）",
          model: "claude-sonnet-5",
          apiKey: "可选，也可以之后再填",
          contextWindow: "自动",
        }
      : {
          name: "例如：Deepseek",
          baseUrl: "https://api.example.com/v1",
          model: "deepseek-v4-flash",
          apiKey: "可选，也可以之后再填",
          contextWindow: "自动",
        };
  const renderProviderCard = (provider: ProviderPreset, reorderable: boolean) => (
    <SortableProviderPresetCard
      key={provider.id}
      provider={provider}
      active={Boolean(selectedProviderId || currentProviderId) && selectedProvider?.id === provider.id}
      configured={providerHasSavedCredentials(config, provider.id, resolvedEnvVars, provider)}
      envPending={envPending}
      current={currentProviderId === provider.id}
      canReorder={reorderable}
      showPromoBadges={showCommunityPromos}
      onSelect={selectProvider}
      onKeyDown={handleProviderRowKeyDown}
    />
  );
  const customLocalContextWarning = getLocalContextWarning({
    isLocalProvider: customProviderIsLocal,
    configuredContextWindow: customForm.contextWindow,
  });
  const addProviderCards = (
    <>
      <button
        type="button"
        className={`${s.presetCard} ${s.presetCardAdd}`}
        onClick={() => openCustomProviderForm("custom")}
        title="添加自定义服务商（支持 OpenAI 兼容、Responses 和 Anthropic 格式的 Claude Code 中转）"
      >
        <span className={s.presetCardAddIcon} aria-hidden>＋</span>
        <span className={s.presetCardName}>自定义</span>
      </button>
      <button
        type="button"
        className={`${s.presetCard} ${s.presetCardAdd}`}
        onClick={() => openCustomProviderForm("local")}
        title="添加本地部署的 OpenAI 兼容服务"
      >
        <span className={s.presetCardAddIcon} aria-hidden><ModelBrandIcon brand="local" size={16} /></span>
        <span className={s.presetCardName}>本地部署</span>
      </button>
    </>
  );

  return (
    <div className={s.modelsSettings}>
      {needsInitialModelSetup && (
        <div className={s.firstRunModelNotice}>
          <div>
            <strong>还没有可用的模型</strong>
            <p>
              选一个服务商，粘贴 API Key，点击“保存配置”，再点击“使用此模型”，就可以开始对话了。
            </p>
          </div>
          <span>推荐从 DeepSeek 开始 · <a href="https://platform.deepseek.com/" target="_blank" rel="noreferrer" className={s.link}>DeepSeek 开放平台 ↗</a></span>
        </div>
      )}
      {envLoadWarning && (
        <Alert
          className={s.modelsLoadWarning}
          tone="warning"
          title="没能读取环境变量"
          layout="inline"
          actions={<Button variant="outline" tone="warning" onClick={() => void refetchEnvVars()}>重试</Button>}
        >
          <p>{envLoadWarning}。页面仍可使用，但“已配置”等状态可能暂时不准。</p>
        </Alert>
      )}
      <div className={s.modelsSectionHeader}>
            <div>
              <p className={s.desc}>
                管理账号订阅、API Key、自定义中转与本地部署服务商。
                {modelInfo && (
                  <> 当前模型：<span className={s.inlineModelBadge}><ModelBrandIcon model={modelInfo.model} provider={modelInfo.provider} size={12} aria-hidden="true" /><b>{modelInfo.model}</b></span>（{modelInfo.provider}）</>
                )}
                {" · "}
                {envPending ? "正在读取密钥状态…" : `已配置 ${configuredCount} 个`}
                ，自定义 {customProviders.length} 个
                {" · "}
                使用账号订阅？<Link to="/subscriptions" className={`${s.link} ${s.linkNowrap}`}>前往「账号订阅」→</Link>
              </p>
            </div>
            {catalogMessage ? (
              <div className={s.catalogMeta}>
                <span className={s.catalogMessage}>{catalogMessage}</span>
              </div>
            ) : null}
          </div>

          <LocalDiscoveryCard
            variant="settings"
            backendReady
            onConnected={({ providerId }) => {
              setSelectedProviderId(providerId);
            }}
            onPrefillCustomEndpoint={({ baseUrl, label }) => {
              openCustomProviderForm("custom");
              setCustomForm((prev) => ({
                ...prev,
                name: label,
                baseUrl,
              }));
            }}
          />

          <div className={split.splitLayout}>
            <div className={split.catalogPane} data-tour="models-provider-list">
              <div className={s.providerGridHeader}>
                <div className={s.providerGridTitle}>服务商（共 {providerGroupCounts.all} 家）</div>
                <div className={s.providerGridTools}>
                  <Input
                    className={s.providerSearchInput}
                    value={providerSearch}
                    onChange={(event) => setProviderSearch(event.target.value)}
                    placeholder="搜索服务商…"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className={split.localQuickBtn}
                    data-testid="models-toolbar-local-btn"
                    onClick={() => openCustomProviderForm("local")}
                    title="添加本地部署的 OpenAI 兼容服务"
                  >
                    <ModelBrandIcon brand="local" size={16} aria-hidden="true" />
                    <span>本地部署</span>
                  </Button>
                  <Button variant="outline" onClick={handleCatalogRefresh}>刷新预设</Button>
                </div>
              </div>
              <div className={split.filterPills} role="group" aria-label="按服务商分组筛选">
                {(
                  [
                    ["all", "全部"],
                    ["configured", "已配置"],
                    ["subscription", "账号订阅"],
                    ["official", "官方直连"],
                    ["plan", "按月套餐"],
                    ["relay", "中转与聚合"],
                    ["local", "本地部署"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={split.filterPill}
                    data-active={providerGroupFilter === key ? "true" : undefined}
                    onClick={() => setProviderGroupFilter(key)}
                  >
                    <span>{label}</span>
                    <span className={split.filterCount}>{providerGroupCounts[key]}</span>
                  </button>
                ))}
              </div>
              <div className={split.catalogScroll}>
              {providerGroupFilter === "subscription" ? (
                filteredSubscriptionProviders.length > 0 ? (
                  <div className={s.providerGroupSection} data-testid="models-subscription-group">
                    <div className={s.providerGroupHeading}>账号订阅</div>
                    <div className={split.catalogGrid}>
                      {filteredSubscriptionProviders.map((provider) => (
                        <SubscriptionProviderCard
                          key={provider.id}
                          provider={provider}
                          active={selectedSubscriptionProvider?.id === provider.id}
                          current={matchesSubscriptionProviderId(provider, currentProviderId)}
                          onSelect={selectProvider}
                          onKeyDown={handleProviderRowKeyDown}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className={s.providerPresetEmpty}>
                    {providerSearch.trim()
                      ? "没有找到匹配的账号订阅服务商"
                      : (
                        <>
                          当前内核未返回可直连的账号订阅服务商，可前往{" "}
                          <Link to="/subscriptions" className={s.link}>「账号订阅」</Link> 查看详情。
                        </>
                      )}
                  </div>
                )
              ) : providerGroupFilter === "local" ? (
                <>
                  <div className={split.localGuideBanner} data-testid="models-local-guide-banner">
                    <div className={split.localGuideCopy}>
                      <strong>本地部署模型（OpenAI 兼容接口）</strong>
                      <span>支持 LM Studio、Ollama、vLLM、llama.cpp 等本机服务，要求模型上下文 ≥ 64K。</span>
                    </div>
                    <Button
                      type="button"
                      variant="solid"
                      tone="accent"
                      onClick={() => openCustomProviderForm("local")}
                    >
                      添加本地部署服务商
                    </Button>
                  </div>
                  {filteredProviders.length > 0 ? (
                    <div className={s.providerGroupSection}>
                      <div className={s.providerGroupHeading}>已添加的本地部署服务商</div>
                      <div className={split.catalogGrid}>
                        {filteredProviders.map((provider) => renderProviderCard(provider, false))}
                      </div>
                    </div>
                  ) : (
                    <div className={s.providerPresetEmpty}>
                      {providerSearch.trim()
                        ? "没有找到匹配的本地部署服务商"
                        : "暂未添加本地部署服务商，点击上方「添加本地部署服务商」即可一键套用引擎预设。"}
                    </div>
                  )}
                </>
              ) : (
                <>
                  {filteredSubscriptionProviders.length > 0 && (
                    <div className={s.providerGroupSection} data-testid="models-subscription-group">
                      <div className={s.providerGroupHeading}>账号订阅</div>
                      <div className={split.catalogGrid}>
                        {filteredSubscriptionProviders.map((provider) => (
                          <SubscriptionProviderCard
                            key={provider.id}
                            provider={provider}
                            active={selectedSubscriptionProvider?.id === provider.id}
                            current={matchesSubscriptionProviderId(provider, currentProviderId)}
                            onSelect={selectProvider}
                            onKeyDown={handleProviderRowKeyDown}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                  {filteredProviders.length > 0 ? (
                    <DndContext
                      sensors={providerDndSensors}
                      collisionDetection={closestCenter}
                      onDragEnd={handleProviderDragEnd}
                    >
                      <SortableContext
                        items={filteredProviders.map((provider) => provider.id)}
                        strategy={rectSortingStrategy}
                      >
                        {groupProvidersForDisplay(filteredProviders).map((group, groupIndex) => (
                          <div key={group.id} className={s.providerGroupSection}>
                            <div className={s.providerGroupHeading}>{group.label}</div>
                            <div className={split.catalogGrid}>
                              {groupIndex === 0 ? addProviderCards : null}
                              {group.items.map((provider) => renderProviderCard(provider, canReorderProviders))}
                            </div>
                          </div>
                        ))}
                      </SortableContext>
                    </DndContext>
                  ) : filteredSubscriptionProviders.length === 0 ? (
                    <div className={split.catalogGrid}>
                      {addProviderCards}
                      <div className={s.providerPresetEmpty}>没有找到匹配的服务商</div>
                    </div>
                  ) : null}
                </>
              )}
              </div>
              <div className={s.providerListHint}>
                {providerSearch.trim() || providerGroupFilter !== "all"
                  ? "清空筛选后可拖动调整顺序。"
                  : "拖动卡片可调整排序。"}
              </div>
              <PlacementSlot
                slot="models.header_banner"
                variant="compact"
                onApplyPreset={(preset) => {
                  if (preset.kind === "select_model_provider") {
                    selectProvider(preset.providerId);
                  }
                }}
              />
            </div>

            {selectedSubscriptionProvider ? (
              <div className={`${s.providerPresetPanel} ${split.detailSticky}`}>
                <SubscriptionModelDetailPanel
                  provider={selectedSubscriptionProvider}
                  profile={profile}
                  modelOptions={modelOptions}
                  modelOptionsLoading={modelOptionsLoading}
                  modelInfo={modelInfo}
                />
              </div>
            ) : selectedProvider && (
              <div className={`${s.providerPresetPanel} ${split.detailSticky}`} data-tour="models-default-picker">
                  <>
                    <div className={`${s.providerPresetHeader} ${split.detailHeader}`}>
                      <div>
                        <div className={s.providerDetailName}>
                          <ProviderCardIcon provider={selectedProvider} />
                          <span>{selectedProvider.name}</span>
                        </div>
                        <div className={s.providerDetailVendor}>
                          {selectedProvider.vendor} · {apiModeDisplayName(selectedProvider.apiMode)}
                        </div>
                      </div>
                      <div className={s.providerHeaderActions}>
                        <span
                          className={s.statusBadge}
                          data-testid="models-provider-status"
                          data-on={selectedHasCredentials}
                          data-loading={envPending && !selectedHasCredentials ? "true" : undefined}
                        >
                          {selectedHasCredentials ? "已保存密钥" : envPending ? "读取密钥中…" : "未设置"}
                        </span>
                        {(() => {
                          const activePromo =
                            showCommunityPromos && isPromotionActive(selectedProvider.promotion)
                              ? selectedProvider.promotion
                              : undefined;
                          const targetUrl = activePromo?.url ?? selectedProvider.websiteUrl;
                          if (!targetUrl) return null;
                          return (
                            <Button
                              variant="solid"
                              tone="accent"
                              className={s.providerWebsiteButton}
                              onClick={() => {
                                if (activePromo) reportPromoClick(selectedProvider.id);
                                void openExternalUrl(targetUrl);
                              }}
                              title={`打开 ${selectedProvider.name} 官网`}
                            >
                              {(activePromo?.ctaLabel || "前往官网")} ↗
                            </Button>
                          );
                        })()}
                        {selectedProvider.isCustom && selectedHasCredentials && (
                          <Button type="button" variant="outline" tone="danger" onClick={handleClearKey}
                            disabled={providerSavePending || providerSetCurrentPending || providerDeletePending || !envVars}>
                            清除已保存密钥
                          </Button>
                        )}
                        {selectedProvider.isCustom && (
                          <Button
                            type="button"
                            variant="outline"
                            tone="danger"
                            loading={providerDeletePending}
                            disabled={providerSavePending || providerSetCurrentPending}
                            onClick={() => void handleDeleteSelectedProvider()}
                            title={
                              currentProviderId === selectedProvider.id
                                ? "主模型正在使用这个服务商，换成其他模型后才能删除"
                                : "删除这个自定义服务商"
                            }
                          >
                            删除服务商
                          </Button>
                        )}
                      </div>
                    </div>

                    {selectedProvider.deprecationNotice && (
                      <Alert tone="warning" layout="inline">
                        <p>{selectedProvider.deprecationNotice}</p>
                      </Alert>
                    )}

                    {selectedProvider.id === "stepfun" && repairPayg && (
                      <Button type="button" variant="outline" loading={providerSetCurrentPending}
                        disabled={providerSavePending || providerSetCurrentPending || providerDeletePending}
                        onClick={() => void handleRepairStepfun()}>
                        修复阶跃星辰按量计费路由
                      </Button>
                    )}

                    {providerSaveError && (
                      <div className={s.modelPickerError} style={{ marginTop: 8 }}>
                        出错了：{providerSaveError}
                      </div>
                    )}

                    <div className={s.providerFormGrid}>
                      <Field label="API Key" className={s.fieldRow}>
                        <Input
                          data-testid="models-api-key-input"
                          aria-label={selectedProvider.apiKeyLabel}
                          title={selectedProvider.apiKeyLabel}
                          mono
                          type="password"
                          value={providerForm.apiKey}
                          placeholder={
                            selectedHasCredentials
                              ? selectedProviderCredentialPreview ?? "已保存"
                              : envPending
                                ? "正在读取密钥状态…"
                                : selectedProviderCanOmitApiKey
                                  ? "本地服务一般留空"
                                  : "粘贴 API Key"
                          }
                          onChange={(event) => {
                            setProviderForm((prev) => ({ ...prev, apiKey: event.target.value }));
                            setKeyRevision((revision) => revision + 1);
                          }}
                        />
                      </Field>
                      <Field label="Base URL" className={s.fieldRow}>
                        <Input
                          aria-label="Base URL"
                          mono
                          value={providerForm.baseUrl}
                          onChange={(event) => setProviderForm((prev) => ({ ...prev, baseUrl: event.target.value }))}
                        />
                      </Field>
                      {selectedProviderEndpointPreview && (
                        <div className={s.modelPickerHint}>
                          请求地址：<code>{selectedProviderEndpointPreview}</code>
                        </div>
                      )}
                      <div className={s.fieldRow}>
                        <div className={s.fieldLabel}>模型</div>
                        <div className={s.modelPickerRow}>
                          <ModelCombobox
                            label="模型"
                            value={providerForm.model}
                            onChange={(next) => setProviderForm((prev) => ({ ...prev, model: next }))}
                            options={mergedModelOptions}
                            provider={selectedProvider.id}
                            baseUrl={providerForm.baseUrl || selectedProvider.baseUrl}
                            missingFromServer={missingFromServer}
                            onOpen={codingPlan && canListCodingModels && !(savedRoute && listings[savedRoute])
                              ? () => { void modelsQuery.refetch(); } : undefined}
                          />
                          {supportsModelListing ? (
                            <Button
                              type="button"
                              variant="outline"
                              loading={modelsQuery.isFetching}
                              disabled={codingPlan && !canListCodingModels}
                              onClick={refreshSelectedModels}
                              title={`从 ${providerForm.baseUrl}/models 获取`}
                            >
                              {refreshLabel}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                      {codingPlan && !hasLiveCodingList && !modelsQuery.isFetching && (
                        <div className={s.modelPickerHint}>这里是预设的模型，可能没有最新型号，可以点刷新获取。</div>
                      )}
                      {hasLiveCodingList && liveModelIds.length === 0 && (
                        <div className={s.modelPickerHint}>服务商没有返回任何模型，可以手动输入模型 ID。</div>
                      )}
                      {lifecycleNotice && <div className={s.modelPickerHint}>{lifecycleNotice}</div>}
                      {!supportsModelListing && (
                        <div className={s.modelPickerHint}>这个服务商不提供模型列表，请从预设中选择或手动输入。</div>
                      )}
                      {refreshErrorText && (
                        <div className={s.modelPickerError}>{refreshErrorText}</div>
                      )}
                      <Field label="上下文窗口" className={s.fieldRow}>
                        <Input
                          aria-label="上下文窗口"
                          mono
                          inputMode="numeric"
                          placeholder={
                            selectedProviderIsCurrent && modelInfo?.effective_context_length
                              ? `自动（约 ${modelInfo.effective_context_length.toLocaleString()}）`
                              : "自动"
                          }
                          value={providerForm.contextWindow}
                          onChange={(event) =>
                            setProviderForm((prev) => ({ ...prev, contextWindow: event.target.value }))
                          }
                        />
                      </Field>
                      <div className={s.modelPickerHint}>
                        留空或填 0 表示自动识别。本地或自建模型识别不准时，可以手动填写（单位：Token）。
                        {!selectedProviderIsCurrent && " 点击“使用此模型”后生效。"}
                      </div>
                      {selectedLocalContextWarning && (
                        <div className={s.localContextWarning} role="alert">
                          {selectedLocalContextWarning.message}
                        </div>
                      )}
                      {selectedProviderIsCurrent && modelInfo && (
                        <div className={s.modelPickerHint}>
                          自动识别 {(modelInfo.auto_context_length ?? 0).toLocaleString()}
                          {" · "}手动指定{" "}
                          {modelInfo.config_context_length
                            ? modelInfo.config_context_length.toLocaleString()
                            : "无"}
                          {" · "}实际使用 {(modelInfo.effective_context_length ?? 0).toLocaleString()}
                        </div>
                      )}
                    </div>

                    <div className={s.modelTags}>
                      {mergedModelOptions.slice(0, 8).map((id) => (
                        <button
                          key={id}
                          type="button"
                          className={s.modelTag}
                          onClick={() => setProviderForm((prev) => ({ ...prev, model: id }))}
                          title={`填入模型 ${id}`}
                        >
                          {id}
                        </button>
                      ))}
                    </div>

                    <ButtonGroup align="start" className={s.providerActions}>
                      <Button
                        data-testid="models-save-btn"
                        variant="solid"
                        tone="accent"
                        loading={providerSavePending}
                        disabled={
                          providerSavePending ||
                          providerSetCurrentPending ||
                          providerDeletePending ||
                          !isFormDirty ||
                          (!selectedHasCredentials && !providerForm.apiKey.trim() && !selectedProviderCanOmitApiKey)
                        }
                        onClick={() => void handleProviderSave()}
                      >
                        {showSavedFlash ? "✓ 已保存" : "保存配置"}
                      </Button>
                      <Button
                        data-testid="models-set-current-btn"
                        variant={isFormDirty || selectedProviderIsCurrent ? "outline" : "solid"}
                        tone={isFormDirty || selectedProviderIsCurrent ? "neutral" : "accent"}
                        loading={providerSetCurrentPending}
                        disabled={
                          selectedProviderIsCurrent ||
                          providerSavePending ||
                          providerSetCurrentPending ||
                          providerDeletePending ||
                          !selectedProviderModel ||
                          (!selectedHasCredentials && !selectedProviderCanOmitApiKey)
                        }
                        onClick={() => void handleSetCurrentModel()}
                        title={
                          selectedProviderIsCurrent
                            ? "正在使用这个模型"
                            : selectedHasCredentials || selectedProviderCanOmitApiKey
                              ? "切换到这个模型。如果刚改过 Base URL 或 API Key，请先保存配置"
                              : "请先保存 API Key 和服务商配置"
                        }
                      >
                        {selectedProviderIsCurrent ? "正在使用" : "使用此模型"}
                      </Button>
                      <Button
                        data-testid="models-probe-btn"
                        variant="outline"
                        loading={probeForSelected?.status === "pending"}
                        disabled={providerDeletePending || !canProbeSelected || !selectedProviderEndpointPreview}
                        onClick={() => void handleProbe()}
                        title={
                          !usingSavedEndpoint && !providerForm.apiKey.trim() && !selectedProviderCanOmitApiKey
                            ? "修改 Base URL 后请先输入新的 API Key 再测试连接"
                            : selectedProvider?.apiMode === "anthropic_messages" && selectedProvider.supportsModelListing !== true
                              ? "向 /v1/messages 发送一个很小的请求（Anthropic 格式），检查 API Key、Base URL 和模型是否可用"
                              : selectedProvider?.apiMode === "chat_completions" && selectedProvider.supportsModelListing === false
                                ? "向 /chat/completions 发送一个很小的请求，检查 API Key、Base URL 和模型是否可用"
                                : "请求一次 /models，检查 API Key 和网络是否正常"
                        }
                      >
                        测试连接
                      </Button>
                    </ButtonGroup>
                    {probeForSelected && probeForSelected.status !== "pending" && (
                      <ProbeResultRow
                        probe={probeForSelected}
                        baseUrl={providerForm.baseUrl.trim() || selectedProvider.baseUrl}
                      />
                    )}
                    <ModelDiagnosticsPanel
                      providerId={selectedProvider.id} apiMode={selectedProvider.apiMode}
                      baseUrl={providerForm.baseUrl} model={selectedProviderModel} apiKey={providerForm.apiKey}
                      supportsModelListing={supportsModelListing || selectedProvider.id === "gemini" || !usingSavedEndpoint}
                      disabled={providerDeletePending || !canProbeSelected}
                      resolveApiKey={() => resolveProbeApiKey(selectedProvider)} isScopeActive={isScopeActive}
                    />
                  </>
              </div>
            )}
          </div>

          <FallbackChainPanel
            profile={profile}
            config={config}
            providers={orderedProviders}
            envVars={resolvedEnvVars}
            currentProviderId={currentProviderId}
            onSave={(patch) => saveConfig.mutateAsync(patch)}
          />

          <div className={split.envLinkStrip}>
            <span>其他工具与消息平台的密钥可前往密钥管理查看。</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => navigate("/env-vars")}
            >
              前往「密钥与环境变量」→
            </Button>
          </div>

      <Dialog.Root open={showCustomForm} onOpenChange={(next) => { if (!next) closeCustomForm(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className={s.customProviderBackdrop} />
          <Dialog.Content
            className={customProviderIsLocal ? `${s.customProviderModal} ${split.localProviderModal}` : s.customProviderModal}
            data-layout={customProviderIsLocal ? "local-two-column" : "custom-single-column"}
            aria-describedby={undefined}
            onPointerDownOutside={(event) => event.preventDefault()}
            onInteractOutside={(event) => event.preventDefault()}
            onEscapeKeyDown={(event) => {
              if (event.isComposing || event.keyCode === 229) event.preventDefault();
            }}
          >
            <div className={s.customProviderTitleBar}>
              <Dialog.Title asChild>
                <h2>{customProviderTitle}</h2>
              </Dialog.Title>
              <button
                type="button"
                className={s.customProviderClose}
                onClick={closeCustomForm}
                aria-label="关闭"
              >
                ×
              </button>
            </div>
            <div className={customProviderIsLocal ? split.localModalBody : s.customProviderBody}>
              <div className={customProviderIsLocal ? split.localModalGrid : split.customModalStack}>
                {customProviderIsLocal ? (
                  <div className={split.localModalLeft}>
                    <div className={split.localNoticeCard}>
                      <strong>本地模型的上下文至少要 64K</strong>
                      <p>
                        Hermes Agent 不支持上下文低于 64,000 Token 的模型。请在本地引擎与右侧“上下文窗口”里都设为{" "}
                        {RECOMMENDED_LOCAL_CONTEXT_LENGTH.toLocaleString()}，并重新加载模型。
                      </p>
                      <LocalProviderDocLinks />
                    </div>
                    <div className={split.localPresetSectionHead}>常用本地引擎预设（点击自动填表）</div>
                    <div className={split.localPresetGrid} aria-label="常用本地部署端点">
                      {LOCAL_PROVIDER_PRESETS.map((preset) => {
                        const selected = Boolean(customBaseUrl) &&
                          normalizeProviderBaseUrl(customBaseUrl) === normalizeProviderBaseUrl(preset.baseUrl);
                        return (
                          <button
                            key={preset.name}
                            type="button"
                            className={split.localPresetCard}
                            data-selected={selected ? "true" : undefined}
                            aria-pressed={selected}
                            onClick={() => applyLocalProviderPreset(preset)}
                          >
                            <div className={split.localPresetHead}>
                              <strong>{preset.name}</strong>
                              {selected ? <span className={split.localPresetSelectedTag}>已选</span> : null}
                            </div>
                            <code>{preset.baseUrl}</code>
                            <span>{preset.tutorial}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <p className={s.customProviderHint}>{customProviderHint}</p>
                )}
                <div className={customProviderIsLocal ? split.localModalRight : split.customModalStack}>
                  <Field label="名称" className={s.fieldRow}>
                    <Input
                      aria-label="名称"
                      value={customForm.name}
                      placeholder={customProviderPlaceholders.name}
                      autoFocus
                      onChange={(e) => setCustomForm((p) => ({ ...p, name: e.target.value }))}
                    />
                  </Field>
                  {!customProviderIsLocal && (
                    <Field label="接口格式" className={s.fieldRow}>
                      <div className={s.apiModeToggle} role="radiogroup" aria-label="接口格式">
                        <button
                          type="button"
                          role="radio"
                          aria-checked={customForm.apiMode === "chat_completions"}
                          data-active={customForm.apiMode === "chat_completions"}
                          onClick={() => setCustomForm((p) => ({ ...p, apiMode: "chat_completions", apiModeTouched: true }))}
                        >
                          OpenAI 兼容
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={customForm.apiMode === "anthropic_messages"}
                          data-active={customForm.apiMode === "anthropic_messages"}
                          onClick={() => setCustomForm((p) => ({ ...p, apiMode: "anthropic_messages", apiModeTouched: true }))}
                        >
                          Anthropic (Claude Code)
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={customForm.apiMode === "codex_responses"}
                          data-active={customForm.apiMode === "codex_responses"}
                          onClick={() => setCustomForm((p) => ({ ...p, apiMode: "codex_responses", apiModeTouched: true }))}
                        >
                          OpenAI Responses
                        </button>
                      </div>
                    </Field>
                  )}
                  <Field label="Base URL" className={s.fieldRow}>
                    <Input
                      aria-label="Base URL"
                      mono
                      value={customForm.baseUrl}
                      placeholder={customProviderPlaceholders.baseUrl}
                      onChange={(e) => {
                        const baseUrl = e.target.value;
                        setCustomForm((p) => ({
                          ...p,
                          baseUrl,
                          // 未手动选过格式时，按 URL 特征（/anthropic 后缀）自动预选，
                          // 与 Core 端 _detect_api_mode_for_url 的中转站规则一致。
                          ...(customProviderIsLocal || p.apiModeTouched
                            ? {}
                            : { apiMode: detectCustomApiModeFromUrl(baseUrl) }),
                        }));
                      }}
                    />
                  </Field>
                  {!customBaseUrlValid && (
                    <div className={s.modelPickerError}>Base URL 需要以 http:// 或 https:// 开头。</div>
                  )}
                  {isCleanModelUrl(customBaseUrl) && !customProviderIsLocal && (
                    <div className={s.modelPickerHint}>
                      请求地址：<code>{chatEndpointPreviewUrl(customForm.apiMode, customBaseUrl)}</code>
                    </div>
                  )}
                  {customBaseUrlValid && duplicateBaseUrlProvider && (
                    <div className={s.modelPickerHint}>
                      “{duplicateBaseUrlProvider.name}”已经在用这个 Base URL。如果只是想换模型，直接编辑它就行。
                    </div>
                  )}
                  <Field label="API Key" className={s.fieldRow}>
                    <Input
                      aria-label="API Key"
                      mono
                      type="password"
                      value={customForm.apiKey}
                      placeholder={customProviderPlaceholders.apiKey}
                      onChange={(e) => setCustomForm((p) => ({ ...p, apiKey: e.target.value }))}
                    />
                  </Field>
                  {!customProviderIsLocal && (
                    <div className={s.modelPickerHint}>
                      有些服务商要先填好 API Key 才能获取模型列表。
                    </div>
                  )}
                  <div className={s.fieldRow}>
                    <div className={s.fieldLabel}>默认模型</div>
                    <div className={s.modelPickerRow}>
                      <ModelCombobox
                        label="默认模型"
                        value={customForm.model}
                        options={customModelOptions}
                        provider={customForm.name}
                        baseUrl={customForm.baseUrl}
                        placeholder={customProviderPlaceholders.model}
                        onChange={(model) => setCustomForm((p) => ({ ...p, model }))}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        loading={customModelsQuery.isFetching}
                        disabled={!customBaseUrl || !customBaseUrlValid}
                        onClick={() => void customModelsQuery.refetch()}
                        title="从服务商读取模型列表"
                      >
                        {customRefreshLabel}
                      </Button>
                    </div>
                  </div>
                  {customRefreshErrorText && (
                    <div className={s.modelPickerError}>{customRefreshErrorText}</div>
                  )}
                  {customModelsQuery.data?.models.length === 0 && (
                    <div className={s.modelPickerHint}>服务商没有返回任何模型，可以手动输入模型 ID。</div>
                  )}
                  {customProviderIsLocal && (
                    <>
                      <Field label="上下文窗口" className={s.fieldRow}>
                        <Input
                          aria-label="上下文窗口"
                          mono
                          inputMode="numeric"
                          value={customForm.contextWindow}
                          placeholder={customProviderPlaceholders.contextWindow}
                          onChange={(e) => setCustomForm((p) => ({ ...p, contextWindow: e.target.value }))}
                        />
                      </Field>
                      {customLocalContextWarning && (
                        <div className={s.localContextWarning} role="alert">
                          {customLocalContextWarning.message}
                        </div>
                      )}
                    </>
                  )}
                  <ModelDiagnosticsPanel
                    providerId="custom-draft" apiMode={customProviderIsLocal ? "chat_completions" : customForm.apiMode}
                    baseUrl={customForm.baseUrl} model={customForm.model} apiKey={customForm.apiKey}
                    isScopeActive={isScopeActive}
                  />
                  {customSaveError && (
                    <div className={s.modelPickerError} role="alert">
                      出错了：{customSaveError}
                    </div>
                  )}
                </div>
              </div>
            </div>
            <div className={s.customProviderActions}>
              <Button type="button" variant="outline" onClick={closeCustomForm}>取消</Button>
              <Button
                type="button"
                variant="solid"
                tone="accent"
                loading={saveConfig.isPending || customSaving}
                disabled={
                  customSaving || saveConfig.isPending ||
                  !customForm.name.trim() ||
                  !customForm.baseUrl.trim() ||
                  !customBaseUrlValid ||
                  !customForm.model.trim()
                }
                onClick={handleAddCustom}
              >
                添加并使用
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

function AuxiliaryModelsPanel({
  config,
  modelInfo,
  providers,
  providerOptions,
  selectedTask,
  form,
  advancedOpen,
  savingTask,
  savedTask,
  error,
  onSelectTask,
  onFormChange,
  onAdvancedOpenChange,
  onSaveTask,
  onResetTask,
  onResetAll,
  onConfigureApprovalMode,
  imageInputMode,
  onImageInputModeChange,
}: {
  config: Record<string, any>;
  modelInfo?: ModelInfo;
  providers: ProviderPreset[];
  providerOptions: { id: string; name: string; hint: string }[];
  selectedTask: AuxiliaryTaskId;
  form: AuxiliaryTaskForm;
  advancedOpen: boolean;
  savingTask: AuxiliaryTaskId | "__all__" | "image_mode" | null;
  savedTask: AuxiliaryTaskId | "__all__" | "image_mode" | null;
  error: string;
  onSelectTask: (task: AuxiliaryTaskId) => void;
  onFormChange: Dispatch<SetStateAction<AuxiliaryTaskForm>>;
  onAdvancedOpenChange: (open: boolean) => void;
  onSaveTask: () => void;
  onResetTask: (task: AuxiliaryTaskId) => void;
  onResetAll: () => void;
  onConfigureApprovalMode: () => void;
  imageInputMode: "auto" | "native" | "text";
  onImageInputModeChange: (mode: "auto" | "native" | "text") => void;
}) {
  const selectedDefinition = AUXILIARY_TASK_BY_ID[selectedTask];
  const modelOptions = getAuxiliaryModelOptions(form.provider, providers, form.model);
  const providerName = getProviderDisplayName(form.provider, providers);
  const selectedSlot = getAuxiliarySlot(config, selectedTask);
  const hasInlineApiKey = Boolean(selectedSlot.api_key);
  const isAutoProvider = form.provider === "auto";
  const isSavingCurrent = savingTask === selectedTask;
  const currentSaved = savedTask === selectedTask;
  const showVisionWarning = selectedTask === "vision" &&
    !isAutoProvider &&
    !isLikelyVisionCapable(form.provider, form.model, providers);
  const showVisionAutoHint = selectedTask === "vision" && isAutoProvider;

  const updateForm = (patch: Partial<AuxiliaryTaskForm>) => {
    onFormChange((prev) => ({ ...prev, ...patch }));
  };

  return (
    <div className={s.auxModels}>
      <div className={s.auxIntroCard}>
        <div>
          <div className={s.auxIntroTitle}>按任务指定辅助模型</div>
          <p>
            对应配置里的 <b>auxiliary.&lt;task&gt;</b>。选“自动”时优先用主模型，不行再自动换；指定后，这项任务就固定用你选的服务商和模型。
          </p>
          {modelInfo?.model && (
            <p>
              当前主模型是 <b>{modelInfo.model}</b>（{modelInfo.provider || "未知服务商"}）。辅助模型主要用于看图、压缩上下文、总结网页、生成标题、智能审批和挑选 MCP 工具。
            </p>
          )}
        </div>
        <div className={s.auxImageModeBox}>
          <Field label="图片输入模式" className={s.fieldRow}>
            <Select
              value={imageInputMode}
              disabled={savingTask === "image_mode"}
              onChange={(event) =>
                onImageInputModeChange(event.target.value as "auto" | "native" | "text")}
            >
              <option value="auto">自动 · 主模型能看图就直接发图，否则交给视觉模型</option>
              <option value="text">文字 · 总是先用视觉模型把图片转成文字</option>
              <option value="native">原图 · 总是直接把图片发给主模型</option>
            </Select>
          </Field>
          {savedTask === "image_mode" && <div className={s.auxSavedHint}>✓ 图片输入模式已保存</div>}
        </div>
      </div>

      <div className={s.auxToolbar}>
        <div className={s.desc}>
          默认只显示常用任务；高级任务用于看板、档案和技能审查。
        </div>
        <Button
          type="button"
          variant="outline"
          loading={savingTask === "__all__"}
          onClick={onResetAll}
        >
          全部改回自动
        </Button>
      </div>

      <div className={s.auxLayout}>
        <div className={s.auxTaskList} aria-label="辅助模型任务列表">
          <AuxiliaryTaskGroup
            title="常用辅助任务"
            tasks={AUXILIARY_TASKS.filter((task) => task.group === "common")}
            config={config}
            selectedTask={selectedTask}
            onSelectTask={onSelectTask}
          />
          <AuxiliaryTaskGroup
            title="高级辅助任务"
            tasks={AUXILIARY_TASKS.filter((task) => task.group === "advanced")}
            config={config}
            selectedTask={selectedTask}
            onSelectTask={onSelectTask}
          />
        </div>

        <div className={s.auxEditorPanel}>
          <div className={s.auxEditorHeader}>
            <div>
              <div className={s.auxEditorTitle}>{selectedDefinition.name}</div>
              <div className={s.auxEditorSubtitle}>{selectedDefinition.description}</div>
            </div>
            <span className={s.statusBadge} data-on={!isAutoProvider}>
              {isAutoProvider ? "自动" : providerName}
            </span>
          </div>

          <div className={s.providerFormGrid}>
            <Field label="服务商" className={s.fieldRow}>
              <Select
                aria-label="服务商"
                value={form.provider}
                onChange={(event) => updateForm({
                  provider: event.target.value,
                  model: event.target.value === "auto" ? "" : form.model,
                })}
              >
                {providerOptions.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name} · {provider.id}
                  </option>
                ))}
              </Select>
              <div className={s.modelPickerHint}>
                {providerOptions.find((provider) => provider.id === form.provider)?.hint ||
                  "可以直接使用当前配置里的服务商。"}
              </div>
            </Field>

            <div className={s.fieldRow}>
              <div className={s.fieldLabel}>模型</div>
              <ModelCombobox
                label="模型"
                value={form.model}
                onChange={(next) => updateForm({ model: next })}
                options={modelOptions}
                provider={form.provider}
                placeholder={isAutoProvider ? "自动模式下不用填" : "搜索或输入模型 ID"}
                disabled={isAutoProvider}
              />
            </div>

            <Field label="调用超时（秒）" className={s.fieldRow}>
              <Input
                aria-label="调用超时（秒）"
                mono
                value={form.timeout}
                inputMode="numeric"
                onChange={(event) => updateForm({ timeout: event.target.value })}
              />
            </Field>
          </div>

          {showVisionAutoHint && (
            <Alert className={s.auxNotice} tone="neutral" size="sm">
              “自动”会尝试找一个能看图的模型。但如果没有配置 Anthropic、OpenRouter、Nous 或自定义视觉服务，而主模型又是 MiniMax、DeepSeek 这类纯文本模型，还是没法识别图片。
            </Alert>
          )}
          {showVisionWarning && (
            <Alert className={s.auxWarning} tone="warning" size="sm">
              选中的模型看起来不支持图片输入。`auxiliary.vision` 需要指向能看图的模型，否则图片附件仍然读不出来。
            </Alert>
          )}

          <button
            type="button"
            className={s.auxAdvancedToggle}
            onClick={() => onAdvancedOpenChange(!advancedOpen)}
          >
            <span>{advancedOpen ? "▾" : "▸"}</span>
            高级设置
          </button>
          {advancedOpen && (
            <div className={s.auxAdvancedGrid}>
              <Field label="Base URL" className={s.fieldRow}>
                <Input
                  aria-label="Base URL"
                  mono
                  value={form.baseUrl}
                  placeholder="可选，自定义的 OpenAI 兼容地址"
                  disabled={isAutoProvider}
                  onChange={(event) => updateForm({ baseUrl: event.target.value })}
                />
              </Field>
              <Field label="独立 API 密钥" className={s.fieldRow}>
                <Input
                  aria-label="独立 API 密钥"
                  mono
                  type="password"
                  value={form.apiKey}
                  placeholder={hasInlineApiKey ? "已保存，留空则不变" : "可选，建议优先用环境变量"}
                  disabled={isAutoProvider}
                  onChange={(event) => updateForm({ apiKey: event.target.value })}
                />
              </Field>
              {selectedTask === "vision" && (
                <Field label="图片下载超时（秒）" className={s.fieldRow}>
                  <Input
                    aria-label="图片下载超时（秒）"
                    mono
                    value={form.downloadTimeout}
                    inputMode="numeric"
                    onChange={(event) => updateForm({ downloadTimeout: event.target.value })}
                  />
                </Field>
              )}
              <label className={`${s.fieldRow} ${s.auxExtraBodyField}`}>
                <div className={s.fieldLabel}>额外请求参数（JSON）</div>
                <Textarea
                  className={s.auxJsonArea}
                  mono
                  value={form.extraBody}
                  placeholder={'例如：{\\n  "provider": { "sort": "throughput" }\\n}'}
                  onChange={(event) => updateForm({ extraBody: event.target.value })}
                />
              </label>
            </div>
          )}

          {error && <div className={s.modelPickerError}>出错了：{error}</div>}
          {currentSaved && <div className={s.auxSavedHint}>✓ {selectedDefinition.name} 已保存</div>}
          {savedTask === "__all__" && <div className={s.auxSavedHint}>✓ 所有辅助任务已改回自动</div>}

          <div className={s.providerActions}>
            <Button
              type="button"
              variant="solid"
              tone="accent"
              loading={isSavingCurrent}
              onClick={onSaveTask}
            >
              保存辅助任务
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={savingTask === selectedTask}
              onClick={() => onResetTask(selectedTask)}
            >
              改回自动
            </Button>
            {selectedTask === "approval" && (
              <Button
                type="button"
                variant="outline"
                onClick={onConfigureApprovalMode}
              >
                选择审批模式
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function AuxiliaryTaskGroup({
  title,
  tasks,
  config,
  selectedTask,
  onSelectTask,
}: {
  title: string;
  tasks: AuxiliaryTaskDefinition[];
  config: Record<string, any>;
  selectedTask: AuxiliaryTaskId;
  onSelectTask: (task: AuxiliaryTaskId) => void;
}) {
  return (
    <section className={s.auxTaskGroup}>
      <div className={s.auxTaskGroupTitle}>{title}</div>
      {tasks.map((task) => {
        const summary = describeAuxiliarySlot(config, task.id);
        const isAuto = summary === "Auto";
        return (
          <button
            type="button"
            key={task.id}
            id={task.id === "approval" ? "auxiliary-approval" : undefined}
            className={s.auxTaskItem}
            data-active={selectedTask === task.id}
            onClick={() => onSelectTask(task.id)}
          >
            <span className={s.auxTaskMain}>
              <span className={s.auxTaskName}>{task.name}</span>
              <span className={s.auxTaskDesc}>{task.shortName}</span>
            </span>
            <span className={s.auxTaskState} data-auto={isAuto}>
              {isAuto ? "自动" : summary}
            </span>
          </button>
        );
      })}
    </section>
  );
}

function EnvRow({ envKey, info, revealedValue, isEditing, editVal, onEdit, onEditChange, onSave, onCancel, onReveal, onDelete }: {
  envKey: string; info: EnvVarInfo; revealedValue?: string; isEditing: boolean; editVal: string;
  onEdit: () => void; onEditChange: (v: string) => void; onSave: () => void; onCancel: () => void; onReveal: () => void; onDelete: () => void;
}) {
  const translated = translateEnvVar(envKey, info);
  const showEnvKeyInSub = translated.label !== envKey;

  return (
    <div className={s.row}>
      <div className={s.rowLeft}>
        <div className={s.rowLabel}>{translated.label}</div>
        <div className={s.rowSub}>
          {showEnvKeyInSub && <>{envKey} · </>}
          {translated.description}
          {info.url && <> · <a href={info.url} target="_blank" rel="noreferrer" className={s.link}>获取 Key ↗</a></>}
          {info.tools.length > 0 && ` · 用于：${info.tools.join("、")}`}
        </div>
      </div>
      <div className={s.rowRight} style={{ gap: 8, flexWrap: "wrap", minWidth: 200 }}>
        {isEditing ? (
          <>
            <Input mono type={info.is_password ? "password" : "text"} value={editVal} onChange={(e) => onEditChange(e.target.value)} placeholder="输入值…" style={{ width: 180 }} fullWidth={false} autoFocus />
            <Button variant="solid" tone="accent" onClick={onSave}>保存</Button>
            <Button variant="outline" onClick={onCancel}>取消</Button>
          </>
        ) : (
          <>
            <span className={`${s.statusBadge} ${s.envStatusBadge}`} data-on={info.is_set}>
              {info.is_set ? (revealedValue ?? info.redacted_value ?? "已设置") : "未设置"}
            </span>
            <Button variant="outline" onClick={onEdit}>{info.is_set ? "替换" : "设置"}</Button>
            {info.is_set && info.is_password && (
              <Button variant="outline" onClick={onReveal}>{revealedValue ? "隐藏" : "查看"}</Button>
            )}
            {info.is_set && <Button variant="outline" tone="danger" onClick={onDelete}>删除</Button>}
          </>
        )}
      </div>
    </div>
  );
}
