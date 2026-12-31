import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "jotai";
import { Link } from "react-router-dom";
import { AiDatabaseIcon, CtrlCheckIcon, ImRefreshIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import {
  VISIBLE_MEMORY_PROVIDERS,
  useMemoryProviderConfig,
  useMemoryProviders,
  useMemoryProviderStatus,
  useSaveMemoryProviderConfig,
  useSetMemoryProvider,
  useSetupMemoryProvider,
  type VisibleMemoryProvider,
} from "@/hooks/use-memory";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useSupportedMemoryProviders } from "@/hooks/use-memory-provider-support";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { classifyOperationError } from "@/lib/error-normalizer";
import { useConfirm } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
import { MemoryProviderConfig } from "./memory-provider-config";
import { MemoryProviderStatus } from "./memory-provider-status";
import {
  formatCheckedAt,
  MEMORY_BACKEND_META,
  memoryBackendState,
} from "./memory-backend-utils";
import s from "./memory-backends.module.css";

function message(error: unknown): string {
  return classifyOperationError(error, {
    domain: "operation",
    fallbackTitle: "操作失败，请稍后重试",
  }).title;
}

export interface MemoryBackendsPanelProps {
  view: "config" | VisibleMemoryProvider;
}

export function MemoryBackendsPanel({ view }: MemoryBackendsPanelProps) {
  const profile = useActiveProfileName();
  return <MemoryBackendsPanelInner key={profile} profile={profile} view={view} />;
}

