import { freeSelectionProblem } from "@/lib/opencode-free-selection";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Dialog, LoadingState } from "@hermes/shared-ui";
import {
  AiSkillsIcon,
  ChatSearchIcon,
  ChatStarIcon,
  CtrlArrowRightIcon,
  CtrlCheckIcon,
  CtrlChevronDownIcon,
  CtrlChevronUpIcon,
  CtrlCloseIcon,
  DocTreeIcon,
  ImResetIcon,
  ModelBrandIcon,
  resolveModelBrand,
  SysWarnIcon,
} from "@hermes/icons";
import type { GatewayModelProvider, ModelOptionsResult } from "@hermes/protocol";
import {
  getProviderEntry,
  configuredProviderBaseUrl,
  BUILTIN_PROVIDER_CATALOG,
  TOP5_PROVIDER_IDS,
  desktopRuntimeProvider,
  type ProviderCatalogModel,
  type ProviderPreset,
} from "@/lib/provider-catalog";
import {
  modelUsageKey,
  rankRecentModels,
  readModelUsageLog,
  subscribeModelUsage,
  type ModelUsageEntry,
} from "@/lib/model-usage-log";
import { toggleFavoriteModel, useFavoriteModels } from "@/lib/favorite-models";
import { detectHostOS } from "@/lib/runtime";
import { expandSearchQuery } from "@/lib/model-search-aliases";
import { getProviderIconUrl } from "@/lib/provider-icons";
import { providerIconBrand } from "@/components/brand/brand-icons";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useConfig } from "@/hooks/use-config";
import { backendScopeKey, MODEL_OPTIONS_FALLBACK_TTL_MS } from "@/lib/model-options-cache";
import { isMissingFromListing, providerListingRoute, useProviderListings } from "@/lib/provider-listings";
import { useOAuthProviders } from "@/hooks/use-oauth-providers";
import { Link } from "react-router-dom";
import { useMoaConfig, useMoaSource } from "@/hooks/use-moa-config";
import { conflictsWithLegacy } from "@/lib/moa-config-source";
import { formatMoaPresetLabel, isMoaProvider, MOA_PROVIDER_SLUG } from "@/lib/moa-display";
import { useOptionalConfirm } from "@/lib/use-confirm";
import type { ComposerModelPickerProps, ComposerModelSelection, ComposerReasoningPickerProps } from "./composer-types";
import { ModelPickerReasoningBar, resolveModelReasoningSupport } from "./goose-composer-reasoning";
import {
  buildProviderFilterOptions,
  CAPABILITIES,
  candidateMatchesProvider,
  capabilityChips,
  formatUsageMeta,
  MODEL_PICKER_MAX_AUTO_REFRESH,
  type CapabilityKey,
} from "./model-picker-helpers";
import {
  ModelPickerFallbackWarnings,
  ModelPickerProviderFilters,
} from "./model-picker-controls";
import s from "./goose-composer.module.css";

// ─────────────────────────────────────────────────────────────────────────────
// Public helpers (kept stable so the composer doesn't break)
// ─────────────────────────────────────────────────────────────────────────────

export function providerLabel(provider: GatewayModelProvider): string {
  return provider.name || provider.slug;
}

export function providerMatches(provider: GatewayModelProvider, query: string): boolean {
  if (!query) return true;
  const haystack = [
    provider.slug,
    provider.name,
    ...(provider.models ?? []),
  ].join(" ").toLowerCase();
  return haystack.includes(query);
}

export function modelMatches(model: string, query: string): boolean {
  return !query || model.toLowerCase().includes(query);
}

const sessionModelLabels = {
  loading: "正在读取这个对话的模型…",
  failed: "读取对话模型失败",
  confirming: "正在确认这个对话的模型…",
  unknown: "无法确认模型",
  unrecorded: "这个对话没有记录模型",
};

export function modelButtonText(
  picker: ComposerModelPickerProps | undefined,
  options: ModelOptionsResult | null,
): string {
  if (picker?.sessionModelStatus) return sessionModelLabels[picker.sessionModelStatus];
  const model = picker?.selected?.model || options?.model;
  const provider = picker?.selected ? picker.selected.provider : options?.provider;
  if (isMoaProvider(provider) && model) {
    return formatMoaPresetLabel(model);
  }
  return model || picker?.label || "选择模型";
}

// ─────────────────────────────────────────────────────────────────────────────
// Candidate model
// ─────────────────────────────────────────────────────────────────────────────

interface Candidate {
  key: string;
  catalogId: string;
  providerSlug: string;
  providerName: string;
  vendor: string;
  model: string;
  baseUrl?: string;
  apiKeyLabel?: string;
  iconKey?: string;
  iconUrl?: string;
  configured: boolean;
  caps: ProviderCatalogModel | null;
  unlistedCurrent?: boolean;
  routeConflict?: boolean;
  routeKey?: string;
  active?: boolean;
  warning?: string;
}

type GroupKey = "favorite" | "recent" | "configured" | "moa";

const GROUP_LABELS: Record<GroupKey, { name: string; subtitle: string }> = {
  favorite: { name: "收藏", subtitle: "点模型右侧的星标添加或取消" },
  recent: { name: "最近", subtitle: "最近 7 天用过的模型" },
  configured: { name: "已配置", subtitle: "已配置服务商的模型" },
  moa: { name: "MoA", subtitle: "多模型协作预设" },
};

const MAX_MODELS_PER_PROVIDER = 5;

// 虚拟 provider：MoA 预设以 `moa` provider 的模型形式出现在 model.options
// 里。对齐官方桌面端（model-menu-panel），它们不混入常规分桶，而是拆成
// 独立的「MoA 预设」组；选中即持久切换（"<preset> --provider moa"）。
export { MOA_PROVIDER_SLUG };

