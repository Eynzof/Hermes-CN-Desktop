import { useCallback, useMemo, useState } from "react";
import type {
  AgentPluginInstallRequest,
  PluginCatalogEntry,
} from "@hermes/protocol";
import { isDemoMode } from "@/demo/flag";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import {
  detectScanBlockFromHttpError,
  isUnsupportedPluginEndpointError,
  useInstallPlugin,
  usePluginAutoUpdate,
  usePluginsCatalog,
  usePluginsHub,
  useRemovePlugin,
  useRescanPlugins,
  useSetPluginAutoUpdate,
  useTogglePluginEnabled,
  useUpdateAllPlugins,
  useUpdatePlugin,
} from "@/hooks/use-plugins";
import { runtime } from "@/lib/runtime";
import {
  BUNDLED_ONLY_NOTICE_TEXT,
  buildInstalledPlugins,
  formatPluginError,
  isBundledOnlyPluginMode,
  isBundledOnlyRefusalText,
  sanitizePluginMessage,
  type InstalledPluginView,
  type PluginReviewPrompt,
} from "./plugin-model";
import type { PluginDrawerTarget } from "./plugin-detail-drawer";

export interface PluginNotice {
  tone: "ok" | "warn" | "err";
  text: string;
  reviewNames?: string[];
}

