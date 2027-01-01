import type { GatewayModelProvider, ModelOptionsResult, OAuthProvider } from "@hermes/protocol";
import { freeSelectionProblem } from "@/lib/opencode-free-selection";
import {
  BUILTIN_PROVIDER_CATALOG,
  configuredProviderBaseUrl,
  desktopRuntimeProvider,
  getProviderEntry,
  TOP5_PROVIDER_IDS,
  type ProviderCatalogModel,
  type ProviderPreset,
} from "@/lib/provider-catalog";
import {
  modelUsageKey,
  rankRecentModels,
  type ModelUsageEntry,
} from "@/lib/model-usage-log";
import { getProviderIconUrl } from "@/lib/provider-icons";
import { MOA_PROVIDER_SLUG } from "@/lib/moa-display";
import { canParseUrl } from "@/lib/url-utils";
import type { ComposerModelSelection } from "./composer-types";
import {
  classifyPickerSourceKind,
  isLocalEndpointProvider,
  type PickerSourceKind,
} from "./model-picker-helpers";

export const MAX_MODELS_PER_PROVIDER = 5;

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

export interface Candidate {
  key: string;
  catalogId: string;
  providerSlug: string;
  providerName: string;
  vendor: string;
  model: string;
  sourceKind: PickerSourceKind;
  isLocal?: boolean;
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

const CATALOG_BY_ID = new Map<string, ProviderPreset>(
  BUILTIN_PROVIDER_CATALOG.providers.map((p) => [p.id, p]),
);

const CATALOG_MODEL_BY_ID = new Map<string, ProviderCatalogModel>();
for (const preset of BUILTIN_PROVIDER_CATALOG.providers) {
  for (const model of preset.models) {
    const normalized = model.id.trim().toLowerCase();
    if (normalized && !CATALOG_MODEL_BY_ID.has(normalized)) {
      CATALOG_MODEL_BY_ID.set(normalized, model);
    }
  }
}

const SLUG_ALIASES: Record<string, string> = {
  "kimi-coding": "kimi-for-coding",
  "kimi-coding-cn": "kimi-for-coding",
  ark: "volcengine-ark",
  qianfan: "baidu-qianfan",
  hunyuan: "tencent-hunyuan",
};

export function findCatalog(slug: string): ProviderPreset | undefined {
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
  return url && canParseUrl(url) ? new URL(url).host : "";
}

export function buildCandidates(
  modelOptions: ModelOptionsResult | null,
  usageEntries: ModelUsageEntry[],
  selected?: ComposerModelSelection | null,
  oauthProviders?: readonly OAuthProvider[],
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

  for (const [index, provider] of providers.entries()) {
    if (provider.slug.toLowerCase() === MOA_PROVIDER_SLUG) {
      for (const presetName of provider.models ?? []) {
        if (!presetName) continue;
        moa.push({
          key: `${MOA_PROVIDER_SLUG}:${presetName}`,
          catalogId: MOA_PROVIDER_SLUG,
          providerSlug: MOA_PROVIDER_SLUG,
          providerName: providerLabel(provider) || "多模型协作（MoA）",
          vendor: "MoA",
          model: presetName,
          sourceKind: "moa",
          configured: true,
          caps: null,
        });
      }
      continue;
    }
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
    const sourceKind = classifyPickerSourceKind(provider, oauthProviders);
    const isLocal = sourceKind === "api_local" && isLocalEndpointProvider(provider);
    if (!advertised.size && !routeConflict) unavailable.push(provider);
    const recent = recentUsage.filter(e => e.provider === slug && advertised.has(e.model));
    const models = mergeModelIds(
      activeModel ? [activeModel] : [],
      recent.map(e => e.model),
      advertised.size ? [...advertised] : preset?.models.map(m => m.id),
    );
    for (const modelId of models) {
      if (freeSelectionProblem(slug, modelId, modelOptions)) continue;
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
        sourceKind,
        isLocal,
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
  const sortProviderRows = (rows: Candidate[]) =>
    [...rows].sort((a, b) => {
      const aTop = topSet.has(a.catalogId) ? 0 : 1;
      const bTop = topSet.has(b.catalogId) ? 0 : 1;
      if (aTop !== bTop) return aTop - bTop;
      return a.providerName.localeCompare(b.providerName, "zh-Hans-CN");
    });

  const subscription = sortProviderRows(all.filter((c) => c.configured && c.sourceKind === "subscription"));
  const apiLocal = sortProviderRows(all.filter((c) => c.configured && c.sourceKind === "api_local"));
  const configured = [...subscription, ...apiLocal];

  return { all, recent, configured, subscription, apiLocal, moa, unavailable, conflicting };
}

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
    previewRows: models.slice(0, MAX_MODELS_PER_PROVIDER),
    overflowRows: models.slice(MAX_MODELS_PER_PROVIDER),
  }));
}

/** 收藏里现在能用的模型，按收藏的先后排。重名冲突的服务商分不清是哪一个，不算。 */
export function favoriteCandidates(candidates: Candidate[], favorites: readonly string[]): Candidate[] {
  const byKey = new Map(candidates.filter((c) => !c.routeConflict).map((c) => [modelUsageKey(c.providerSlug, c.model), c]));
  return favorites.flatMap((key) => byKey.get(key) ?? []);
}

export function candidateMatchesQuery(c: Candidate, expandedQuery: string): boolean {
  if (!expandedQuery) return true;
  const sourceLabel = c.sourceKind === "subscription"
    ? "订阅 oauth"
    : c.sourceKind === "moa"
      ? "moa 多模型协作"
      : c.isLocal
        ? "本地 local"
        : "api";
  const haystack = [
    c.model,
    c.providerName,
    c.vendor,
    c.providerSlug,
    c.apiKeyLabel,
    sourceLabel,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const tokens = expandedQuery.split(/\s+/).filter(Boolean);
  return tokens.some((token) => haystack.includes(token));
}

export function sourceTagLabel(candidate: Candidate): string {
  if (candidate.sourceKind === "subscription") return "订阅";
  if (candidate.sourceKind === "moa") return "MoA";
  if (candidate.isLocal) return "本地";
  return "API";
}