// Map of catalog id → preset for fast lookup.
const CATALOG_BY_ID = new Map<string, ProviderPreset>(
  BUILTIN_PROVIDER_CATALOG.providers.map((p) => [p.id, p]),
);

// Fallback capability index by modelId across all built-in catalogs so OAuth /
// custom providers (e.g. google-ai-ultra) show accurate capability badges
// without aliasing their slug into an API-key preset's model list.
const CATALOG_MODEL_BY_ID = new Map<string, ProviderCatalogModel>();
for (const preset of BUILTIN_PROVIDER_CATALOG.providers) {
  for (const model of preset.models) {
    const normalized = model.id.trim().toLowerCase();
    if (normalized && !CATALOG_MODEL_BY_ID.has(normalized)) {
      CATALOG_MODEL_BY_ID.set(normalized, model);
    }
  }
}

// Backend slug doesn't always match catalog id (kimi-for-coding / kimi-coding,
// volcengine-ark / ark, etc.). Best-effort alias map. Unknown slugs fall back
// to the gateway-provided name and an empty capability set.
const SLUG_ALIASES: Record<string, string> = {
  "kimi-coding": "kimi-for-coding",
  "kimi-coding-cn": "kimi-for-coding",
  ark: "volcengine-ark",
  qianfan: "baidu-qianfan",
  hunyuan: "tencent-hunyuan",
};

function findCatalog(slug: string): ProviderPreset | undefined {
  const normalizedSlug = slug.trim().toLowerCase();
  const catalogSlug = normalizedSlug.startsWith("custom:")
    ? normalizedSlug.slice("custom:".length)
    : normalizedSlug;
  return CATALOG_BY_ID.get(catalogSlug)
    ?? CATALOG_BY_ID.get(SLUG_ALIASES[catalogSlug] ?? "");
}

function mergeModelIds(...lists: Array<readonly string[] | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const id of list ?? []) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function findModelCaps(preset: ProviderPreset | undefined, modelId: string): ProviderCatalogModel | null {
  const fromPreset = preset?.models.find((m) => m.id === modelId);
  if (fromPreset) return fromPreset;
  const normalized = modelId.trim().toLowerCase();
  const direct = CATALOG_MODEL_BY_ID.get(normalized);
  if (direct) return direct;
  const slashIdx = normalized.lastIndexOf("/");
  if (slashIdx >= 0) {
    return CATALOG_MODEL_BY_ID.get(normalized.slice(slashIdx + 1)) ?? null;
  }
  return null;
}

