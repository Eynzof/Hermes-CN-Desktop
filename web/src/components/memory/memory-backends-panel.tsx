import { useMemo, useState } from "react";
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
import { useSupportedMemoryProviders } from "@/hooks/use-memory-provider-support";
import { MemoryProviderConfig } from "./memory-provider-config";
import { MemoryProviderStatus } from "./memory-provider-status";
import {
  formatCheckedAt,
  MEMORY_BACKEND_META,
  memoryBackendState,
} from "./memory-backend-utils";
import s from "./memory-backends.module.css";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface MemoryBackendsPanelProps {
  view: "config" | VisibleMemoryProvider;
}

export function MemoryBackendsPanel({ view }: MemoryBackendsPanelProps) {
  const isConfigView = view === "config";
  const selected: VisibleMemoryProvider = view === "config" ? "openviking" : view;
  const providersQuery = useMemoryProviders({ enabled: true });
  const supportedProviders = useSupportedMemoryProviders();
  const openVikingStatus = useMemoryProviderStatus("openviking", isConfigView || selected === "openviking");
  const hindsightStatus = useMemoryProviderStatus("hindsight", isConfigView || selected === "hindsight");
  const [actionError, setActionError] = useState("");
  const configQuery = useMemoryProviderConfig(selected, !isConfigView);
  const saveConfig = useSaveMemoryProviderConfig();
  const setupProvider = useSetupMemoryProvider();
  const setProvider = useSetMemoryProvider();

  const statusQueries = useMemo(() => ({
    openviking: openVikingStatus,
    hindsight: hindsightStatus,
  }), [openVikingStatus, hindsightStatus]);
  const selectedStatusQuery = statusQueries[selected];
  const selectedStatus = selectedStatusQuery.data;
  const active = providersQuery.data?.active ?? "";

  const activeStatus = VISIBLE_MEMORY_PROVIDERS.includes(active as VisibleMemoryProvider)
    ? statusQueries[active as VisibleMemoryProvider].data
    : undefined;
  const activeMeta = VISIBLE_MEMORY_PROVIDERS.includes(active as VisibleMemoryProvider)
    ? MEMORY_BACKEND_META[active as VisibleMemoryProvider]
    : undefined;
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
    setActionError("");
    try {
      await setProvider.mutateAsync(selected);
      await Promise.all([providersQuery.refetch(), selectedStatusQuery.refetch()]);
    } catch (error) {
      setActionError(message(error));
    }
  };

  const handleUseBuiltin = async () => {
    setActionError("");
    try {
      await setProvider.mutateAsync("");
      await providersQuery.refetch();
    } catch (error) {
      setActionError(message(error));
    }
  };

  if (isConfigView) {
    return (
      <section className={s.backendPanel}>
        <header className={s.backendSummary}>
          <div className={s.summaryIcon}><AiDatabaseIcon size={20} /></div>
          <div>
            <small>当前使用的后端</small>
            <strong>{activeMeta?.label ?? "未使用外置后端"}</strong>
            <span>{activeMeta ? overallState.label : "内置记忆照常可用"}</span>
          </div>
          <div className={s.summaryCheck}>
            <small>总体状态</small>
            <span className={s.stateBadge} data-tone={activeMeta ? overallState.tone : "muted"}>
              {activeMeta ? overallState.label : "未配置"}
            </span>
            <em>最后检查 {formatCheckedAt(activeStatus?.checked_at)}</em>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={openVikingStatus.isFetching || hindsightStatus.isFetching}
            onClick={refreshAll}
          >
            <ImRefreshIcon size={12} /> 刷新全部
          </Button>
        </header>

        <p className={s.backendIntro}>
          每个档案只能使用一个外置记忆后端。请先保存并检测，确认能连上后再设为当前使用；另一个后端的配置会保留。
        </p>

        {providersQuery.isError && <div className={s.inlineError}>记忆后端列表读取失败：{message(providersQuery.error)}</div>}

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
          <Button
            type="button"
            variant={selectedStatus?.active ? "outline" : "solid"}
            tone={selectedStatus?.active ? "neutral" : "accent"}
            size="sm"
            disabled={Boolean(selectedStatus?.active) || !selectedStatus?.healthy || setProvider.isPending}
            onClick={() => void handleActivate()}
          >
            {selectedStatus?.active ? <><CtrlCheckIcon size={12} /> 当前启用</> : "设为当前"}
          </Button>
        </div>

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
          error={actionError || (configQuery.error ? message(configQuery.error) : undefined)}
          onSave={handleSave}
          onSetup={handleSetup}
        />
      </div>
    </section>
  );
}