export function usePluginsController() {
  const hubQuery = usePluginsHub();
  const hubUnsupported = hubQuery.isError && isUnsupportedPluginEndpointError(hubQuery.error);
  const runtimeInfoQuery = useRuntimeInfo();

  const catalogQuery = usePluginsCatalog(!hubUnsupported);
  const catalogUnsupported =
    catalogQuery.isError && isUnsupportedPluginEndpointError(catalogQuery.error);

  const autoUpdateQuery = usePluginAutoUpdate(!hubUnsupported);
  const autoUpdateUnsupported =
    autoUpdateQuery.isError && isUnsupportedPluginEndpointError(autoUpdateQuery.error);

  const toggleMut = useTogglePluginEnabled();
  const installMut = useInstallPlugin();
  const updateMut = useUpdatePlugin();
  const updateAllMut = useUpdateAllPlugins();
  const removeMut = useRemovePlugin();
  const setAutoUpdateMut = useSetPluginAutoUpdate();
  const rescanMut = useRescanPlugins();

  const [serverRefusedBundledOnly, setServerRefusedBundledOnly] = useState(false);
  const [notice, setNotice] = useState<PluginNotice | null>(null);
  const [drawerKey, setDrawerKey] = useState<
    { kind: "installed"; id: string } | { kind: "catalog"; name: string } | null
  >(null);
  const [installUrlOpen, setInstallUrlOpen] = useState(false);
  const [installUrlError, setInstallUrlError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<InstalledPluginView | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [reviewPrompt, setReviewPrompt] = useState<PluginReviewPrompt | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [installingKey, setInstallingKey] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const installedSummary = useMemo(
    () => buildInstalledPlugins(hubQuery.data, catalogQuery.data),
    [hubQuery.data, catalogQuery.data],
  );
  const catalogEntries = useMemo(
    () => catalogQuery.data?.entries ?? [],
    [catalogQuery.data],
  );
  const bundledOnly = useMemo(
    () =>
      isBundledOnlyPluginMode({
        demoMode: isDemoMode(),
        platform: runtime.platform,
        managedConnection: runtime.isManaged(),
        runtimeInfo: runtimeInfoQuery.data ?? null,
        hub: hubQuery.data,
        serverRefusedBundledOnly,
      }),
    [hubQuery.data, runtimeInfoQuery.data, serverRefusedBundledOnly],
  );

  // Resolve drawer target against live query data so toggling/updating reflects immediately.
  const drawerTarget: PluginDrawerTarget | null = useMemo(() => {
    if (!drawerKey) return null;
    if (drawerKey.kind === "installed") {
      const found = installedSummary.items.find((item) => item.id === drawerKey.id);
      return found ? { kind: "installed", plugin: found } : null;
    }
    const found = catalogEntries.find((entry) => entry.name === drawerKey.name);
    return found ? { kind: "catalog", entry: found } : null;
  }, [catalogEntries, drawerKey, installedSummary.items]);

  const handleToggle = useCallback(
    async (plugin: InstalledPluginView, nextEnabled: boolean) => {
      setNotice(null);
      setTogglingId(plugin.id);
      try {
        const res = await toggleMut.mutateAsync({ name: plugin.apiName, enabled: nextEnabled });
        if (!res.ok) {
          setNotice({
            tone: "err",
            text: sanitizePluginMessage(res.error || "切换插件状态失败。"),
          });
          return;
        }
        if (res.restart_required) {
          setNotice({
            tone: "warn",
            text: `已${nextEnabled ? "启用" : "停用"}插件 ${plugin.displayName}，重启内核或开启新对话后生效。`,
          });
        } else {
          setNotice({
            tone: "ok",
            text: `已${nextEnabled ? "启用" : "停用"}插件 ${plugin.displayName}。`,
          });
        }
      } catch (err) {
        setNotice({ tone: "err", text: formatPluginError(err) });
      } finally {
        setTogglingId(null);
      }
    },
    [toggleMut],
  );

  const runInstall = useCallback(
    async (
      request: AgentPluginInstallRequest,
      displayName: string,
      origin: "page" | "url-dialog" | "review-dialog",
    ) => {
      const key = request.catalog_name || request.identifier;
      const fromUrlDialog = origin === "url-dialog";
      const fromReviewDialog = origin === "review-dialog";
      setNotice(null);
      if (fromUrlDialog) setInstallUrlError(null);
      if (fromReviewDialog) setReviewError(null);
      setInstallingKey(key);
      try {
        const res = await installMut.mutateAsync(request);
        if (res.consent_required) {
          if (fromUrlDialog) setInstallUrlOpen(false);
          setReviewError(null);
          setReviewPrompt({
            kind: "consent",
            mode: "install",
            pluginName: res.plugin_name || key,
            displayName,
            installRequest: request,
            sha: res.sha,
            capabilityHash: res.capability_hash ?? res.hash,
            delta: res.delta,
            deltaLines: res.delta_lines ?? [],
            declaredCapabilities: res.declared_capabilities,
            capabilityDescriptions: res.capability_descriptions,
            message: res.error ? sanitizePluginMessage(res.error) : undefined,
          });
          return;
        }
        if (res.scan_blocked) {
          if (fromUrlDialog) setInstallUrlOpen(false);
          setReviewError(null);
          setReviewPrompt({
            kind: "scan",
            mode: "install",
            pluginName: res.plugin_name || key,
            displayName,
            installRequest: request,
            verdict: res.scan_verdict || "caution",
            findings: res.scan_findings ?? [],
            message: res.error ? sanitizePluginMessage(res.error) : undefined,
          });
          return;
        }
        if (!res.ok) {
          const message = sanitizePluginMessage(res.error || "安装插件失败。");
          if (isBundledOnlyRefusalText(message)) {
            setServerRefusedBundledOnly(true);
            setInstallUrlOpen(false);
            setReviewPrompt(null);
            setNotice({ tone: "warn", text: BUNDLED_ONLY_NOTICE_TEXT });
            return;
          }
          if (fromUrlDialog) setInstallUrlError(message);
          else if (fromReviewDialog) setReviewError(message);
          else setNotice({ tone: "err", text: message });
          return;
        }

        setInstallUrlOpen(false);
        setInstallUrlError(null);
        setReviewPrompt(null);
        setReviewError(null);

        const installedName = res.plugin_name || displayName;
        const notes: string[] = [];
        if (res.enabled === false) notes.push("当前未启用，可在已安装列表开启");
        if (res.missing_env && res.missing_env.length > 0) {
          notes.push(`还需配置环境变量：${res.missing_env.join("、")}`);
        }
        if (res.warnings && res.warnings.length > 0) {
          notes.push(`注意事项：${res.warnings.map(sanitizePluginMessage).join("；")}`);
        }
        if (res.restart_required) notes.push("重启内核后完全生效");
        const suffix = notes.length > 0 ? `（${notes.join("；")}）` : "";
        setNotice({
          tone:
            (res.missing_env && res.missing_env.length > 0) ||
            (res.warnings && res.warnings.length > 0) ||
            res.restart_required
              ? "warn"
              : "ok",
          text: `已安装插件 ${installedName}${suffix}。`,
        });
      } catch (err) {
        const scanBlock = detectScanBlockFromHttpError(err);
        if (scanBlock) {
          if (fromUrlDialog) setInstallUrlOpen(false);
          setReviewError(null);
          setReviewPrompt({
            kind: "scan",
            mode: "install",
            pluginName: key,
            displayName,
            installRequest: request,
            verdict: scanBlock.verdict,
            findings: [],
            message: sanitizePluginMessage(scanBlock.detail),
          });
          return;
        }
        const message = formatPluginError(err);
        if (isBundledOnlyRefusalText(message)) {
          setServerRefusedBundledOnly(true);
          setInstallUrlOpen(false);
          setReviewPrompt(null);
          setNotice({ tone: "warn", text: BUNDLED_ONLY_NOTICE_TEXT });
          return;
        }
        if (fromUrlDialog) setInstallUrlError(message);
        else if (fromReviewDialog) setReviewError(message);
        else setNotice({ tone: "err", text: message });
      } finally {
        setInstallingKey(null);
      }
    },
    [installMut],
  );

  const runUpdate = useCallback(
    async (
      apiName: string,
      displayName: string,
      options?: {
        busyId?: string;
        accept_capabilities?: boolean;
        force?: boolean;
        fromReviewDialog?: boolean;
      },
    ) => {
      const fromReviewDialog = Boolean(options?.fromReviewDialog);
      setNotice(null);
      if (fromReviewDialog) setReviewError(null);
      setUpdatingId(options?.busyId ?? apiName);
      try {
        const res = await updateMut.mutateAsync({
          name: apiName,
          accept_capabilities: options?.accept_capabilities,
          force: options?.force,
        });
        if (res.consent_required) {
          setReviewError(null);
          setReviewPrompt({
            kind: "consent",
            mode: "update",
            pluginName: apiName,
            displayName,
            updateRequest: {
              name: apiName,
              accept_capabilities: options?.accept_capabilities,
              force: options?.force,
            },
            sha: res.sha,
            delta: res.delta,
            deltaLines: res.delta_lines ?? [],
            message: res.error ? sanitizePluginMessage(res.error) : undefined,
          });
          return;
        }
        if (res.scan_blocked) {
          setReviewError(null);
          setReviewPrompt({
            kind: "scan",
            mode: "update",
            pluginName: apiName,
            displayName,
            updateRequest: {
              name: apiName,
              accept_capabilities: options?.accept_capabilities,
              force: options?.force,
            },
            verdict: res.scan_verdict || "caution",
            findings: res.scan_findings ?? [],
            message: res.error ? sanitizePluginMessage(res.error) : undefined,
          });
          return;
        }
        if (!res.ok) {
          const message = sanitizePluginMessage(res.error || `更新插件 ${displayName} 失败。`);
          if (isBundledOnlyRefusalText(message)) {
            setServerRefusedBundledOnly(true);
            setReviewPrompt(null);
            setNotice({ tone: "warn", text: BUNDLED_ONLY_NOTICE_TEXT });
            return;
          }
          if (fromReviewDialog) setReviewError(message);
          else setNotice({ tone: "err", text: message });
          return;
        }

        setReviewPrompt(null);
        setReviewError(null);
        if (res.unchanged) {
          setNotice({ tone: "ok", text: `插件 ${displayName} 已是最新版本。` });
        } else {
          const warningSuffix =
            res.warnings && res.warnings.length > 0
              ? `（注意事项：${res.warnings.map(sanitizePluginMessage).join("；")}）`
              : "";
          setNotice({
            tone: res.restart_required || warningSuffix ? "warn" : "ok",
            text: res.restart_required
              ? `已更新插件 ${displayName}，重启内核或开启新对话后生效${warningSuffix}。`
              : `已更新插件 ${displayName}${warningSuffix}。`,
          });
        }
      } catch (err) {
        const message = formatPluginError(err);
        if (isBundledOnlyRefusalText(message)) {
          setServerRefusedBundledOnly(true);
          setReviewPrompt(null);
          setNotice({ tone: "warn", text: BUNDLED_ONLY_NOTICE_TEXT });
          return;
        }
        if (fromReviewDialog) setReviewError(message);
        else setNotice({ tone: "err", text: message });
      } finally {
        setUpdatingId(null);
      }
    },
    [updateMut],
  );

  const handleConfirmReview = useCallback(
    async (prompt: PluginReviewPrompt) => {
      if (prompt.kind === "scan" && prompt.verdict.toLowerCase() === "dangerous") {
        setReviewPrompt(null);
        setReviewError(null);
        return;
      }
      if (prompt.mode === "update") {
        const nextOpts =
          prompt.kind === "consent"
            ? {
                accept_capabilities: true,
                force: prompt.updateRequest?.force,
                fromReviewDialog: true,
              }
            : {
                accept_capabilities: prompt.updateRequest?.accept_capabilities,
                force: true,
                fromReviewDialog: true,
              };
        await runUpdate(prompt.pluginName, prompt.displayName, nextOpts);
        return;
      }
      if (!prompt.installRequest) {
        setReviewPrompt(null);
        setReviewError(null);
        return;
      }
      if (prompt.kind === "consent") {
        const nextReq: AgentPluginInstallRequest = {
          ...prompt.installRequest,
          ...(prompt.sha ? { inspected_sha: prompt.sha } : {}),
          ...(prompt.sha && prompt.capabilityHash
            ? { capability_consent: { sha: prompt.sha, hash: prompt.capabilityHash } }
            : {}),
        };
        await runInstall(nextReq, prompt.displayName, "review-dialog");
        return;
      }
      await runInstall(
        { ...prompt.installRequest, force: true },
        prompt.displayName,
        "review-dialog",
      );
    },
    [runInstall, runUpdate],
  );

  const handleUpdateAll = useCallback(async () => {
    setNotice(null);
    try {
      const outcome = await updateAllMut.mutateAsync();
      const updated = outcome.results.filter((r) => r.status === "updated");
      const needsReview = outcome.results.filter((r) => r.status === "needs_review");
      const failed = outcome.results.filter((r) => r.status === "failed");

      const parts: string[] = [];
      if (updated.length > 0) parts.push(`已更新 ${updated.length} 个插件`);
      if (needsReview.length > 0) {
        parts.push(
          `${needsReview.map((r) => r.name).join("、")} 新增权限或触发安全提示，需单独确认`,
        );
      }
      if (failed.length > 0) {
        parts.push(`${failed.length} 个更新失败（${failed.map((r) => r.name).join("、")}）`);
      }
      if (outcome.skipped.length > 0) {
        parts.push(`跳过 ${outcome.skipped.length} 个固定版本或非自动更新插件`);
      }
      if (parts.length === 0) {
        parts.push("所有已安装插件均为最新版本");
      }

      setNotice({
        tone: failed.length > 0 ? "err" : needsReview.length > 0 ? "warn" : "ok",
        text: `${parts.join("；")}。`,
        reviewNames: needsReview.map((r) => r.name),
      });
    } catch (err) {
      const message = formatPluginError(err);
      if (isBundledOnlyRefusalText(message)) {
        setServerRefusedBundledOnly(true);
        setNotice({ tone: "warn", text: BUNDLED_ONLY_NOTICE_TEXT });
        return;
      }
      setNotice({ tone: "err", text: message });
    }
  }, [updateAllMut]);

  const handleConfirmDelete = useCallback(
    async (plugin: InstalledPluginView) => {
      setDeleteError(null);
      setDeletingId(plugin.id);
      try {
        const res = await removeMut.mutateAsync(plugin.apiName);
        if (!res.ok) {
          setDeleteError(sanitizePluginMessage(res.error || "卸载插件失败。"));
          return;
        }
        setDeleteTarget(null);
        setDeleteError(null);
        setDrawerKey((current) =>
          current?.kind === "installed" && current.id === plugin.id ? null : current,
        );
        setNotice({
          tone: res.cleared_memory_provider ? "warn" : "ok",
          text: res.cleared_memory_provider
            ? `已卸载插件 ${plugin.displayName}，原外置记忆配置已自动恢复为默认。`
            : `已卸载插件 ${plugin.displayName}。`,
        });
      } catch (err) {
        setDeleteError(formatPluginError(err));
      } finally {
        setDeletingId(null);
      }
    },
    [removeMut],
  );

  const handleAutoUpdateChange = useCallback(
    async (enabled: boolean) => {
      setNotice(null);
      try {
        const state = await setAutoUpdateMut.mutateAsync(enabled);
        setNotice({
          tone: "ok",
          text: state.auto_apply
            ? `已开启插件自动更新（网关每 ${state.check_hours} 小时自动检查一次）。`
            : "已关闭插件自动更新。",
        });
      } catch (err) {
        setNotice({ tone: "err", text: formatPluginError(err) });
      }
    },
    [setAutoUpdateMut],
  );

  const handleRescan = useCallback(async () => {
    setNotice(null);
    try {
      const res = await rescanMut.mutateAsync();
      setNotice({
        tone: "ok",
        text: `已完成本地插件扫描，共识别 ${res.count} 个扩展入口。`,
      });
    } catch (err) {
      setNotice({ tone: "err", text: formatPluginError(err) });
    }
  }, [rescanMut]);

  const handleInstallCatalog = useCallback(
    (entry: PluginCatalogEntry) => {
      void runInstall(
        { identifier: "", catalog_name: entry.name, enable: true },
        entry.title || entry.name,
        "page",
      );
    },
    [runInstall],
  );

  const handleUpdateCatalog = useCallback(
    (entry: PluginCatalogEntry) => {
      void runUpdate(entry.name, entry.title || entry.name, { busyId: entry.name });
    },
    [runUpdate],
  );

  const handleInstallUrlSubmit = useCallback(
    (request: AgentPluginInstallRequest) => {
      void runInstall(request, request.identifier, "url-dialog");
    },
    [runInstall],
  );

  const drawerBusyName = togglingId || updatingId || installingKey || deletingId;

  return {
    bundledOnly,
    hubQuery,
    hubUnsupported,
    catalogQuery,
    catalogUnsupported,
    autoUpdateQuery,
    autoUpdateUnsupported,
    installedSummary,
    catalogEntries,
    notice,
    setNotice,
    drawerTarget,
    openInstalledDrawer: (plugin: InstalledPluginView) =>
      setDrawerKey({ kind: "installed", id: plugin.id }),
    openCatalogDrawer: (entry: PluginCatalogEntry) =>
      setDrawerKey({ kind: "catalog", name: entry.name }),
    closeDrawer: () => setDrawerKey(null),
    installUrlOpen,
    installUrlError,
    openInstallUrl: () => {
      setInstallUrlError(null);
      setInstallUrlOpen(true);
    },
    closeInstallUrl: () => {
      setInstallUrlError(null);
      setInstallUrlOpen(false);
    },
    deleteTarget,
    deleteError,
    requestDelete: (plugin: InstalledPluginView) => {
      setDeleteError(null);
      setDeleteTarget(plugin);
    },
    closeDelete: () => {
      setDeleteError(null);
      setDeleteTarget(null);
    },
    reviewPrompt,
    reviewError,
    closeReview: () => {
      setReviewError(null);
      setReviewPrompt(null);
    },
    togglingId,
    updatingId,
    installingKey,
    deletingId,
    drawerBusyName,
    isUpdatingAll: updateAllMut.isPending,
    isSettingAutoUpdate: setAutoUpdateMut.isPending,
    isRescanning: rescanMut.isPending,
    isInstallBusy: installMut.isPending,
    isReviewBusy: installMut.isPending || updateMut.isPending,
    handleToggle,
    handleUpdateInstalled: (plugin: InstalledPluginView) =>
      void runUpdate(plugin.apiName, plugin.displayName, { busyId: plugin.id }),
    handleReviewPluginByName: (name: string) => void runUpdate(name, name, { busyId: name }),
    handleUpdateAll,
    handleConfirmDelete,
    handleAutoUpdateChange,
    handleRescan,
    handleInstallCatalog,
    handleUpdateCatalog,
    handleInstallUrlSubmit,
    handleConfirmReview,
  };
}