function MemoryBackendsPanelInner({ view, profile }: MemoryBackendsPanelProps & { profile: string }) {
  const store = useStore();
  const initialStoreProfileRef = useRef(store.get(activeProfileAtom));
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const isScopeActive = useCallback(
    (startGen: number, expectedStoreProfile: string) =>
      mountedRef.current &&
      isCurrentProfileGeneration(startGen) &&
      store.get(activeProfileAtom) === expectedStoreProfile,
    [store],
  );
  const isConfigView = view === "config";
  const selected: VisibleMemoryProvider = view === "config" ? "openviking" : view;
  const providersQuery = useMemoryProviders({ enabled: true });
  const supportedProviders = useSupportedMemoryProviders();
  const openVikingStatus = useMemoryProviderStatus("openviking", isConfigView || selected === "openviking");
  const hindsightStatus = useMemoryProviderStatus("hindsight", isConfigView || selected === "hindsight");
  const { confirm } = useConfirm();
  const [actionError, setActionError] = useState("");
  const [deactivating, setDeactivating] = useState(false);
  const deactivatingRef = useRef(false);
  const configQuery = useMemoryProviderConfig(selected, !isConfigView);
  const saveConfig = useSaveMemoryProviderConfig();
  const setupProvider = useSetupMemoryProvider();
  const setProvider = useSetMemoryProvider(profile);

  const statusQueries = useMemo(() => ({
    openviking: openVikingStatus,
    hindsight: hindsightStatus,
  }), [openVikingStatus, hindsightStatus]);
  const selectedStatusQuery = statusQueries[selected];
  const selectedStatus = selectedStatusQuery.data;
  const active = providersQuery.data?.active ?? "";
  const hasActiveExternal = Boolean(active);
  const isSelectedActive = active === selected || Boolean(selectedStatus?.active);
  const liveActiveProvider = active || (!isConfigView && selectedStatus?.active ? selected : "");
  const liveActiveProviderRef = useRef(liveActiveProvider);
  liveActiveProviderRef.current = liveActiveProvider;

  const activeStatus = VISIBLE_MEMORY_PROVIDERS.includes(active as VisibleMemoryProvider)
    ? statusQueries[active as VisibleMemoryProvider].data
    : undefined;
  const activeMeta = VISIBLE_MEMORY_PROVIDERS.includes(active as VisibleMemoryProvider)
    ? MEMORY_BACKEND_META[active as VisibleMemoryProvider]
    : undefined;
  const activeLabel = activeMeta?.label ?? (active || (!isConfigView && selectedStatus?.active ? MEMORY_BACKEND_META[selected].label : ""));
  const canDeactivate = isConfigView ? hasActiveExternal : (hasActiveExternal || Boolean(selectedStatus?.active));
  const overallState = memoryBackendState(activeStatus);
  // D-0061: a profile already on a provider this kernel can no longer run (Hindsight on 0.23+)
  // has no card to switch from, so the config page offers the way back to built-in memory.
  const activeUnsupported = Boolean(activeMeta) && !supportedProviders.includes(active as VisibleMemoryProvider);

  const refreshAll = () => {
    void providersQuery.refetch();
    void openVikingStatus.refetch();
    void hindsightStatus.refetch();
  };

  const handleSave = async (values: Record<string, unknown>) => {
    setActionError("");
    try {
      await saveConfig.mutateAsync({ provider: selected, values });
      await Promise.all([configQuery.refetch(), selectedStatusQuery.refetch(), providersQuery.refetch()]);
    } catch (error) {
      setActionError(message(error));
      throw error;
    }
  };

  const handleSetup = async () => {
    setActionError("");
    try {
      const result = await setupProvider.mutateAsync(selected);
      if (!result.ok) {
        const failed = result.results.find((step) => step.status === "failed");
        const reason = [failed?.error, failed?.stderr].find(
          (value): value is string => typeof value === "string" && value.trim().length > 0,
        );
        setActionError(reason ?? "依赖安装失败，请重试。");
      }
      await Promise.all([configQuery.refetch(), selectedStatusQuery.refetch(), providersQuery.refetch()]);
    } catch (error) {
      setActionError(message(error));
    }
  };

  const handleActivate = async () => {
    if (!selectedStatus?.healthy) return;
    const targetProfile = profile;
    const capturedStoreProfile = store.get(activeProfileAtom);
    const startGen = getProfileSwitchGeneration();
    setActionError("");
    try {
      await setProvider.mutateAsync({ provider: selected, profile: targetProfile });
      if (!isScopeActive(startGen, capturedStoreProfile)) return;
      await Promise.all([providersQuery.refetch(), selectedStatusQuery.refetch()]);
    } catch (error) {
      if (!isScopeActive(startGen, capturedStoreProfile)) return;
      setActionError(message(error));
    }
  };

  const handleUseBuiltin = async () => {
    const capturedStoreProfile = store.get(activeProfileAtom);
    const startGen = getProfileSwitchGeneration();
    setActionError("");
    try {
      await setProvider.mutateAsync("");
      if (!isScopeActive(startGen, capturedStoreProfile)) return;
      await providersQuery.refetch();
    } catch (error) {
      if (!isScopeActive(startGen, capturedStoreProfile)) return;
      setActionError(message(error));
    }
  };

  const handleDeactivateExternal = async () => {
    if (!canDeactivate || deactivatingRef.current || setProvider.isPending) return;
    // Capture target profile, active provider, and switch generation BEFORE opening confirm
    // so neither a soft profile switch (P0-2) nor a backend swap on the same profile (R3 P1-4)
    // while the dialog is open can disconnect an unintended provider.
    const targetProfile = profile;
    const capturedStoreProfile = initialStoreProfileRef.current;
    const startGen = getProfileSwitchGeneration();
    const capturedActiveProvider = liveActiveProviderRef.current;
    const capturedLabel = activeLabel || capturedActiveProvider;
    if (!capturedActiveProvider) return;
    deactivatingRef.current = true;
    setDeactivating(true);
    try {
      const confirmed = await confirm({
        title: "停用外置记忆",
        body: `停用「${capturedLabel}」后，当前档案将切回仅使用内置记忆（MEMORY.md / USER.md）。已保存的外置后端配置不会被删除，后续可随时重新启用。`,
        confirmLabel: "确认停用",
        cancelLabel: "取消",
        danger: true,
      });
      if (!confirmed || !isScopeActive(startGen, capturedStoreProfile)) return;
      if (liveActiveProviderRef.current !== capturedActiveProvider) {
        const currentLabel =
          MEMORY_BACKEND_META[liveActiveProviderRef.current as VisibleMemoryProvider]?.label ??
          liveActiveProviderRef.current;
        setActionError(
          liveActiveProviderRef.current
            ? `当前档案的外置记忆后端在确认期间已变更为「${currentLabel}」，已取消停用「${capturedLabel}」。`
            : "当前档案已切回仅使用内置记忆，无需重复停用。",
        );
        return;
      }
      const freshProviders = await providersQuery.refetch();
      if (!isScopeActive(startGen, capturedStoreProfile)) return;
      if (freshProviders?.isError || freshProviders?.error) {
        setActionError(
          `确认期间无法核对最新外置记忆状态（${message(freshProviders.error ?? "请求失败")}），已取消停用。`,
        );
        return;
      }
      if (freshProviders?.data !== undefined) {
        const latestActive = freshProviders.data.active ?? "";
        if (latestActive !== capturedActiveProvider) {
          const latestLabel =
            MEMORY_BACKEND_META[latestActive as VisibleMemoryProvider]?.label ?? latestActive;
          setActionError(
            latestActive
              ? `当前档案的外置记忆后端已变更为「${latestLabel}」，已取消停用「${capturedLabel}」。`
              : "当前档案已切回仅使用内置记忆，无需重复停用。",
          );
          return;
        }
      }
      setActionError("");
      await setProvider.mutateAsync({ provider: "", profile: targetProfile });
      if (!isScopeActive(startGen, capturedStoreProfile)) return;
      await Promise.all([
        providersQuery.refetch(),
        openVikingStatus.refetch(),
        hindsightStatus.refetch(),
      ]);
    } catch (error) {
      if (!isScopeActive(startGen, capturedStoreProfile)) return;
      setActionError(message(error));
    } finally {
      deactivatingRef.current = false;
      if (mountedRef.current) {
        setDeactivating(false);
      }
    }
  };

  if (isConfigView) {
    return (
      <section className={s.backendPanel}>
        <header className={s.backendSummary}>
          <div className={s.summaryIcon}><AiDatabaseIcon size={20} /></div>
          <div>
            <small>当前使用的后端</small>
            <strong>{activeLabel || "未使用外置后端"}</strong>
            <span>{activeMeta ? overallState.label : hasActiveExternal ? "外置后端已启用" : "内置记忆照常可用"}</span>
          </div>
          <div className={s.summaryCheck}>
            <small>总体状态</small>
            <span className={s.stateBadge} data-tone={activeMeta ? overallState.tone : hasActiveExternal ? "active" : "muted"}>
              {activeMeta ? overallState.label : hasActiveExternal ? "已启用" : "未配置"}
            </span>
            <em>最后检查 {formatCheckedAt(activeStatus?.checked_at)}</em>
          </div>
          <div className={s.summaryActions}>
            {hasActiveExternal && !activeUnsupported && (
              <Button
                type="button"
                variant="outline"
                tone="danger"
                size="sm"
                loading={deactivating}
                disabled={deactivating || setProvider.isPending}
                onClick={() => void handleDeactivateExternal()}
              >
                停用外置记忆
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={openVikingStatus.isFetching || hindsightStatus.isFetching}
              onClick={refreshAll}
            >
              <ImRefreshIcon size={12} /> 刷新全部
            </Button>
          </div>
        </header>

        <p className={s.backendIntro}>
          每个档案只能使用一个外置记忆后端。请先保存并检测，确认能连上后再设为当前使用；另一个后端的配置会保留。
        </p>

        {providersQuery.isError && <div className={s.inlineError} role="alert">记忆后端列表读取失败：{message(providersQuery.error)}</div>}
        {actionError && !activeUnsupported && <div className={s.inlineError} role="alert">{actionError}</div>}

        {activeUnsupported && (
          <div className={s.offlineHint} role="alert">
            <p>当前内核版本不再支持 {activeMeta?.label}，这个档案的外置记忆已无法使用。改用内置记忆后，可以再选其他后端。</p>
            <Button
              type="button"
              variant="solid"
              tone="accent"
              size="sm"
              disabled={setProvider.isPending}
              onClick={() => void handleUseBuiltin()}
            >
              改用内置记忆
            </Button>
            {actionError && <div className={s.inlineError}>{actionError}</div>}
          </div>
        )}

        <div className={s.backendSwitcher}>
          {supportedProviders.map((provider) => {
            const meta = MEMORY_BACKEND_META[provider];
            const status = statusQueries[provider].data;
            const state = memoryBackendState(status);
            return (
              <Link
                key={provider}
                to={`/${provider}`}
                className={s.backendLink}
                data-active={status?.active ? "true" : undefined}
              >
                <span className={s.backendCardHead}>
                  <strong>{meta.label}</strong>
                  <em className={s.stateBadge} data-tone={state.tone}>{state.label}</em>
                </span>
                <span>{meta.description}</span>
                <small>
                  {status?.version ? `v${status.version}` : statusQueries[provider].isFetching ? "检测中…" : "版本未知"}
                  {status?.active && <b><CtrlCheckIcon size={12} /> 当前</b>}
                </small>
              </Link>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <section className={s.backendPanel} data-view="provider">
      {providersQuery.isError && <div className={s.inlineError}>记忆后端列表读取失败：{message(providersQuery.error)}</div>}
      <div className={s.backendDetail} data-standalone="true">
        <div className={s.detailHeader}>
          <div>
            <small>配置</small>
            <strong>{MEMORY_BACKEND_META[selected].label}</strong>
          </div>
          <div className={s.detailHeaderActions}>
            {isSelectedActive ? (
              <>
                <span className={s.stateBadge} data-tone="active">
                  <CtrlCheckIcon size={12} /> 当前启用
                </span>
                <Button
                  type="button"
                  variant="outline"
                  tone="danger"
                  size="sm"
                  loading={deactivating}
                  disabled={deactivating || setProvider.isPending}
                  onClick={() => void handleDeactivateExternal()}
                >
                  停用外置记忆
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="solid"
                tone="accent"
                size="sm"
                disabled={!selectedStatus?.healthy || setProvider.isPending || deactivating}
                onClick={() => void handleActivate()}
              >
                设为当前
              </Button>
            )}
          </div>
        </div>

        {actionError && <div className={s.inlineError} role="alert">{actionError}</div>}

        {!selectedStatus?.reachable && selectedStatus?.configured && (
          <div className={s.offlineHint}>{MEMORY_BACKEND_META[selected].offlineHint}</div>
        )}

        <MemoryProviderStatus
          provider={selected}
          status={selectedStatus}
          loading={selectedStatusQuery.isLoading}
          refreshing={selectedStatusQuery.isFetching}
          onRefresh={() => void selectedStatusQuery.refetch()}
        />

        {setupProvider.data?.ok && setupProvider.data.provider === selected &&
          setupProvider.data.results.some((step) => step.status === "restart_required") && (
          <p role="status">外置记忆组件已安装，重启 Hermes 后生效。</p>
        )}
        <MemoryProviderConfig
          provider={selected}
          config={configQuery.data}
          loading={configQuery.isLoading}
          saving={saveConfig.isPending}
          setupPending={setupProvider.isPending}
          error={configQuery.error ? message(configQuery.error) : undefined}
          onSave={handleSave}
          onSetup={handleSetup}
        />
      </div>
    </section>
  );
}
