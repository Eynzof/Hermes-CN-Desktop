import { useCallback, useMemo, useState } from "react";
import type {
  AgentPluginInstallRequest,
  PluginCatalogEntry,
} from "@hermes/protocol";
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
import {
  buildInstalledPlugins,
  formatPluginError,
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

  const [notice, setNotice] = useState<PluginNotice | null>(null);
  const [drawerKey, setDrawerKey] = useState<
    { kind: "installed"; name: string } | { kind: "catalog"; name: string } | null
  >(null);
  const [installUrlOpen, setInstallUrlOpen] = useState(false);
  const [installUrlError, setInstallUrlError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<InstalledPluginView | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [reviewPrompt, setReviewPrompt] = useState<PluginReviewPrompt | null>(null);

  const [togglingName, setTogglingName] = useState<string | null>(null);
  const [updatingName, setUpdatingName] = useState<string | null>(null);
  const [installingKey, setInstallingKey] = useState<string | null>(null);
  const [deletingName, setDeletingName] = useState<string | null>(null);

  const installedSummary = useMemo(
    () => buildInstalledPlugins(hubQuery.data, catalogQuery.data),
    [hubQuery.data, catalogQuery.data],
  );
  const catalogEntries = useMemo(
    () => catalogQuery.data?.entries ?? [],
    [catalogQuery.data],
  );

  // Resolve drawer target against live query data so toggling/updating reflects immediately.
  const drawerTarget: PluginDrawerTarget | null = useMemo(() => {
    if (!drawerKey) return null;
    if (drawerKey.kind === "installed") {
      const found = installedSummary.items.find((item) => item.name === drawerKey.name);
      return found ? { kind: "installed", plugin: found } : null;
    }
    const found = catalogEntries.find((entry) => entry.name === drawerKey.name);
    return found ? { kind: "catalog", entry: found } : null;
  }, [catalogEntries, drawerKey, installedSummary.items]);

  const handleToggle = useCallback(
    async (plugin: InstalledPluginView, nextEnabled: boolean) => {
      setNotice(null);
      setTogglingName(plugin.name);
      try {
        const res = await toggleMut.mutateAsync({ name: plugin.name, enabled: nextEnabled });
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
        setTogglingName(null);
      }
    },
    [toggleMut],
  );

  const runInstall = useCallback(
    async (
      request: AgentPluginInstallRequest,
      displayName: string,
      fromUrlDialog: boolean,
    ) => {
      const key = request.catalog_name || request.identifier;
      setNotice(null);
      if (fromUrlDialog) setInstallUrlError(null);
      setInstallingKey(key);
      try {
        const res = await installMut.mutateAsync(request);
        if (res.consent_required) {
          if (fromUrlDialog) setInstallUrlOpen(false);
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
          if (fromUrlDialog) setInstallUrlError(message);
          else setNotice({ tone: "err", text: message });
          return;
        }

        setInstallUrlOpen(false);
        setInstallUrlError(null);
        setReviewPrompt(null);

        const installedName = res.plugin_name || displayName;
        const notes: string[] = [];
        if (res.enabled === false) notes.push("当前未启用，可在已安装列表开启");
        if (res.missing_env && res.missing_env.length > 0) {
          notes.push(`还需配置环境变量：${res.missing_env.join("、")}`);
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
        if (fromUrlDialog) setInstallUrlError(message);
        else setNotice({ tone: "err", text: message });
      } finally {
        setInstallingKey(null);
      }
    },
    [installMut],
  );

  const runUpdate = useCallback(
    async (
      name: string,
      displayName: string,
      options?: { accept_capabilities?: boolean; force?: boolean },
    ) => {
      setNotice(null);
      setUpdatingName(name);
      try {
        const res = await updateMut.mutateAsync({
          name,
          accept_capabilities: options?.accept_capabilities,
          force: options?.force,
        });
        if (res.consent_required) {
          setReviewPrompt({
            kind: "consent",
            mode: "update",
            pluginName: res.name || name,
            displayName,
            updateRequest: {
              name,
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
          setReviewPrompt({
            kind: "scan",
            mode: "update",
            pluginName: res.name || name,
            displayName,
            updateRequest: {
              name,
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
          setNotice({
            tone: "err",
            text: sanitizePluginMessage(res.error || `更新插件 ${displayName} 失败。`),
          });
          return;
        }

        setReviewPrompt(null);
        if (res.unchanged) {
          setNotice({ tone: "ok", text: `插件 ${displayName} 已是最新版本。` });
        } else {
          setNotice({
            tone: res.restart_required ? "warn" : "ok",
            text: res.restart_required
              ? `已更新插件 ${displayName}，重启内核或开启新对话后生效。`
              : `已更新插件 ${displayName}。`,
          });
        }
      } catch (err) {
        setNotice({ tone: "err", text: formatPluginError(err) });
      } finally {
        setUpdatingName(null);
      }
    },
    [updateMut],
  );

  const handleConfirmReview = useCallback(
    async (prompt: PluginReviewPrompt) => {
      if (prompt.kind === "scan" && prompt.verdict.toLowerCase() === "dangerous") {
        setReviewPrompt(null);
        return;
      }
      if (prompt.mode === "update") {
        const nextOpts =
          prompt.kind === "consent"
            ? { accept_capabilities: true, force: prompt.updateRequest?.force }
            : { accept_capabilities: prompt.updateRequest?.accept_capabilities, force: true };
        await runUpdate(prompt.pluginName, prompt.displayName, nextOpts);
        return;
      }
      if (!prompt.installRequest) {
        setReviewPrompt(null);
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
        await runInstall(nextReq, prompt.displayName, false);
        return;
      }
      await runInstall(
        { ...prompt.installRequest, force: true },
        prompt.displayName,
        false,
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
      setNotice({ tone: "err", text: formatPluginError(err) });
    }
  }, [updateAllMut]);

  const handleConfirmDelete = useCallback(
    async (plugin: InstalledPluginView) => {
      setDeleteError(null);
      setDeletingName(plugin.name);
      try {
        const res = await removeMut.mutateAsync(plugin.name);
        if (!res.ok) {
          setDeleteError(sanitizePluginMessage(res.error || "卸载插件失败。"));
          return;
        }
        setDeleteTarget(null);
        setDeleteError(null);
        setDrawerKey((current) =>
          current?.kind === "installed" && current.name === plugin.name ? null : current,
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
        setDeletingName(null);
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
        false,
      );
    },
    [runInstall],
  );

  const handleUpdateCatalog = useCallback(
    (entry: PluginCatalogEntry) => {
      void runUpdate(entry.name, entry.title || entry.name);
    },
    [runUpdate],
  );

  const handleInstallUrlSubmit = useCallback(
    (request: AgentPluginInstallRequest) => {
      void runInstall(request, request.identifier, true);
    },
    [runInstall],
  );

  const drawerBusyName = togglingName || updatingName || installingKey || deletingName;

  return {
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
      setDrawerKey({ kind: "installed", name: plugin.name }),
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
    closeReview: () => setReviewPrompt(null),
    togglingName,
    updatingName,
    installingKey,
    deletingName,
    drawerBusyName,
    isUpdatingAll: updateAllMut.isPending,
    isSettingAutoUpdate: setAutoUpdateMut.isPending,
    isRescanning: rescanMut.isPending,
    isInstallBusy: installMut.isPending,
    isReviewBusy: installMut.isPending || updateMut.isPending,
    handleToggle,
    handleUpdateInstalled: (plugin: InstalledPluginView) =>
      void runUpdate(plugin.name, plugin.displayName),
    handleReviewPluginByName: (name: string) => void runUpdate(name, name),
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
