import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChatDeleteIcon,
  CtrlArrowDownIcon,
  CtrlArrowUpIcon,
  CtrlPlusIcon,
} from "@hermes/icons";
import { ConfigResponse } from "@hermes/protocol";
import { Alert, Button, Input, Select } from "@hermes/shared-ui";
import { StableActionButton } from "@/components/ui/stable-action-button";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { runtime } from "@/lib/runtime";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import {
  desktopRuntimeProvider,
  providerHasSavedCredentials,
  type EnvVarPreviewMap,
  type ProviderPreset,
} from "@/lib/provider-catalog";
import {
  buildFallbackChainPatch,
  createFallbackRowId,
  defaultModelForFallbackProvider,
  fallbackChainFingerprint,
  fallbackModelOptionsForProvider,
  findProviderPresetForFallback,
  hasLegacyFallbackModel,
  readFallbackChain,
  redactFallbackBaseUrl,
  resolveFallbackProviderFields,
  UNSAFE_FALLBACK_MIGRATION_MESSAGE,
  type FallbackChainItem,
} from "@/lib/fallback-chain";
import s from "./fallback-chain-panel.module.css";

interface FallbackChainPanelProps {
  profile?: string;
  config: Record<string, unknown>;
  rawConfig?: Record<string, unknown>;
  providers: ProviderPreset[];
  envVars: EnvVarPreviewMap;
  currentProviderId: string;
  onSave: (patch: Record<string, unknown>) => Promise<unknown>;
}

interface RawSyncToken {
  rawData: Record<string, unknown> | undefined;
  updatedAt: number;
  syncKey: string;
}

const CACHE_WAIT_THRESHOLD_PRESETS = [
  { value: 0, label: "关闭" },
  { value: 30, label: "30 秒" },
  { value: 60, label: "60 秒" },
  { value: 120, label: "120 秒" },
] as const;

const PRESET_THRESHOLD_VALUES = new Set<number>(
  CACHE_WAIT_THRESHOLD_PRESETS.map((preset) => preset.value),
);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readMinSwitchResetSeconds(raw: Record<string, unknown> | undefined): number {
  if (!raw || !isPlainRecord(raw.fallback)) return 0;
  const candidate = raw.fallback.min_switch_reset_seconds;
  if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
    return Math.round(candidate);
  }
  if (typeof candidate === "string" && candidate.trim()) {
    const parsed = Number(candidate);
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  return 0;
}

function selectValueForItem(
  providerId: string,
  providers: readonly ProviderPreset[],
): string {
  const matched = findProviderPresetForFallback(providerId, providers);
  return matched ? desktopRuntimeProvider(matched.id) : providerId;
}