function resolveModelCaps(
  provider: GatewayModelProvider,
  preset: ProviderPreset | undefined,
  modelId: string,
): ProviderCatalogModel | null {
  const fallback = findModelCaps(preset, modelId);
  const metadata = provider.capabilities?.[modelId];
  if (!metadata) return fallback;

  const hasModelsDevMetadata = metadata.supports_tools !== undefined
    || metadata.supports_vision !== undefined
    || metadata.supports_pdf !== undefined
    || metadata.supports_audio !== undefined
    || metadata.supports_video !== undefined
    || metadata.supports_reasoning !== undefined
    || metadata.supports_reasoning_control !== undefined
    || metadata.open_weights !== undefined
    || metadata.context_window !== undefined;
  if (!hasModelsDevMetadata) return fallback;

  return {
    id: modelId,
    label: fallback?.label,
    contextWindow: metadata.context_window ?? fallback?.contextWindow,
    supportsVision: metadata.supports_vision ?? fallback?.supportsVision,
    supportsPdf: metadata.supports_pdf ?? fallback?.supportsPdf,
    supportsAudio: metadata.supports_audio ?? fallback?.supportsAudio,
    supportsVideo: metadata.supports_video ?? fallback?.supportsVideo,
    supportsTools: metadata.supports_tools ?? fallback?.supportsTools,
    supportsReasoning: metadata.supports_reasoning
      ?? metadata.reasoning
      ?? fallback?.supportsReasoning,
    supportsReasoningControl: metadata.supports_reasoning_control
      ?? fallback?.supportsReasoningControl,
    openWeights: metadata.open_weights ?? fallback?.openWeights,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function pickerProviderSlug(provider: GatewayModelProvider): string {
  return provider.slug === "stepfun" && (provider.is_user_defined || provider.source === "user-config")
    ? desktopRuntimeProvider("stepfun")
    : provider.slug;
}

/** A display hint only. Switching uses the provider slug and model. */
export function modelPickerHost(candidate: Candidate, config?: Record<string, unknown>): string {
  if (candidate.routeConflict || !config) return "";
  const saved = getProviderEntry(config, candidate.providerSlug === "stepfun" ? "stepfun-step-plan" : candidate.providerSlug);
  const url = configuredProviderBaseUrl(saved) || candidate.baseUrl;
  return url && URL.canParse(url) ? new URL(url).host : "";
}

export function buildCandidates(
  modelOptions: ModelOptionsResult | null,
  usageEntries: ModelUsageEntry[],
  selected?: ComposerModelSelection | null,
) {
  const all: Candidate[] = [];
  const moa: Candidate[] = [];
  const unavailable: GatewayModelProvider[] = [];
  const seenKeys = new Set<string>();
  const currentModel = selected?.model ?? modelOptions?.model;
  const currentProvider = selected ? selected.provider : modelOptions?.provider;
  const recentUsage = rankRecentModels(usageEntries, { limit: usageEntries.length });
  const providers = [...(modelOptions?.providers ?? [])];
  const currentRoute = providers.find(p => pickerProviderSlug(p) === currentProvider)
    ?? (currentProvider && currentProvider === modelOptions?.provider ? providers.find(p => p.is_current) : undefined);
  if (currentProvider && currentProvider !== "nous" && currentModel && !currentRoute
    && !freeSelectionProblem(currentProvider, currentModel, modelOptions)) {
    providers.push({ slug: currentProvider, is_current: true, authenticated: true });
  }

  const slugs = new Set<string>();
  const conflicting = new Set<string>();
  for (const provider of providers) {
    const slug = pickerProviderSlug(provider);
    if (slugs.has(slug) || provider.route_conflict) conflicting.add(slug);
    slugs.add(slug);
  }

  // model.options 默认只返回已经完成鉴权的供应商。兼容旧版 Core 时，
  // 没有 authenticated 字段但返回了模型的供应商仍视为可用；显式 false
  // 则必须排除，不能再把内置目录补成「去配置」占位卡片。
  for (const [index, provider] of providers.entries()) {
    // MoA 预设走独立分组，不进常规分桶（对齐官方桌面端把 moa 行从
    // pickerProviders 里拆出的做法）。
    if (provider.slug.toLowerCase() === MOA_PROVIDER_SLUG) {
      for (const presetName of provider.models ?? []) {
        if (!presetName) continue;
        moa.push({
          key: `${MOA_PROVIDER_SLUG}:${presetName}`,
          catalogId: MOA_PROVIDER_SLUG,
          providerSlug: MOA_PROVIDER_SLUG,
          providerName: providerLabel(provider) || "Mixture of Agents",
          vendor: "MoA",
          model: presetName,
          configured: true,
          caps: null,
        });
      }
      continue;
    }
    // cn.19 lists the CLI subscription and the Desktop PAYG entry separately.
    const slug = pickerProviderSlug(provider);
    const cliStepPlan = slug === "stepfun";
    const preset = findCatalog(cliStepPlan ? "stepfun-step-plan" : slug);
    const extras = asRecord(provider);
    const advertised = new Set((provider.models ?? []).filter(Boolean));
    const activeModel = (provider === currentRoute || slug === currentProvider) ? currentModel : undefined;
    if (extras.authenticated === false || (!activeModel && !advertised.size && extras.authenticated !== true)) continue;
    const routeConflict = conflicting.has(slug);
    const routeKey = routeConflict ? JSON.stringify([slug, index]) : slug;
    const keyEnv = typeof extras.key_env === "string" ? extras.key_env : undefined;
    const warning = typeof extras.warning === "string" ? extras.warning : undefined;
    if (!advertised.size && !routeConflict) unavailable.push(provider);
    const recent = recentUsage.filter(e => e.provider === slug && advertised.has(e.model));
    const models = mergeModelIds(
      activeModel ? [activeModel] : [],
      recent.map(e => e.model),
      advertised.size ? [...advertised] : preset?.models.map(m => m.id),
    );
    for (const modelId of models) {
      if (freeSelectionProblem(slug, modelId, modelOptions)) continue;
      // Portal availability follows the signed-in account, including an empty catalog.
      if (provider.slug === "nous" && !advertised.has(modelId)) continue;
      const key = `${routeKey}:${modelId}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      all.push({
        key,
        routeKey,
        routeConflict,
        active: modelId === activeModel && (!routeConflict || (provider.route_conflict === true && provider.is_current === true)),
        catalogId: preset?.id ?? provider.slug,
        providerSlug: slug,
        providerName: cliStepPlan ? "StepFun Step Plan（命令行）" : preset?.name ?? providerLabel(provider),
        vendor: preset?.vendor ?? "",
        model: modelId,
        baseUrl: typeof provider.api_url === "string" ? provider.api_url : preset?.baseUrl,
        apiKeyLabel: cliStepPlan ? "STEPFUN_API_KEY" : preset?.apiKeyLabel ?? keyEnv,
        iconKey: preset?.icon,
        iconUrl: getProviderIconUrl(preset?.icon),
        configured: true,
        unlistedCurrent: modelId === activeModel && advertised.size > 0 && !advertised.has(modelId),
        caps: resolveModelCaps(provider, preset, modelId),
        warning,
      });
    }
  }

  const unavailableSlugs = new Set(unavailable.map(pickerProviderSlug));
  const listedByKey = new Map(all.filter(c => !c.unlistedCurrent && !unavailableSlugs.has(c.providerSlug)).map(c => [c.key, c]));
  const recent = recentUsage.flatMap(e => listedByKey.get(e.key) ?? []).slice(0, 3);

  const topSet = new Set<string>(TOP5_PROVIDER_IDS);
  const configured: Candidate[] = all
    .filter((c) => c.configured)
    .sort((a, b) => {
      const aTop = topSet.has(a.catalogId) ? 0 : 1;
      const bTop = topSet.has(b.catalogId) ? 0 : 1;
      if (aTop !== bTop) return aTop - bTop;
      return a.providerName.localeCompare(b.providerName, "zh-Hans-CN");
    });

  return { all, recent, configured, moa, unavailable, conflicting };
}

// Only the default presentation is limited. Search and capability filters use the entire inventory.
export function groupPickerRows(candidates: Candidate[], expanded: ReadonlySet<string>, filtering: boolean) {
  const byRoute = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const route = candidate.routeKey ?? candidate.providerSlug;
    const rows = byRoute.get(route);
    if (rows) rows.push(candidate);
    else byRoute.set(route, [candidate]);
  }
  return Array.from(byRoute, ([slug, models]) => ({
    slug,
    total: models.length,
    rows: filtering || expanded.has(slug) ? models : models.slice(0, MAX_MODELS_PER_PROVIDER),
  }));
}

/** 收藏里现在能用的模型，按收藏的先后排。重名冲突的服务商分不清是哪一个，不算。 */
export function favoriteCandidates(candidates: Candidate[], favorites: readonly string[]): Candidate[] {
  const byKey = new Map(candidates.filter((c) => !c.routeConflict).map((c) => [modelUsageKey(c.providerSlug, c.model), c]));
  return favorites.flatMap((key) => byKey.get(key) ?? []);
}

function candidateMatchesQuery(c: Candidate, expandedQuery: string): boolean {
  if (!expandedQuery) return true;
  const capabilityTerms = capabilityChips(c.caps).map((chip) => chip.label);
  const haystack = [
    c.model,
    c.providerName,
    c.vendor,
    c.providerSlug,
    c.apiKeyLabel,
    ...capabilityTerms,
    c.caps?.supportsTools ? "工具调用" : "",
    c.caps?.supportsReasoning ? "深度推理" : "",
    c.caps?.supportsVision ? "视觉" : "",
    c.caps?.supportsAudio ? "音频理解" : "",
    c.caps?.supportsVideo ? "视频理解" : "",
    c.caps?.supportsPdf ? "可读取 PDF PDF 文档理解" : "",
    c.caps?.supportsReasoningControl ? "可调推理" : "",
    c.caps?.openWeights ? "开源 开放权重" : "",
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  // Expanded query is space-separated alternatives (raw + CN-alias
  // expansions). Match if ANY token hits — so typing "千问" finds qwen
  // models without forcing the user to know the English slug.
  const tokens = expandedQuery.split(/\s+/).filter(Boolean);
  return tokens.some((token) => haystack.includes(token));
}

function candidateMatchesCaps(c: Candidate, activeCaps: Set<CapabilityKey>): boolean {
  if (activeCaps.size === 0) return true;
  for (const key of activeCaps) {
    const cap = CAPABILITIES.find((x) => x.key === key);
    if (cap && !cap.match(c.caps)) return false;
  }
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// View components
// ─────────────────────────────────────────────────────────────────────────────

interface ModelPickerViewProps {
  sessionModelStatus?: ComposerModelPickerProps["sessionModelStatus"];
  onRetrySessionModel?: () => void;
  modelSearch: string;
  onSearchChange: (value: string) => void;
  loading: boolean;
  refreshing?: boolean;
  onRefreshModels?: (options?: { silent?: boolean }) => void;
  error: string;
  failedProvider?: string;
  modelOptions: ModelOptionsResult | null;
  /** Caller's currently-selected model (typically session-scoped). Used to
   * mark the "当前" badge inside the picker. Falls back to modelOptions
   * (gateway-level active model) when not provided. */
  selected?: ComposerModelSelection | null;
  switchingModel: boolean;
  onSelectModel: (selection: ComposerModelSelection) => void;
  /** ⌘↵ variant — set this model AND make it the global default. Picker
   * fires this when meta/ctrl is held during click; falls back to
   * onSelectModel when unset. */
  onSelectAndSetDefault?: (selection: ComposerModelSelection) => void;
  /** Legacy callback kept for callers compiled against the previous picker API.
   * The picker now renders configured providers only. */
  onConfigureProvider?: (providerId: string) => void;
  reasoningPicker?: ComposerReasoningPickerProps;
}

interface ModelPickerPanelProps extends ModelPickerViewProps {
  onClose: () => void;
}

interface ModelPickerBodyProps extends ModelPickerViewProps {
  searchInputRef?: RefObject<HTMLInputElement | null>;
  closeControl?: ReactNode;
  onClose?: () => void;
}

function ModelPickerBody({
  sessionModelStatus,
  onRetrySessionModel,
  modelSearch,
  onSearchChange,
  loading,
  refreshing = false,
  onRefreshModels,
  error,
  failedProvider,
  modelOptions,
  selected,
  switchingModel,
  onConfigureProvider,
  onSelectModel,
  onSelectAndSetDefault,
  reasoningPicker,
  searchInputRef,
  closeControl,
  onClose,
}: ModelPickerBodyProps) {
  const hasMoa = Boolean(
    isMoaProvider(selected ? selected.provider : modelOptions?.provider) ||
      modelOptions?.providers.some(provider => provider.slug === MOA_PROVIDER_SLUG),
  );
  const source = useMoaSource(hasMoa);
  const effective = useMoaConfig(hasMoa);
  const legacy = conflictsWithLegacy(source.data, effective.data);
  const confirmApi = useOptionalConfirm();
  const listings = useProviderListings();
  const profile = useActiveProfileName();
  const hasListings = Object.keys(listings).length > 0;
  const { data: config } = useConfig();
  const backend = backendScopeKey();
  const defaultModelModifier = detectHostOS() === "macos" ? "⌘" : "Ctrl";
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState<string>();
  const [usageEntries, setUsageEntries] = useState<ModelUsageEntry[]>(() => {
    if (typeof window === "undefined") return [];
    return readModelUsageLog();
  });
  const [activeGroup, setActiveGroup] = useState<"all" | GroupKey>("all");
  const [activeProvider, setActiveProvider] = useState<string | null>(null);
  const [activeCaps, setActiveCaps] = useState<Set<CapabilityKey>>(new Set());
  const [autoRefreshAttempts, setAutoRefreshAttempts] = useState(0);

  const [expandedProviders, setExpandedProviders] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (typeof window === "undefined") return;
    return subscribeModelUsage(() => setUsageEntries(readModelUsageLog()));
  }, []);

  const buckets = useMemo(
    () => buildCandidates(modelOptions, usageEntries, selected),
    [modelOptions, usageEntries, selected],
  );

  const favoriteKeys = useFavoriteModels();
  const favorites = useMemo(
    () => favoriteCandidates([...buckets.all, ...buckets.moa], favoriteKeys),
    [buckets, favoriteKeys],
  );

  const query = expandSearchQuery(modelSearch);
  const usageByKey = useMemo(() => {
    const map = new Map<string, ModelUsageEntry>();
    for (const e of usageEntries) map.set(e.key, e);
    return map;
  }, [usageEntries]);

  const currentSelection = useMemo(() => {
    const model = selected?.model ?? modelOptions?.model;
    const provider = selected ? selected.provider : modelOptions?.provider;
    if (!model) return null;
    const candidates = [...buckets.all, ...buckets.moa];
    const candidate = provider
      ? candidates.find((item) => item.key === `${provider}:${model}`)
      : selected ? undefined : candidates.find((item) => item.model === model);
    return {
      key: candidate?.key ?? `${provider ?? ""}:${model}`,
      model,
      provider: candidate?.providerName ?? provider ?? "",
    };
  }, [buckets, selected, modelOptions]);

  const freeProblem = freeSelectionProblem(selected ? selected.provider : modelOptions?.provider, currentSelection?.model, modelOptions);
  const portalSelectionUnavailable = (selected ? selected.provider : modelOptions?.provider) === "nous"
    && currentSelection !== null && modelOptions !== null
    && !buckets.configured.some(candidate => candidate.providerSlug === "nous" && candidate.model === currentSelection.model);
  const { data: oauthProviders } = useOAuthProviders(portalSelectionUnavailable);
  const portalStatus = oauthProviders?.find(provider => provider.id === "nous")?.status;
  const portalSignedOut = portalSelectionUnavailable && portalStatus?.logged_in === false && !portalStatus.error;

  const warnings = useMemo(() => {
    const unique = new Set<string>();
    for (const candidate of buckets.all) {
      if (candidate.warning?.trim()) unique.add(candidate.warning.trim());
    }
    return [...unique];
  }, [buckets.all]);

  const currentProviderSlug = selected ? selected.provider : modelOptions?.provider;
  const providerFilterOptions = useMemo(
    () => buildProviderFilterOptions(buckets.all, currentProviderSlug),
    [buckets.all, currentProviderSlug],
  );
  const effectiveActiveProvider = useMemo(() => {
    if (!activeProvider || providerFilterOptions.length < 2) return null;
    return providerFilterOptions.some((item) => item.slug === activeProvider) ? activeProvider : null;
  }, [activeProvider, providerFilterOptions]);

  const autoRefreshExhausted = autoRefreshAttempts >= MODEL_PICKER_MAX_AUTO_REFRESH;
  useEffect(() => {
    if (warnings.length === 0) {
      if (autoRefreshAttempts !== 0) setAutoRefreshAttempts(0);
      return;
    }
    if (!onRefreshModels || loading || refreshing || autoRefreshExhausted) return;
    const timer = window.setTimeout(() => {
      setAutoRefreshAttempts((count) => count + 1);
      onRefreshModels({ silent: true });
    }, MODEL_OPTIONS_FALLBACK_TTL_MS);
    return () => window.clearTimeout(timer);
  }, [autoRefreshAttempts, autoRefreshExhausted, loading, onRefreshModels, refreshing, warnings.length]);

  const filterGroup = useCallback(
    (group: Candidate[]) =>
      group.filter(
        (c) =>
          candidateMatchesQuery(c, query) &&
          candidateMatchesCaps(c, activeCaps) &&
          candidateMatchesProvider(c, effectiveActiveProvider),
      ),
    [query, activeCaps, effectiveActiveProvider],
  );

  const visible = useMemo(() => {
    const favorite = filterGroup(favorites);
    const recent = filterGroup(buckets.recent);
    const configured = filterGroup(buckets.configured);
    const moa = filterGroup(buckets.moa);
    return { favorite, recent, configured, moa };
  }, [buckets, favorites, filterGroup]);

  // 「全部」里同一个模型只出现一次：收藏 > 最近 > 已配置 / MoA。
  const favoriteVisibleKeys = useMemo(
    () => new Set(visible.favorite.map((candidate) => candidate.key)),
    [visible.favorite],
  );
  const pinnedVisibleKeys = useMemo(
    () => new Set([...visible.favorite, ...visible.recent].map((candidate) => candidate.key)),
    [visible.favorite, visible.recent],
  );
  const filtering = Boolean(query || activeCaps.size || effectiveActiveProvider);
  const hasActiveFilters = activeCaps.size > 0 || Boolean(effectiveActiveProvider) || Boolean(modelSearch);
  const providerGroups = groupPickerRows(visible.configured, expandedProviders, filtering);
  const totalVisible = useMemo(() => new Set([
    ...visible.recent,
    ...visible.configured,
    ...visible.moa,
  ].map((candidate) => candidate.key)).size, [visible]);
  const activeVisibleCount = activeGroup === "all" ? totalVisible : visible[activeGroup].length;
  const hasAvailableModels = buckets.all.length > 0 || buckets.moa.length > 0;

  function toggleCap(cap: CapabilityKey) {
    setActiveCaps((prev) => {
      const next = new Set(prev);
      if (next.has(cap)) next.delete(cap);
      else next.add(cap);
      return next;
    });
  }

  const showGroup = useCallback(
    (group: GroupKey): boolean => activeGroup === "all" || activeGroup === group,
    [activeGroup],
  );

  function clearFilters() {
    setActiveGroup("all");
    setActiveProvider(null);
    setActiveCaps(new Set());
    onSearchChange("");
  }

  function renderProviderMark(candidate: Candidate) {
    if (isMoaProvider(candidate.providerSlug)) {
      return (
        <span className={s.mpProviderMark} aria-hidden="true">
          <DocTreeIcon size={16} />
        </span>
      );
    }
    const resolvedModelBrand = resolveModelBrand({
      model: candidate.model,
      provider: candidate.providerSlug,
      baseUrl: candidate.baseUrl,
    });
    const brand =
      resolvedModelBrand !== "unknown"
        ? resolvedModelBrand
        : providerIconBrand(candidate.iconKey);
    return (
      <span className={s.mpProviderMark} aria-hidden="true">
        {brand ? (
          <ModelBrandIcon brand={brand} size={16} />
        ) : candidate.iconUrl ? (
          <img src={candidate.iconUrl} alt="" />
        ) : (
          <ModelBrandIcon brand="unknown" size={16} />
        )}
      </span>
    );
  }

  // Read the displayed rows in their actual order, respecting groups, collapsed providers and disabled routes.
  function handleNavigation(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || switchingModel) return;
    const list = listRef.current;
    if (!list) return;
    if (event.key === "Tab" && event.target instanceof HTMLInputElement && !event.shiftKey) {
      event.preventDefault();
      list.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") return;
    const rows = Array.from(list.querySelectorAll<HTMLButtonElement>('button[role="option"]:enabled'));
    if (!rows.length) return;
    event.preventDefault();
    const index = rows.findIndex(row => row.id === highlight);
    if (event.key === "Enter") {
      if (!event.repeat) (rows[index] ?? rows[0]).click();
      return;
    }
    const next = event.key === "ArrowDown"
      ? Math.min(index + 1, rows.length - 1)
      : index < 0 ? rows.length - 1 : Math.max(0, index - 1);
    const target = rows[next];
    setHighlight(target.id);
    target.scrollIntoView?.({ block: "nearest" });
  }

  useLayoutEffect(() => {
    if (highlight && !listRef.current?.contains(document.getElementById(highlight))) setHighlight(undefined);
  });

  function renderRow(candidate: Candidate, group: GroupKey) {
    const rowId = listId + "-" + group + "-" + encodeURIComponent(candidate.key);
    const isCurrent = candidate.active ?? (candidate.key === currentSelection?.key);
    const isMoa = candidate.providerSlug === "moa";
    const preset = isMoa && source.data?.kind === "named" && source.data.names.includes(candidate.model)
      ? effective.data?.presets[candidate.model] : undefined;
    const moaHint = preset
      ? (preset.enabled ? `${preset.reference_models.filter(slot => slot.enabled !== false).length} 个参考模型 + 1 个汇总模型` : "协作已关闭 · 只用汇总模型")
      : (isMoa && legacy ? "旧版配置 · 实际使用的组合与配置不一致" : "");
    const missing = hasListings && !candidate.routeConflict && isMissingFromListing(
      listings, providerListingRoute(backend, profile, candidate.providerSlug, candidate.baseUrl),
      getProviderEntry(config, candidate.catalogId), candidate.model,
    );
    const usage = usageByKey.get(candidate.key);
    const caps = capabilityChips(candidate.caps);
    const baseUrlHost = modelPickerHost(candidate, config);

    const isFavorite = favoriteKeys.includes(modelUsageKey(candidate.providerSlug, candidate.model));

    return (
      <div key={candidate.key} className={s.mpRowWrap} role="presentation">
      <button
        type="button"
        className={s.mpRow}
        id={rowId}
        role="option"
        tabIndex={-1}
        aria-selected={isCurrent}
        data-highlighted={highlight === rowId || undefined}
        data-current={isCurrent ? "true" : undefined}
        disabled={switchingModel || candidate.routeConflict || (isMoa && (source.isFetching || effective.isLoading))}
        aria-label={`切换到 ${candidate.providerName} 的 ${candidate.model}`}
        title={`单击切换当前对话的模型 · 按住 ${defaultModelModifier} 单击同时设为默认模型`}
        onClick={async (event) => {
          const acting = effective.data?.presets[candidate.model]?.aggregator;
          if (isMoa && legacy && acting && confirmApi && !await confirmApi.confirm({
            title: "使用内核当前的模型组合？",
            body: `内核当前使用的汇总模型是 ${acting.provider} / ${acting.model}，和旧配置里的组合不一样。你可以返回重新设置组合，或换一个模型。`,
            confirmLabel: "继续使用",
            cancelLabel: "返回模型列表",
          })) return;
          const selection = {
            model: candidate.model,
            provider: candidate.providerSlug,
            providerName: candidate.providerName,
            contextWindow: candidate.caps?.contextWindow,
          };
          const setAsDefault = event.metaKey || event.ctrlKey;
          if (setAsDefault && onSelectAndSetDefault) {
            onSelectAndSetDefault(selection);
          } else {
            onSelectModel(selection);
          }
        }}
      >
        {renderProviderMark(candidate)}
        <div className={s.mpRowIdentity}>
          <div className={s.mpRowTitle}>
            <span className={s.mpRowModelName}>{candidate.model}</span>
            {isCurrent && <span className={s.mpCurrentBadge}><CtrlCheckIcon aria-hidden="true" />{missing ? "当前（服务商未列出）" : "当前"}</span>}
            {!isCurrent && missing && <span className={s.mpCurrentBadge}>已配置（服务商未列出）</span>}
          </div>
          <div className={s.mpRowMeta}>
            {moaHint && <span>{moaHint} · </span>}
            <span>{candidate.providerName}</span>
            <span className={s.mpMetaDot}>·</span>
            <span>{candidate.providerSlug}</span>
            {baseUrlHost && <><span className={s.mpMetaDot}>·</span><span>{baseUrlHost}</span></>}
            {usage && <><span className={s.mpMetaDot}>·</span><ImResetIcon aria-hidden="true" />{formatUsageMeta(usage)}</>}
          </div>
        </div>
        {caps.length > 0 && (
          <div className={s.mpRowCaps}>
            {caps.map(({ key, label, Icon }) => (
              <span key={key} className={s.mpCapChip}>
                <Icon aria-hidden="true" />
                {label}
              </span>
            ))}
          </div>
        )}
        <span className={s.mpRowAction}>
          {candidate.routeConflict ? "配置冲突" : isCurrent ? "使用中" : "切换"}
          {!isCurrent && <CtrlArrowRightIcon aria-hidden="true" />}
        </span>
      </button>
      {!candidate.routeConflict && (
        <button
          type="button"
          className={s.mpFavorite}
          aria-pressed={isFavorite}
          aria-label={`${isFavorite ? "取消收藏" : "收藏"} ${candidate.providerName} 的 ${candidate.model}`}
          title={isFavorite ? "取消收藏" : "收藏"}
          onClick={() => toggleFavoriteModel(candidate.providerSlug, candidate.model)}
        >
          <ChatStarIcon aria-hidden="true" />
        </button>
      )}
      </div>
    );
  }

  function renderSection(group: GroupKey, groupCandidates: Candidate[]) {
    const candidates = activeGroup === "all" && (group === "recent" || group === "moa")
      ? groupCandidates.filter((c) => !favoriteVisibleKeys.has(c.key))
      : groupCandidates;
    if (!showGroup(group) || candidates.length === 0) return null;
    if (group === "configured" && activeGroup === "all" && candidates.every(c => pinnedVisibleKeys.has(c.key))) return null;
    return (
      <section className={s.mpGroup} key={group} role="group" aria-label={GROUP_LABELS[group].name}>
        <header className={s.mpGroupHeader}>
          <span>{GROUP_LABELS[group].name}</span>
          <span className={s.mpGroupCount}>{candidates.length}</span>
          <span className={s.mpGroupSub}>{GROUP_LABELS[group].subtitle}</span>
        </header>
        <div className={s.mpRows} role="presentation">
          {group === "configured" ? providerGroups.map(({ slug, total, rows }) => (
            <Fragment key={slug}>
              {rows.filter(c => activeGroup !== "all" || !pinnedVisibleKeys.has(c.key)).map(candidate => renderRow(candidate, group))}
              {!filtering && total > MAX_MODELS_PER_PROVIDER && (
                <button
                  type="button"
                  className={s.mpExpand}
                  aria-expanded={expandedProviders.has(slug)}
                  aria-label={`${rows[0].providerName} ${expandedProviders.has(slug) ? "收起" : "显示全部"}（${total}）`}
                  onClick={() => setExpandedProviders(prev => {
                    const next = new Set(prev);
                    if (next.has(slug)) next.delete(slug);
                    else next.add(slug);
                    return next;
                  })}
                >
                  <span>{expandedProviders.has(slug) ? "收起" : `显示全部（${total}）`}</span>
                  {expandedProviders.has(slug) ? (
                    <CtrlChevronUpIcon size={12} aria-hidden="true" />
                  ) : (
                    <CtrlChevronDownIcon size={12} aria-hidden="true" />
                  )}
                </button>
              )}
            </Fragment>
          )) : candidates.map(candidate => renderRow(candidate, group))}
        </div>
      </section>
    );
  }

  return (
    <>
      <div className={s.modelPanelHeader}>
        <div className={s.mpSearchBox}>
          <ChatSearchIcon aria-hidden="true" />
          <input
            ref={searchInputRef}
            value={modelSearch}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={!loading}
            aria-controls={listId}
            aria-activedescendant={highlight}
            onKeyDown={handleNavigation}
            onChange={(event) => {
              setHighlight(undefined);
              onSearchChange(event.target.value);
            }}
            placeholder="搜索模型、服务商或能力"
            aria-label="搜索模型、服务商或能力"
            className={s.modelSearch}
          />
          {modelSearch && (
            <button type="button" onClick={() => onSearchChange("")} aria-label="清空搜索">清除</button>
          )}
        </div>
        {closeControl}
      </div>

      <div className={s.mpCurrentBar}>
        <div>
          <span className={s.mpCurrentLabel}>{freeProblem ? "当前模型不可用" : portalSignedOut ? "当前 · 未登录 Nous Portal" : "当前对话"}</span>
          {!sessionModelStatus && currentSelection?.model ? (
            isMoaProvider(currentProviderSlug) ? (
              <DocTreeIcon
                size={12}
                className={s.mpCurrentBrandIcon}
                aria-hidden="true"
              />
            ) : (
              <ModelBrandIcon
                model={currentSelection.model}
                provider={currentSelection.provider}
                size={12}
                className={s.mpCurrentBrandIcon}
                aria-hidden="true"
              />
            )
          ) : null}
          <strong>
            {sessionModelStatus
              ? sessionModelLabels[sessionModelStatus]
              : currentSelection?.model
                ? isMoaProvider(currentProviderSlug)
                  ? formatMoaPresetLabel(currentSelection.model)
                  : currentSelection.model
                : "还没选模型"}
          </strong>
          {(sessionModelStatus === "failed" || sessionModelStatus === "unknown") && <button type="button" onClick={onRetrySessionModel}>重新读取对话模型</button>}
          {currentSelection?.provider && <span>{isMoaProvider(currentProviderSlug) ? "Mixture of Agents" : currentSelection.provider}</span>}
          {freeProblem && <span>{freeProblem}</span>}
        </div>
        <span className={s.mpSwitchHint}>单击切换当前对话的模型 · {defaultModelModifier} 单击同时设为默认模型</span>
      </div>

      {reasoningPicker ? (
        <ModelPickerReasoningBar
          reasoningPicker={reasoningPicker}
          support={resolveModelReasoningSupport(selected, modelOptions, sessionModelStatus, reasoningPicker)}
          switchingModel={switchingModel}
          moaPreset={
            isMoaProvider(currentProviderSlug) && currentSelection?.model
              ? effective.data?.presets[currentSelection.model]
              : undefined
          }
          onOpenMoaSettings={onClose}
        />
      ) : null}

      {loading || sessionModelStatus === "loading" ? (
        <LoadingState variant="block" label={sessionModelStatus === "loading" ? "正在读取对话模型…" : "正在加载模型…"} />
      ) : (
        <div className={s.mpLayout}>
          <div className={s.mpCandidates}>
            {legacy && (activeGroup === "moa" || (activeGroup === "all" && visible.moa.length > 0)) && (
              <div className={s.mpWarnings}>
                <div><SysWarnIcon aria-hidden="true" />旧版 MoA 配置与实际使用的组合不一致。<Link to="/models#moa">打开 MoA 设置</Link></div>
              </div>
            )}
            {error && (
              <div role="alert" className={s.modelError}>
                {error}
                {failedProvider && onConfigureProvider && (
                  <button type="button" onClick={() => onConfigureProvider(failedProvider)}>模型设置</button>
                )}
              </div>
            )}
            {buckets.conflicting.size > 0 && (
              <div className={s.mpWarnings}>
                {Array.from(buckets.conflicting, slug => (
                  <div key={slug}>
                    <SysWarnIcon aria-hidden="true" />
                    {slug} 配置冲突：有重名的服务商，请给它们设置不同的名称或 provider_key。
                    {onConfigureProvider && <button type="button" onClick={() => onConfigureProvider(slug)}>模型设置</button>}
                  </div>
                ))}
              </div>
            )}
            {buckets.unavailable.length > 0 && (
              <div className={s.mpWarnings}>
                {buckets.unavailable.map(p => (
                  <div key={p.slug}>
                    <SysWarnIcon aria-hidden="true" />
                    {providerLabel(p)} · {findCatalog(p.slug)?.models.length ? "使用内置列表，可能不是最新" : "没能获取模型列表"}
                    {onConfigureProvider && <button type="button" onClick={() => onConfigureProvider(p.slug)}>模型设置</button>}
                  </div>
                ))}
              </div>
            )}
            <ModelPickerFallbackWarnings
              warnings={warnings}
              refreshing={refreshing}
              autoRefreshExhausted={autoRefreshExhausted}
              onRefresh={onRefreshModels ? () => onRefreshModels({ silent: false }) : undefined}
            />
            <div
              id={listId}
              ref={listRef}
              role="listbox"
              aria-label="模型列表"
              aria-activedescendant={highlight}
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.target === event.currentTarget) handleNavigation(event);
              }}
            >
              {activeVisibleCount === 0 ? (
                <div className={s.mpEmptyState}>
                  <ChatSearchIcon aria-hidden="true" />
                  <strong>{hasAvailableModels ? "没有匹配的模型" : "还没有可用模型"}</strong>
                  <span>{hasAvailableModels
                    ? "换个关键词，或清除筛选再试试。"
                    : "请先到“模型”页配置服务商，之后就能在这里切换。"}</span>
                  {hasActiveFilters && <button type="button" onClick={clearFilters}>清除筛选</button>}
                </div>
              ) : (
                <>
                  {renderSection("favorite", visible.favorite)}
                  {renderSection("recent", visible.recent)}
                  {renderSection("configured", visible.configured)}
                  {renderSection("moa", visible.moa)}
                </>
              )}
            </div>
          </div>
          <div className={s.mpFilterBar}>
            <div className={s.mpGroupTabs} aria-label="模型分组">
              <button type="button" data-active={activeGroup === "all"} aria-pressed={activeGroup === "all"} onClick={() => setActiveGroup("all")}>
                <AiSkillsIcon aria-hidden="true" />全部 <span>{totalVisible}</span>
              </button>
              {(["favorite", "configured", "recent", "moa"] as const).map((group) => (
                <button
                  key={group}
                  type="button"
                  data-active={activeGroup === group}
                  aria-pressed={activeGroup === group}
                  onClick={() => setActiveGroup(group)}
                >
                  {GROUP_LABELS[group].name}<span>{visible[group].length}</span>
                </button>
              ))}
            </div>
            <ModelPickerProviderFilters
              options={providerFilterOptions}
              totalCount={buckets.all.length}
              activeProvider={effectiveActiveProvider}
              onSelectProvider={setActiveProvider}
            />
            <div className={s.mpCapabilityFilters} aria-label="模型能力">
              {CAPABILITIES.map((cap) => (
                <button
                  key={cap.key}
                  type="button"
                  data-active={activeCaps.has(cap.key)}
                  aria-pressed={activeCaps.has(cap.key)}
                  onClick={() => toggleCap(cap.key)}
                >
                  <cap.Icon aria-hidden="true" />{cap.label}
                </button>
              ))}
              {hasActiveFilters && (
                <button type="button" className={s.mpClearFilters} onClick={clearFilters}>重置</button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function ModelPickerPanel({ onClose, ...props }: ModelPickerPanelProps) {
  return (
    <div className={s.modelPanel}>
      <ModelPickerBody
        {...props}
        onClose={onClose}
        closeControl={(
          <button type="button" className={s.modelClose} onClick={onClose} aria-label="关闭模型选择">
            ×
          </button>
        )}
      />
    </div>
  );
}

type ModelPickerModalProps = ModelPickerPanelProps & {
  returnFocusRef: RefObject<HTMLTextAreaElement | null>;
  onKeyDownCapture: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
};

export function ModelPickerModal({ onClose, returnFocusRef, onKeyDownCapture, ...props }: ModelPickerModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const previousActiveElement = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    searchInputRef.current?.focus();
    return () => {
      (returnFocusRef.current ?? previousActiveElement)?.focus();
    };
  }, [returnFocusRef]);

  if (typeof document === "undefined") return null;

  return (
    <Dialog.Root open onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.modelModalBackdrop} />
        <Dialog.Content
          ref={modalRef}
          onKeyDownCapture={onKeyDownCapture}
          className={s.modelModal}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            searchInputRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (returnFocusRef.current) {
              event.preventDefault();
              returnFocusRef.current.focus();
            }
          }}
          onEscapeKeyDown={(event) => {
            if (event.isComposing || event.keyCode === 229) event.preventDefault();
          }}
        >
          <div className={s.modelModalTitleBar}>
            <Dialog.Title asChild>
              <h2>切换模型</h2>
            </Dialog.Title>
            <button
              type="button"
              className={s.modelModalClose}
              onClick={onClose}
              aria-label="关闭模型选择"
            >
              <CtrlCloseIcon aria-hidden="true" />
            </button>
          </div>
          <ModelPickerBody {...props} onClose={onClose} searchInputRef={searchInputRef} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
