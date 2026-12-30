import { freeSelectionProblem } from "@/lib/opencode-free-selection";
import {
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
import { useAtomValue } from "jotai";
import {
  AiSkillsIcon,
  ChatSearchIcon,
  ChatStarIcon,
  CtrlArrowRightIcon,
  CtrlCheckIcon,
  CtrlCloseIcon,
  DocTreeIcon,
  ImRefreshIcon,
  ImResetIcon,
  ModelBrandIcon,
  resolveModelBrand,
  SysInfoIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { ModelOptionsResult, PendingRouteView } from "@hermes/protocol";
import { getProviderEntry } from "@/lib/provider-catalog";
import {
  forgetModelUsage,
  modelUsageKey,
  readModelUsageLog,
  subscribeModelUsage,
  type ModelUsageEntry,
} from "@/lib/model-usage-log";
import { toggleFavoriteModel, useFavoriteModels } from "@/lib/favorite-models";
import { detectHostOS } from "@/lib/runtime";
import { expandSearchQuery } from "@/lib/model-search-aliases";
import { providerIconBrand } from "@/components/brand/brand-icons";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useConfig } from "@/hooks/use-config";
import { backendScopeKey, MODEL_OPTIONS_FALLBACK_TTL_MS } from "@/lib/model-options-cache";
import { isMissingFromListing, providerListingRoute, useProviderListings } from "@/lib/provider-listings";
import { useOAuthProviders } from "@/hooks/use-oauth-providers";
import {
  formatCompactTokPerSec,
  lookupModelSpeed,
  useRecentModelSpeeds,
} from "@/hooks/use-recent-model-speeds";
import { formatDurationMs } from "@/lib/format";
import { classicModeAtom } from "@/stores/ui";
import { Link, useInRouterContext } from "react-router-dom";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import { useMoaConfig, useMoaSource } from "@/hooks/use-moa-config";
import { conflictsWithLegacy } from "@/lib/moa-config-source";
import { formatMoaPresetLabel, isMoaProvider, MOA_PROVIDER_SLUG } from "@/lib/moa-display";
import { useOptionalConfirm } from "@/lib/use-confirm";
import type { ComposerModelPickerProps, ComposerModelSelection, ComposerReasoningPickerProps } from "./composer-types";
import { ModelPickerReasoningBar, resolveModelReasoningSupport } from "./goose-composer-reasoning";
import {
  buildProviderFilterOptions,
  candidateMatchesProvider,
  formatUsageMeta,
  MODEL_PICKER_MAX_AUTO_REFRESH,
} from "./model-picker-helpers";
import {
  buildCandidates,
  candidateMatchesQuery,
  favoriteCandidates,
  findCatalog,
  groupPickerRows,
  MAX_MODELS_PER_PROVIDER,
  modelMatches,
  modelPickerHost,
  providerLabel,
  providerMatches,
  sourceTagLabel,
  type Candidate,
} from "./model-picker-candidates";
import {
  ModelPickerFallbackWarnings,
  ModelPickerProviderFilters,
} from "./model-picker-controls";
import s from "./goose-composer.module.css";
import mpStyles from "./goose-composer-model-picker.module.css";

export {
  buildCandidates,
  favoriteCandidates,
  groupPickerRows,
  MOA_PROVIDER_SLUG,
  modelMatches,
  modelPickerHost,
  providerLabel,
  providerMatches,
  type Candidate,
};

const sessionModelLabels = {
  loading: "正在读取这个对话的模型…",
  failed: "读取对话模型失败",
  confirming: "正在确认这个对话的模型…",
  switching: "正在切换模型…",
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

type GroupKey = "favorite" | "recent" | "subscription" | "api_local" | "moa";

const GROUP_LABELS: Record<GroupKey, { name: string; tabLabel: string; subtitle: string; manageTo?: string; manageLabel?: string }> = {
  favorite: { name: "收藏", tabLabel: "收藏", subtitle: "星标置顶" },
  recent: { name: "最近", tabLabel: "最近", subtitle: "最近 7 天使用" },
  subscription: {
    name: "订阅模型",
    tabLabel: "订阅模型",
    subtitle: "账号订阅（OAuth）接入",
    manageTo: "/subscriptions",
    manageLabel: "管理订阅",
  },
  api_local: {
    name: "API / 本地模型",
    tabLabel: "API / 本地",
    subtitle: "API Key、自定义中转与本地服务",
    manageTo: "/models",
    manageLabel: "管理模型",
  },
  moa: {
    name: "MoA 多模型协作",
    tabLabel: "MoA",
    subtitle: "多模型协作预设",
    manageTo: "/models#moa",
    manageLabel: "管理 MoA",
  },
};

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
  selected?: ComposerModelSelection | null;
  pendingRoute?: PendingRouteView | null;
  /** Optional explicit busy-session override (falls back to active stream status). */
  sessionBusy?: boolean;
  switchingModel: boolean;
  onSelectModel: (selection: ComposerModelSelection) => void;
  onSelectAndSetDefault?: (selection: ComposerModelSelection) => void;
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
  pendingRoute,
  sessionBusy,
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
  const inRouter = useInRouterContext();
  const source = useMoaSource(hasMoa);
  const effective = useMoaConfig(hasMoa);
  const legacy = conflictsWithLegacy(source.data, effective.data);
  const confirmApi = useOptionalConfirm();
  const listings = useProviderListings();
  const profile = useActiveProfileName();
  const hasListings = Object.keys(listings).length > 0;
  const { data: config } = useConfig();
  const { data: recentModelSpeeds } = useRecentModelSpeeds();
  const { instantModelPicker } = useAtomValue(classicModeAtom);
  const showMidTurnHint = Boolean(pendingRoute) || Boolean(sessionBusy);
  const backend = backendScopeKey();
  const defaultModelModifier = detectHostOS() === "macos" ? "⌘" : "Ctrl";
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const fallbackSearchRef = useRef<HTMLInputElement>(null);
  const resolvedSearchRef = searchInputRef ?? fallbackSearchRef;
  const pendingFocusAfterRemoveRef = useRef<{ preferredOptionId: string | null; fallbackIndex: number } | null>(null);
  const [highlight, setHighlight] = useState<string>();
  const [usageEntries, setUsageEntries] = useState<ModelUsageEntry[]>(() => {
    if (typeof window === "undefined") return [];
    return readModelUsageLog();
  });
  const [activeGroup, setActiveGroup] = useState<"all" | GroupKey>("all");
  const [activeProvider, setActiveProvider] = useState<string | null>(null);
  const [autoRefreshAttempts, setAutoRefreshAttempts] = useState(0);
  const [expandedProviders, setExpandedProviders] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (typeof window === "undefined") return;
    return subscribeModelUsage(() => setUsageEntries(readModelUsageLog()));
  }, []);

  const currentProviderSlug = selected ? selected.provider : modelOptions?.provider;
  const needsNousStatus = currentProviderSlug === "nous" && modelOptions !== null
    && !modelOptions.providers.some((p) => p.slug === "nous" && (p.models?.length ?? 0) > 0);
  const { data: oauthProviders } = useOAuthProviders(needsNousStatus);

  const buckets = useMemo(
    () => buildCandidates(modelOptions, usageEntries, selected, oauthProviders),
    [modelOptions, usageEntries, selected, oauthProviders],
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

  const freeProblem = freeSelectionProblem(currentProviderSlug, currentSelection?.model, modelOptions);
  const portalSelectionUnavailable = currentProviderSlug === "nous"
    && currentSelection !== null && modelOptions !== null
    && !buckets.configured.some(candidate => candidate.providerSlug === "nous" && candidate.model === currentSelection.model);
  const portalStatus = oauthProviders?.find(provider => provider.id === "nous")?.status;
  const portalSignedOut = portalSelectionUnavailable && portalStatus?.logged_in === false && !portalStatus.error;

  const warnings = useMemo(() => {
    const unique = new Set<string>();
    for (const candidate of buckets.all) {
      if (candidate.warning?.trim()) unique.add(candidate.warning.trim());
    }
    return [...unique];
  }, [buckets.all]);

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
          candidateMatchesProvider(c, effectiveActiveProvider),
      ),
    [query, effectiveActiveProvider],
  );

  const visible = useMemo(() => {
    const favorite = filterGroup(favorites);
    const recent = filterGroup(buckets.recent);
    const subscription = filterGroup(buckets.subscription);
    const api_local = filterGroup(buckets.apiLocal);
    const moa = filterGroup(buckets.moa);
    return { favorite, recent, subscription, api_local, moa };
  }, [buckets, favorites, filterGroup]);

  // 「全部」里同一个模型只出现一次：收藏 > 最近 > 订阅模型 / API / 本地模型 / MoA。
  const favoriteVisibleKeys = useMemo(
    () => new Set(visible.favorite.map((candidate) => candidate.key)),
    [visible.favorite],
  );
  const pinnedVisibleKeys = useMemo(
    () => new Set([...visible.favorite, ...visible.recent].map((candidate) => candidate.key)),
    [visible.favorite, visible.recent],
  );
  const filtering = Boolean(query || effectiveActiveProvider);
  const hasActiveFilters = Boolean(effectiveActiveProvider) || Boolean(modelSearch) || activeGroup !== "all";
  const subscriptionProviderGroups = groupPickerRows(visible.subscription, expandedProviders, filtering);
  const apiLocalProviderGroups = groupPickerRows(visible.api_local, expandedProviders, filtering);
  const totalVisible = useMemo(() => new Set([
    ...visible.recent,
    ...visible.subscription,
    ...visible.api_local,
    ...visible.moa,
  ].map((candidate) => candidate.key)).size, [visible]);
  const activeVisibleCount = activeGroup === "all" ? totalVisible : visible[activeGroup].length;
  const hasAvailableModels = buckets.all.length > 0 || buckets.moa.length > 0;

  const showGroup = useCallback(
    (group: GroupKey): boolean => activeGroup === "all" || activeGroup === group,
    [activeGroup],
  );

  function clearFilters() {
    setActiveGroup("all");
    setActiveProvider(null);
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
    const rows = Array.from(list.querySelectorAll<HTMLButtonElement>('button[role="option"]:enabled')).filter(
      (row) => !row.closest('[inert], [aria-hidden="true"]'),
    );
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
    const pending = pendingFocusAfterRemoveRef.current;
    if (pending) {
      pendingFocusAfterRemoveRef.current = null;
      const list = listRef.current;
      const rows = Array.from(
        list?.querySelectorAll<HTMLButtonElement>('button[role="option"]:enabled') ?? [],
      ).filter((row) => !row.closest('[inert], [aria-hidden="true"]'));
      const targetRow =
        (pending.preferredOptionId
          ? rows.find((row) => row.id === pending.preferredOptionId)
          : undefined) ?? rows[Math.min(Math.max(0, pending.fallbackIndex), rows.length - 1)];
      if (list && targetRow) {
        setHighlight(targetRow.id);
        list.focus();
        targetRow.scrollIntoView?.({ block: "nearest" });
      } else {
        setHighlight(undefined);
        (resolvedSearchRef.current ?? list)?.focus();
      }
      return;
    }
    const highlightedEl = highlight ? document.getElementById(highlight) : null;
    if (highlight && (!highlightedEl || !listRef.current?.contains(highlightedEl) || highlightedEl.closest('[inert], [aria-hidden="true"]'))) {
      setHighlight(undefined);
    }
  });

  function renderRow(candidate: Candidate, group: GroupKey) {
    const rowId = listId + "-" + group + "-" + encodeURIComponent(candidate.key);
    const isCurrent = candidate.active ?? (candidate.key === currentSelection?.key);
    const isMoa = candidate.providerSlug === "moa";
    const preset = isMoa && source.data?.kind === "named" && source.data.names.includes(candidate.model)
      ? effective.data?.presets[candidate.model] : undefined;
    const moaHint = preset
      ? (preset.enabled ? `${preset.reference_models.filter(slot => slot.enabled !== false).length} 参考 + 1 汇总` : "协作已关闭 · 仅汇总")
      : (isMoa && legacy ? "旧版配置不一致" : "");
    const missing = hasListings && !candidate.routeConflict && isMissingFromListing(
      listings, providerListingRoute(backend, profile, candidate.providerSlug, candidate.baseUrl),
      getProviderEntry(config, candidate.catalogId), candidate.model,
    );
    const usage = usageByKey.get(candidate.key);
    const speed = lookupModelSpeed(recentModelSpeeds, candidate.providerSlug, candidate.model);
    const baseUrlHost = modelPickerHost(candidate, config);
    const isFavorite = favoriteKeys.includes(modelUsageKey(candidate.providerSlug, candidate.model));
    const showSourcePill = group === "favorite" || group === "recent";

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
            if (
              !instantModelPicker &&
              isMoa &&
              legacy &&
              acting &&
              confirmApi &&
              !await confirmApi.confirm({
                title: "使用内核当前的模型组合？",
                body: `内核当前使用的汇总模型是 ${acting.provider} / ${acting.model}，和旧配置里的组合不一样。你可以返回重新设置组合，或换一个模型。`,
                confirmLabel: "继续使用",
                cancelLabel: "返回模型列表",
              })
            ) return;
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
            if (instantModelPicker) {
              onClose?.();
            }
          }}
        >
          {renderProviderMark(candidate)}
          <div className={s.mpRowIdentity}>
            <div className={s.mpRowTitle}>
              <span className={s.mpRowModelName}>{candidate.model}</span>
              {isCurrent && <span className={s.mpCurrentBadge}><CtrlCheckIcon aria-hidden="true" />{missing ? "当前（服务商未列出）" : "当前"}</span>}
              {!isCurrent && missing && <span className={s.mpCurrentBadge}>已配置（服务商未列出）</span>}
              {showSourcePill && <span className={s.mpSourceBadge}>{sourceTagLabel(candidate)}</span>}
              {!showSourcePill && candidate.isLocal && <span className={s.mpSourceBadge}>本地</span>}
            </div>
            <div className={s.mpRowMeta}>
              <span>{candidate.providerName}</span>
              {moaHint && <><span className={s.mpMetaDot}>·</span><span>{moaHint}</span></>}
              {!moaHint && baseUrlHost && <><span className={s.mpMetaDot}>·</span><span>{baseUrlHost}</span></>}
              {speed && (
                <>
                  <span className={s.mpMetaDot}>·</span>
                  <span
                    className={mpStyles.speedBadge}
                    data-testid="model-picker-speed"
                    title={
                      speed.medianTtftMs != null
                        ? `近 ${speed.window === "24h" ? "24 小时" : "7 天"}中位输出速率（${speed.sampleCount} 次采样，TTFT 中位数 ${formatDurationMs(speed.medianTtftMs)}）`
                        : `近 ${speed.window === "24h" ? "24 小时" : "7 天"}中位输出速率（${speed.sampleCount} 次采样）`
                    }
                  >
                    {formatCompactTokPerSec(speed.medianTokPerSec)}
                  </span>
                </>
              )}
              {usage && <><span className={s.mpMetaDot}>·</span><ImResetIcon aria-hidden="true" /><span>{formatUsageMeta(usage)}</span></>}
            </div>
          </div>
          <span className={s.mpRowAction}>
            {candidate.routeConflict ? "配置冲突" : isCurrent ? "使用中" : "切换"}
            {!isCurrent && <CtrlArrowRightIcon aria-hidden="true" />}
          </span>
        </button>
        {group === "recent" && (
          <button
            type="button"
            className={s.mpRemoveRecent}
            aria-label={`从最近用过移除 ${candidate.providerName} 的 ${candidate.model}`}
            title="从最近用过移除"
            onClick={(event) => {
              event.stopPropagation();
              const recentIdx = visible.recent.findIndex((item) => item.key === candidate.key);
              const remainingRecent = visible.recent.filter((item) => item.key !== candidate.key);
              const nextRecent =
                remainingRecent.length > 0
                  ? remainingRecent[Math.min(Math.max(0, recentIdx), remainingRecent.length - 1)]
                  : undefined;
              const allRows = Array.from(
                listRef.current?.querySelectorAll<HTMLButtonElement>('button[role="option"]:enabled') ?? [],
              );
              const currentListIndex = allRows.findIndex((row) => row.id === rowId);
              pendingFocusAfterRemoveRef.current = {
                preferredOptionId: nextRecent
                  ? listId + "-recent-" + encodeURIComponent(nextRecent.key)
                  : null,
                fallbackIndex: currentListIndex >= 0 ? currentListIndex : 0,
              };
              forgetModelUsage(usage?.key ?? modelUsageKey(candidate.providerSlug, candidate.model));
            }}
          >
            <CtrlCloseIcon size={12} aria-hidden="true" />
          </button>
        )}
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

  function renderProviderGroupedRows(
    group: "subscription" | "api_local",
    groups: ReturnType<typeof groupPickerRows>,
  ) {
    return groups.map(({ slug, total, previewRows, overflowRows }) => {
      const leadRows = previewRows.filter(c => activeGroup !== "all" || !pinnedVisibleKeys.has(c.key));
      const extraRows = overflowRows.filter(c => activeGroup !== "all" || !pinnedVisibleKeys.has(c.key));
      if (leadRows.length === 0 && extraRows.length === 0) return null;
      const providerName = (leadRows[0] ?? extraRows[0])!.providerName;
      const isExpanded = filtering || expandedProviders.has(slug);
      const overflowId = `${listId}-${group}-overflow-${encodeURIComponent(slug)}`;
      return (
        <div
          key={slug}
          className={mpStyles.providerBlock}
          data-provider-group={slug}
          role="presentation"
        >
          <div
            className={mpStyles.providerSubheader}
            data-testid="model-picker-provider-subheader"
          >
            <span className={mpStyles.providerSubheaderName}>{providerName}</span>
            <span className={mpStyles.providerSubheaderCount}>{total}</span>
          </div>
          {leadRows.map(candidate => renderRow(candidate, group))}
          {extraRows.length > 0 ? (
            <Collapsible
              id={overflowId}
              open={isExpanded}
              speed="fast"
              className={mpStyles.overflowCollapsible}
            >
              {extraRows.map(candidate => renderRow(candidate, group))}
            </Collapsible>
          ) : null}
          {!filtering && total > MAX_MODELS_PER_PROVIDER && extraRows.length > 0 && (
            <button
              type="button"
              className={s.mpExpand}
              aria-expanded={isExpanded}
              aria-controls={overflowId}
              aria-label={`${providerName} ${isExpanded ? "收起" : "显示全部"}（${total}）`}
              onClick={() => setExpandedProviders(prev => {
                const next = new Set(prev);
                if (next.has(slug)) next.delete(slug);
                else next.add(slug);
                return next;
              })}
            >
              <span>{isExpanded ? "收起" : `展开 ${providerName} 全部 ${total} 个模型`}</span>
              <CollapsibleChevron open={isExpanded} size={12} />
            </button>
          )}
        </div>
      );
    });
  }

  function renderSection(group: GroupKey, groupCandidates: Candidate[]) {
    const candidates = activeGroup === "all" && (group === "recent" || group === "moa")
      ? groupCandidates.filter((c) => !favoriteVisibleKeys.has(c.key))
      : groupCandidates;
    if (!showGroup(group) || candidates.length === 0) return null;
    if (
      (group === "subscription" || group === "api_local") &&
      activeGroup === "all" &&
      candidates.every(c => pinnedVisibleKeys.has(c.key))
    ) {
      return null;
    }
    const meta = GROUP_LABELS[group];
    return (
      <section className={s.mpGroup} key={group} role="group" aria-label={meta.name}>
        <header className={s.mpGroupHeader}>
          <span>{meta.name}</span>
          <span className={s.mpGroupCount}>{candidates.length}</span>
          <span className={s.mpGroupSub}>{meta.subtitle}</span>
          {inRouter && meta.manageTo && meta.manageLabel ? (
            <Link to={meta.manageTo} className={s.mpGroupManageLink}>
              {meta.manageLabel}
            </Link>
          ) : null}
        </header>
        <div className={s.mpRows} role="presentation">
          {group === "subscription"
            ? renderProviderGroupedRows("subscription", subscriptionProviderGroups)
            : group === "api_local"
              ? renderProviderGroupedRows("api_local", apiLocalProviderGroups)
              : candidates.map(candidate => renderRow(candidate, group))}
        </div>
      </section>
    );
  }

  const groupTabOrder: readonly GroupKey[] = [
    "subscription",
    "api_local",
    "moa",
    "favorite",
    "recent",
  ];

  return (
    <>
      <div className={s.modelPanelHeader}>
        <div className={s.mpSearchBox}>
          <ChatSearchIcon aria-hidden="true" />
          <input
            ref={resolvedSearchRef}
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
            placeholder="搜索模型或服务商…"
            aria-label="搜索模型或服务商"
            className={s.modelSearch}
          />
          {modelSearch && (
            <button type="button" onClick={() => onSearchChange("")} aria-label="清空搜索">清除</button>
          )}
        </div>
        {onRefreshModels && (
          <button
            type="button"
            className={s.mpHeaderRefresh}
            disabled={loading || refreshing}
            aria-label="刷新模型列表"
            title="刷新在线模型列表"
            onClick={() => onRefreshModels({ silent: false })}
          >
            <ImRefreshIcon aria-hidden="true" />
          </button>
        )}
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
          {currentSelection?.provider && <span>{isMoaProvider(currentProviderSlug) ? "多模型协作（MoA）" : currentSelection.provider}</span>}
          {pendingRoute && (
            <span data-testid="model-picker-pending-route">
              {pendingRoute.state === "awaiting_confirm"
                ? `待确认切换为 ${pendingRoute.model}`
                : `下轮将切换为 ${pendingRoute.model}`}
            </span>
          )}
          {freeProblem && <span>{freeProblem}</span>}
        </div>
        <span className={s.mpSwitchHint} data-instant-picker={instantModelPicker ? "true" : undefined}>
          {instantModelPicker
            ? `点选即生效并关闭 · ${defaultModelModifier} 单击同时设为默认模型`
            : `单击切换当前对话的模型 · ${defaultModelModifier} 单击同时设为默认模型`}
        </span>
      </div>

      {showMidTurnHint ? (
        <div
          className={mpStyles.midTurnHint}
          role="status"
          data-testid="model-picker-midturn-hint"
        >
          <SysInfoIcon size={12} aria-hidden="true" />
          <span>当前回合继续运行，所选将于下一轮生效</span>
        </div>
      ) : null}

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
                    : "请先到「订阅」授权账号或到「模型」配置 API Key，之后就能在这里切换。"}</span>
                  {hasActiveFilters && <button type="button" onClick={clearFilters}>清除筛选</button>}
                </div>
              ) : (
                <>
                  {renderSection("favorite", visible.favorite)}
                  {renderSection("recent", visible.recent)}
                  {renderSection("subscription", visible.subscription)}
                  {renderSection("api_local", visible.api_local)}
                  {renderSection("moa", visible.moa)}
                </>
              )}
            </div>
          </div>
          <div className={s.mpFilterBar}>
            <div className={s.mpGroupTabs} aria-label="模型分组">
              <button
                type="button"
                data-active={activeGroup === "all"}
                aria-pressed={activeGroup === "all"}
                onClick={() => setActiveGroup("all")}
              >
                <AiSkillsIcon aria-hidden="true" />全部 <span>{totalVisible}</span>
              </button>
              {groupTabOrder.map((group) => (
                <button
                  key={group}
                  type="button"
                  data-active={activeGroup === group}
                  aria-pressed={activeGroup === group}
                  onClick={() => setActiveGroup(group)}
                >
                  {GROUP_LABELS[group].tabLabel}<span>{visible[group].length}</span>
                </button>
              ))}
              {hasActiveFilters && (
                <button type="button" className={s.mpClearFilters} onClick={clearFilters}>重置</button>
              )}
            </div>
            <ModelPickerProviderFilters
              options={providerFilterOptions}
              totalCount={buckets.all.length}
              activeProvider={effectiveActiveProvider}
              onSelectProvider={setActiveProvider}
            />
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