export function FallbackChainPanel({
  profile = "default",
  config,
  rawConfig: rawConfigProp,
  providers,
  envVars,
  currentProviderId,
  onSave,
}: FallbackChainPanelProps) {
  const baseDatalistId = useId();
  const queryClient = useQueryClient();
  const rawConfigQueryKey = useMemo(() => ["config", profile, "raw"] as const, [profile]);
  const shouldFetchRaw = rawConfigProp === undefined && Boolean(profile) && runtime.isBackendReady();
  const rawConfigQuery = useQuery<Record<string, unknown>>({
    queryKey: rawConfigQueryKey,
    queryFn: ({ signal }) =>
      fetchJSON(
        withProfileQuery("/api/config?include_defaults=false", profile),
        { signal },
        ConfigResponse,
      ),
    enabled: shouldFetchRaw,
    staleTime: 60_000,
    gcTime: CONFIG_GC_TIME_MS,
    refetchOnWindowFocus: false,
    retry: false,
  });

  // Never fall back to the expanded `config` for fallback rows: wait strictly for
  // unexpanded `/api/config?include_defaults=false` so expanded secrets cannot render.
  const resolvedRawConfig = useMemo(() => {
    if (rawConfigProp !== undefined) return rawConfigProp;
    if (rawConfigQuery.isSuccess && !rawConfigQuery.isError && isPlainRecord(rawConfigQuery.data)) {
      return rawConfigQuery.data;
    }
    return undefined;
  }, [rawConfigProp, rawConfigQuery.data, rawConfigQuery.isError, rawConfigQuery.isSuccess]);

  const rawConfigReady = resolvedRawConfig !== undefined;
  const rawConfigRefreshing = shouldFetchRaw && rawConfigQuery.isFetching;
  const rawConfigError =
    rawConfigProp === undefined &&
    (rawConfigQuery.isError || (rawConfigQuery.isSuccess && !isPlainRecord(rawConfigQuery.data)));
  const rawVersion =
    rawConfigProp !== undefined ? 1 : rawConfigQuery.isSuccess ? rawConfigQuery.dataUpdatedAt : -1;

  const savedItems = useMemo(
    () => (resolvedRawConfig ? readFallbackChain(resolvedRawConfig) : []),
    [resolvedRawConfig],
  );
  const savedFingerprint = useMemo(() => fallbackChainFingerprint(savedItems), [savedItems]);
  const legacyPresent = useMemo(
    () => (resolvedRawConfig ? hasLegacyFallbackModel(resolvedRawConfig) : false),
    [resolvedRawConfig],
  );
  const savedWaitThresholdSeconds = useMemo(
    () => (resolvedRawConfig ? readMinSwitchResetSeconds(resolvedRawConfig) : 0),
    [resolvedRawConfig],
  );
  const serverSyncKey = useMemo(
    () =>
      `${rawConfigReady ? 1 : 0}|${savedFingerprint}|${savedWaitThresholdSeconds}|${legacyPresent ? 1 : 0}|${savedItems.some((item) => item.strippedInlineSecret) ? 1 : 0}|${savedItems.some((item) => item.unsafeMigration) ? 1 : 0}`,
    [legacyPresent, rawConfigReady, savedFingerprint, savedItems, savedWaitThresholdSeconds],
  );

  const [items, setItems] = useState<FallbackChainItem[]>(() =>
    rawConfigProp !== undefined ? savedItems : [],
  );
  const [waitThresholdSeconds, setWaitThresholdSeconds] = useState<number>(() =>
    rawConfigProp !== undefined ? savedWaitThresholdSeconds : 0,
  );
  const [syncedToken, setSyncedToken] = useState<RawSyncToken>(() => ({
    rawData: rawConfigProp,
    updatedAt: rawConfigProp !== undefined ? 1 : -1,
    syncKey: rawConfigProp !== undefined ? serverSyncKey : "",
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState(false);
  const syncedTokenRef = useRef<RawSyncToken>(syncedToken);
  syncedTokenRef.current = syncedToken;

  const isSyncedToLatestRaw =
    rawConfigReady &&
    !rawConfigRefreshing &&
    syncedToken.rawData === resolvedRawConfig &&
    syncedToken.updatedAt === rawVersion &&
    syncedToken.syncKey === serverSyncKey;

  const rawConfigBlocked = !rawConfigReady || rawConfigRefreshing || !isSyncedToLatestRaw;

  const currentFingerprint = useMemo(() => fallbackChainFingerprint(items), [items]);
  const chainDirty = rawConfigReady && currentFingerprint !== savedFingerprint;
  const waitThresholdDirty = rawConfigReady && waitThresholdSeconds !== savedWaitThresholdSeconds;
  const isDirty = rawConfigReady && (chainDirty || waitThresholdDirty);

  useEffect(() => {
    if (!rawConfigReady) {
      if (syncedTokenRef.current.rawData !== undefined || syncedTokenRef.current.updatedAt !== -1) {
        const cleared: RawSyncToken = { rawData: undefined, updatedAt: -1, syncKey: "" };
        syncedTokenRef.current = cleared;
        setSyncedToken(cleared);
        setItems([]);
        setWaitThresholdSeconds(0);
        setError("");
      }
      return;
    }
    if (rawConfigRefreshing) return;
    if (
      syncedTokenRef.current.rawData !== resolvedRawConfig ||
      syncedTokenRef.current.updatedAt !== rawVersion ||
      syncedTokenRef.current.syncKey !== serverSyncKey
    ) {
      const next: RawSyncToken = {
        rawData: resolvedRawConfig,
        updatedAt: rawVersion,
        syncKey: serverSyncKey,
      };
      syncedTokenRef.current = next;
      setSyncedToken(next);
      setItems(savedItems);
      setWaitThresholdSeconds(savedWaitThresholdSeconds);
      setError("");
    }
  }, [rawConfigReady, rawConfigRefreshing, rawVersion, resolvedRawConfig, savedItems, savedWaitThresholdSeconds, serverSyncKey]);

  const { configuredProviders, otherProviders } = useMemo(() => {
    const configured: ProviderPreset[] = [];
    const others: ProviderPreset[] = [];
    for (const provider of providers) {
      if (providerHasSavedCredentials(config as Record<string, any>, provider.id, envVars, provider)) {
        configured.push(provider);
      } else {
        others.push(provider);
      }
    }
    return { configuredProviders: configured, otherProviders: others };
  }, [config, envVars, providers]);

  const knownRuntimeIds = useMemo(
    () => new Set(providers.map((provider) => desktopRuntimeProvider(provider.id))),
    [providers],
  );

  const hasStrippedInlineSecret = useMemo(
    () => items.some((item) => item.strippedInlineSecret),
    [items],
  );
  const hasUnsafeMigration = useMemo(
    () => items.some((item) => item.unsafeMigration),
    [items],
  );
  const needsChainSave =
    chainDirty || (!hasUnsafeMigration && (legacyPresent || hasStrippedInlineSecret));
  const chainBlockedByUnsafe = hasUnsafeMigration && chainDirty;
  const canSave =
    !rawConfigBlocked &&
    !chainBlockedByUnsafe &&
    (needsChainSave || waitThresholdDirty);

  const isRawFreshForSave = () => {
    if (rawConfigProp !== undefined) return true;
    const liveState = queryClient.getQueryState<Record<string, unknown>>(rawConfigQueryKey);
    if (!liveState) return false;
    if (liveState.status !== "success" || liveState.fetchStatus === "fetching" || liveState.isInvalidated) {
      return false;
    }
    return (
      liveState.data === syncedTokenRef.current.rawData &&
      liveState.dataUpdatedAt === syncedTokenRef.current.updatedAt
    );
  };

  const handleAddItem = () => {
    if (rawConfigBlocked || !resolvedRawConfig) return;
    setError("");
    setSavedNotice(false);
    const used = new Set(items.map((item) => item.provider.trim().toLowerCase()));
    const currentRuntime = desktopRuntimeProvider(currentProviderId).toLowerCase();
    const pick =
      configuredProviders.find((p) => {
        const slug = desktopRuntimeProvider(p.id).toLowerCase();
        return slug !== currentRuntime && !used.has(slug);
      }) ??
      configuredProviders.find((p) => !used.has(desktopRuntimeProvider(p.id).toLowerCase())) ??
      configuredProviders[0] ??
      providers.find((p) => desktopRuntimeProvider(p.id).toLowerCase() !== currentRuntime) ??
      providers[0];

    const providerId = pick ? desktopRuntimeProvider(pick.id) : "";
    const resolved = providerId
      ? resolveFallbackProviderFields(providerId, resolvedRawConfig, providers)
      : { provider: "" };
    const defaultModel = providerId
      ? defaultModelForFallbackProvider(providerId, resolvedRawConfig, providers)
      : "";

    setItems((prev) => [
      ...prev,
      {
        id: createFallbackRowId(),
        ...resolved,
        model: defaultModel,
      },
    ]);
  };

  const handleProviderChange = (index: number, nextProviderId: string) => {
    if (rawConfigBlocked || !resolvedRawConfig) return;
    setError("");
    setSavedNotice(false);
    const resolved = resolveFallbackProviderFields(nextProviderId, resolvedRawConfig, providers);
    const modelOptions = fallbackModelOptionsForProvider(nextProviderId, resolvedRawConfig, providers, "");
    const nextDefault = defaultModelForFallbackProvider(nextProviderId, resolvedRawConfig, providers);

    setItems((prev) =>
      prev.map((item, idx) => {
        if (idx !== index) return item;
        const keepModel = item.model.trim() && modelOptions.includes(item.model.trim());
        return {
          id: item.id,
          ...resolved,
          model: keepModel ? item.model : nextDefault,
        };
      }),
    );
  };

  const handleModelChange = (index: number, nextModel: string) => {
    if (rawConfigBlocked) return;
    setError("");
    setSavedNotice(false);
    setItems((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, model: nextModel } : item)),
    );
  };

  const handleMove = (index: number, delta: -1 | 1) => {
    if (rawConfigBlocked) return;
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    setError("");
    setSavedNotice(false);
    setItems((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved!);
      return next;
    });
  };

  const handleDelete = (index: number) => {
    if (rawConfigBlocked) return;
    setError("");
    setSavedNotice(false);
    setItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleClear = () => {
    if (rawConfigBlocked) return;
    setError("");
    setSavedNotice(false);
    setItems([]);
  };

  const handleReset = () => {
    if (rawConfigBlocked) return;
    setError("");
    setSavedNotice(false);
    setItems(savedItems);
    setWaitThresholdSeconds(savedWaitThresholdSeconds);
  };

  const handleSelectWaitThreshold = (seconds: number) => {
    if (rawConfigBlocked) return;
    setError("");
    setSavedNotice(false);
    setWaitThresholdSeconds(seconds);
  };

  const handleSave = async () => {
    if (rawConfigBlocked || !isRawFreshForSave() || !canSave) return;
    setError("");
    setSavedNotice(false);
    const patch: Record<string, unknown> = {};
    if (needsChainSave) {
      try {
        Object.assign(patch, buildFallbackChainPatch(resolvedRawConfig, items));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    if (waitThresholdDirty) {
      const existingFallback = isPlainRecord(resolvedRawConfig?.fallback)
        ? resolvedRawConfig.fallback
        : {};
      patch.fallback = {
        ...existingFallback,
        min_switch_reset_seconds: waitThresholdSeconds,
      };
    }
    if (Object.keys(patch).length === 0) return;

    setSaving(true);
    try {
      await onSave(patch);
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存回退模型链失败，请重试。");
    } finally {
      setSaving(false);
    }
  };

  const badgeText = rawConfigError
    ? "读取失败"
    : !rawConfigReady
      ? "校验中"
      : items.length > 0
        ? `已配置 ${items.length} 项`
        : "未配置";

  return (
    <section
      className={s.panel}
      data-testid="fallback-chain-section"
      aria-label="回退模型链"
    >
      <div className={s.header}>
        <div className={s.headerMain}>
          <div className={s.titleRow}>
            <h3 className={s.title}>回退模型链</h3>
            <span
              className={s.countBadge}
              data-active={rawConfigReady && items.length > 0 ? "true" : undefined}
            >
              {badgeText}
            </span>
          </div>
          <p className={s.desc}>
            主模型限流、超时或服务异常时，按下方顺序自动切换备用服务商与模型。回退项只引用已配置的服务商和密钥环境变量，不会把明文 API Key 写入配置文件。
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          leadingIcon={<CtrlPlusIcon size={12} />}
          disabled={saving || rawConfigBlocked}
          onClick={handleAddItem}
        >
          添加回退项
        </Button>
      </div>

      {rawConfigError && (
        <Alert tone="warning" size="sm">
          无法读取未展开的原始配置，为防止展开密钥落盘或误迁移，已锁定回退链展示与保存。请重试或在 <code>config.yaml</code> 中手动调整。
        </Alert>
      )}
      {rawConfigReady && rawConfigRefreshing && (
        <Alert tone="neutral" size="sm">
          正在刷新最新原始配置（<code>config.yaml</code>），刷新完成前暂时锁定编辑与保存…
        </Alert>
      )}
      {rawConfigReady && !rawConfigRefreshing && legacyPresent && !hasUnsafeMigration && (
        <Alert tone="neutral" size="sm">
          检测到旧版 <code>fallback_model</code> 配置，已自动合并到下方列表；保存后将统一写入 <code>fallback_providers</code>。
        </Alert>
      )}
      {rawConfigReady && hasUnsafeMigration && (
        <Alert tone="warning" size="sm">
          检测到回退配置{UNSAFE_FALLBACK_MIGRATION_MESSAGE}。为避免展开后的密钥写入配置或丢失原有凭据引用，已拦截直接迁移保存。
        </Alert>
      )}
      {rawConfigReady && !rawConfigRefreshing && hasStrippedInlineSecret && !hasUnsafeMigration && (
        <Alert tone="warning" size="sm">
          检测到手写配置中含有与 <code>key_env</code> 等价的冗余内联引用。保存时将移除冗余 <code>api_key</code>，仅保留 <code>key_env</code> 环境变量引用。
        </Alert>
      )}

      {!rawConfigReady ? (
        rawConfigError ? (
          <div className={s.empty} role="status">
            <span>未能获取未展开的原始配置，已隐藏现有条目以防展开密钥暴露。</span>{" "}
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={rawConfigRefreshing}
              onClick={() => void rawConfigQuery.refetch()}
            >
              重试
            </Button>
          </div>
        ) : (
          <div className={s.empty} role="status">
            正在读取并校验未展开的原始配置（<code>config.yaml</code>）…
          </div>
        )
      ) : items.length === 0 ? (
        <div className={s.empty}>
          尚未配置回退模型。点击右上角「添加回退项」，按优先级添加 1 个或多个备用模型即可在主模型不可用时自动接管。
        </div>
      ) : (
        <div className={s.list}>
          {items.map((item, index) => {
            const rank = index + 1;
            const selectedValue = selectValueForItem(item.provider, providers);
            const matchedPreset = findProviderPresetForFallback(item.provider, providers);
            const hasSavedCreds = matchedPreset
              ? providerHasSavedCredentials(
                  config as Record<string, any>,
                  matchedPreset.id,
                  envVars,
                  matchedPreset,
                )
              : true;
            const modelOptions = fallbackModelOptionsForProvider(
              item.provider,
              resolvedRawConfig,
              providers,
              item.model,
            );
            const datalistId = `${baseDatalistId}-models-${item.id}`;
            const displayBaseUrl = item.base_url ? redactFallbackBaseUrl(item.base_url) : "";

            return (
              <div key={item.id} className={s.row} data-testid="fallback-chain-row">
                <div className={s.rowMain}>
                  <span className={s.rank} aria-hidden="true">
                    #{rank}
                  </span>

                  <Select
                    aria-label={`回退服务商 ${rank}`}
                    value={selectedValue}
                    disabled={saving || rawConfigBlocked}
                    onChange={(event) => handleProviderChange(index, event.target.value)}
                  >
                    {!selectedValue && <option value="">选择服务商…</option>}
                    {selectedValue && !knownRuntimeIds.has(selectedValue) && (
                      <option value={selectedValue}>手写服务商 · {selectedValue}</option>
                    )}
                    {configuredProviders.length > 0 && (
                      <optgroup label="已配置密钥">
                        {configuredProviders.map((provider) => {
                          const value = desktopRuntimeProvider(provider.id);
                          return (
                            <option key={provider.id} value={value}>
                              {provider.name} ({value})
                            </option>
                          );
                        })}
                      </optgroup>
                    )}
                    {otherProviders.length > 0 && (
                      <optgroup label="其他预设服务商">
                        {otherProviders.map((provider) => {
                          const value = desktopRuntimeProvider(provider.id);
                          return (
                            <option key={provider.id} value={value}>
                              {provider.name} ({value})
                            </option>
                          );
                        })}
                      </optgroup>
                    )}
                  </Select>

                  <Input
                    aria-label={`回退模型 ${rank}`}
                    mono
                    list={datalistId}
                    value={item.model}
                    disabled={saving || rawConfigBlocked}
                    placeholder="输入或选择模型 ID"
                    onChange={(event) => handleModelChange(index, event.target.value)}
                  />
                  <datalist id={datalistId}>
                    {modelOptions.map((modelId) => (
                      <option key={modelId} value={modelId} />
                    ))}
                  </datalist>

                  <div className={s.rowActions}>
                    <button
                      type="button"
                      className={s.iconBtn}
                      aria-label={`上移第 ${rank} 项`}
                      title="上移优先级"
                      disabled={saving || rawConfigBlocked || index === 0}
                      onClick={() => handleMove(index, -1)}
                    >
                      <CtrlArrowUpIcon size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={s.iconBtn}
                      aria-label={`下移第 ${rank} 项`}
                      title="下移优先级"
                      disabled={saving || rawConfigBlocked || index === items.length - 1}
                      onClick={() => handleMove(index, 1)}
                    >
                      <CtrlArrowDownIcon size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={s.iconBtn}
                      data-tone="danger"
                      aria-label={`删除第 ${rank} 项`}
                      title="删除此回退项"
                      disabled={saving || rawConfigBlocked}
                      onClick={() => handleDelete(index)}
                    >
                      <ChatDeleteIcon size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {(displayBaseUrl || item.key_env || !hasSavedCreds || item.fromLegacy || item.unsafeMigration) && (
                  <div className={s.rowMeta}>
                    {displayBaseUrl && <span className={s.metaTag}>{displayBaseUrl}</span>}
                    {item.key_env && <span className={s.metaTag}>密钥变量：{item.key_env}</span>}
                    {item.fromLegacy && <span className={s.metaTag}>来自 fallback_model</span>}
                    {item.unsafeMigration && (
                      <span className={s.metaWarn}>
                        {UNSAFE_FALLBACK_MIGRATION_MESSAGE}
                        {item.unsafeFields?.length ? `（${item.unsafeFields.join("、")}）` : ""}
                      </span>
                    )}
                    {!item.unsafeMigration && !hasSavedCreds && (
                      <span className={s.metaWarn}>未检测到该服务商已保存密钥，触发回退时可能跳过</span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {rawConfigReady ? (
        <div className={s.cacheWaitBox} data-testid="fallback-cache-wait-box">
          <div className={s.cacheWaitHead}>
            <div className={s.cacheWaitTitleWrap}>
              <span className={s.cacheWaitTitle}>保缓存等待阈值</span>
              {!PRESET_THRESHOLD_VALUES.has(waitThresholdSeconds) ? (
                <span className={s.cacheWaitCustomBadge} data-testid="fallback-cache-wait-custom">
                  当前自定义：{waitThresholdSeconds} 秒
                </span>
              ) : null}
            </div>
            <div
              className={s.cacheWaitPresets}
              role="radiogroup"
              aria-label="保缓存等待阈值"
            >
              {CACHE_WAIT_THRESHOLD_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  role="radio"
                  aria-checked={waitThresholdSeconds === preset.value}
                  data-active={waitThresholdSeconds === preset.value ? "true" : undefined}
                  className={s.cacheWaitPresetBtn}
                  disabled={saving || rawConfigBlocked}
                  onClick={() => handleSelectWaitThreshold(preset.value)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
          <p className={s.cacheWaitHint}>
            主模型遇到短限流且预计恢复时间短于该阈值时，优先原地等待重试而不立即切换备用模型，以保留已有对话的 Prompt Cache 避免重建上下文成本；设为「关闭」时立即走回退链。
          </p>
        </div>
      ) : null}

      {error && (
        <Alert tone="danger" size="sm">
          {error}
        </Alert>
      )}

      <div className={s.footer}>
        <div className={s.footerGroup}>
          <StableActionButton
            type="button"
            variant="primary"
            className={s.saveActionBtn}
            label="保存回退链"
            busyLabel="保存中…"
            busy={saving}
            disabled={!canSave}
            onClick={() => void handleSave()}
          />
          {isDirty && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving || rawConfigBlocked}
              onClick={handleReset}
            >
              还原
            </Button>
          )}
          {rawConfigReady && items.length > 0 && (
            <Button
              type="button"
              variant="outline"
              tone="danger"
              size="sm"
              disabled={saving || rawConfigBlocked}
              onClick={handleClear}
            >
              清空
            </Button>
          )}
        </div>
        {savedNotice && !isDirty && (
          <span className={s.savedHint} role="status">
            ✓ 回退模型链已保存
          </span>
        )}
      </div>
    </section>
  );
}
