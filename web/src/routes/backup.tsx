import { useState } from "react";
import { exportWarning, exportWithUiSettings } from "@/lib/backup-export";
import { formatOperationError } from "@/lib/error-normalizer";
import { useQueryClient } from "@tanstack/react-query";
import { useSetAtom } from "jotai";
import { Link } from "react-router-dom";
import {
  AiBackupIcon,
  DocDownloadIcon,
  DocFolderOpenIcon,
  DocUploadIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { BackupExportResult, BackupImportResult } from "@hermes/protocol";
import { Alert, Button } from "@hermes/shared-ui";
import { runtime } from "@/lib/runtime";
import { reconcileManagedCoreLanguage } from "@/lib/core-language-reconcile";
import {
  applyRuntimeConfigUpdate,
  claimProfileReconciliationLockToken,
  isProfileGenerationSupersededByLock,
} from "@/lib/runtime-transition";
import { resetRememberedChatPaths } from "@/lib/chat-route-memory";
import { forceExistingGatewayReconnect } from "@/lib/gateway-client";
import {
  advanceProfileSwitchGeneration,
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
} from "@/lib/session-profile";
import {
  beginProfileReconciliationLock,
  failProfileReconciliationLock,
  flushUiStore,
  getUiStoreProfileSyncState,
  isUiStoreReady,
  releaseProfileReconciliationLock,
  reloadUiStoreForProfile,
} from "@/lib/ui-store";
import { setWebappActiveProfile } from "@/lib/webapp-auth";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { PROFILE_AWARE_QUERY_KEYS } from "@/hooks/use-profiles";
import { resetGatewaySessionsAtom } from "@/stores/chat";
import { assertCompatible, verifyBackendVersion } from "@/lib/version-check";
import { activeProfileAtom, managementProfileAtom, profileSwitchingAtom } from "@/stores/ui";
import { BackupMigrationHubTabs } from "@/components/app-shell/config-hub-tabs";
import { SectionShell } from "./section-shell";
import { SettingsHero } from "./settings-hero";
import settings from "./settings.module.css";
import s from "./config-migration.module.css";
import b from "./backup.module.css";

function formatBytes(value: number | undefined): string {
  if (value == null) return "—";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export function containingDirectory(path: string | undefined): string | undefined {
  const trimmed = path?.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.replace(/[\\/]+$/, "");
  const slash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  if (slash < 0) return undefined;
  if (slash === 0) return normalized.slice(0, 1);
  if (slash === 2 && /^[A-Za-z]:[\\/]/.test(normalized)) return normalized.slice(0, 3);
  return normalized.slice(0, slash);
}

async function openBackupDirectory(path: string | undefined): Promise<string | null> {
  const target = containingDirectory(path) ?? path;
  if (!target || !window.hermesDesktop?.openWorkspacePath) return null;
  const result = await window.hermesDesktop.openWorkspacePath({ path: target }).catch(() => null);
  return result?.ok ? null : "请按下方保存位置查找备份文件。";
}

export function BackupRoute() {
  const queryClient = useQueryClient();
  const resetGatewaySessions = useSetAtom(resetGatewaySessionsAtom);
  const setActiveProfile = useSetAtom(activeProfileAtom);
  const setManagementProfile = useSetAtom(managementProfileAtom);
  const setSwitching = useSetAtom(profileSwitchingAtom);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [preserveCronEnabled, setPreserveCronEnabled] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [connectionWarning, setConnectionWarning] = useState("");
  const [needsReconcile, setNeedsReconcile] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [lastExport, setLastExport] = useState<BackupExportResult | null>(null);
  const [lastImport, setLastImport] = useState<BackupImportResult | null>(null);

  const exportBackup = async () => {
    setExporting(true);
    setMessage("");
    setConnectionWarning("");
    setError("");
    setLastExport(null);
    setLastImport(null);
    try {
      const api = window.hermesDesktop?.exportProfileBackup;
      if (!api) throw new Error("导出备份只能在桌面端使用。");
      const result = await exportWithUiSettings(api);
      setLastExport(result);
      if (result.canceled) {
        setMessage("已取消导出。");
        return;
      }
      if (!result.ok) throw new Error(result.error || "导出备份失败");
      recordFeatureUsed("backup_migration");
      const openError = await openBackupDirectory(result.backupPath);
      const warning = exportWarning(result);
      if (warning) {
        setMessage(openError ? `${warning} 未能自动打开所在文件夹。` : warning);
        return;
      }
      setMessage(
        openError
          ? `已导出档案 ${result.profileName ?? ""} 的备份，但没能自动打开所在文件夹：${openError}`
          : `已导出档案 ${result.profileName ?? ""} 的备份，并打开了所在文件夹。`,
      );
    } catch (err) {
      setError(formatOperationError(err, "导出备份"));
    } finally {
      setExporting(false);
    }
  };

  const importBackup = async () => {
    setImporting(true);
    setMessage("");
    setConnectionWarning("");
    setError("");
    setNeedsReconcile(false);
    setLastImport(null);
    setLastExport(null);
    try {
      const api = window.hermesDesktop?.importProfileBackup;
      if (!api) throw new Error("导入备份只能在桌面端使用。");
      const importStartSwitchGen = getProfileSwitchGeneration();
      void flushUiStore().catch(() => {});
      const result = await api({ preserveCronEnabled });
      const bridgeReconcileToken = claimProfileReconciliationLockToken(result);
      setLastImport(result);
      if (result.canceled) {
        releaseProfileReconciliationLock(bridgeReconcileToken);
        setMessage("已取消导入。");
        return;
      }
      if (!result.ok && !result.recoveredPreviousProfile) {
        releaseProfileReconciliationLock(bridgeReconcileToken);
        throw new Error(result.error || "导入备份失败");
      }
      if (result.ok) recordFeatureUsed("backup_migration");
      const target = result.targetProfileName ?? "restored";

      // Authoritative staleness check BEFORE applying runtime state, KV overrides, or
      // activeProfileAtom. When native `profileGeneration` is present, compare strictly against
      // authoritative native generations (never letting an earlier held switch reply delivered
      // during file picking hide a higher-generation restore, R7 P0-2). Engage an operation-scoped
      // reconciliation lock BEFORE the first `fetchRuntimeConfig()` call so the departing profile
      // is never editable during retries (R7 P1-1), and never clear/lock a newer profile if
      // superseded while awaiting (R7 P1-2).
      const hasNativeGen = typeof result.profileGeneration === "number";
      const isSupersededLocally = () =>
        hasNativeGen
          ? runtime.isProfileGenerationStale(result.profileGeneration) ||
            isProfileGenerationSupersededByLock(result.profileGeneration)
          : !isCurrentProfileGeneration(importStartSwitchGen);

      type AuthorityCheckOutcome =
        | { kind: "ok" }
        | { kind: "superseded"; live?: Partial<NonNullable<Window["__HERMES_RUNTIME__"]>> }
        | { kind: "error"; message: string };

      const verifyAuthoritativeNative = async (expectedProfile?: string): Promise<AuthorityCheckOutcome> => {
        if (isSupersededLocally()) return { kind: "superseded" };
        const fetcher = window.hermesDesktop?.fetchRuntimeConfig;
        if (typeof fetcher === "function") {
          let live: Partial<NonNullable<Window["__HERMES_RUNTIME__"]>> | undefined;
          let lastErr: unknown;
          const retryDelaysMs = [25, 50];
          for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
            if (isSupersededLocally()) return { kind: "superseded" };
            try {
              live = await fetcher();
              lastErr = undefined;
              break;
            } catch (err) {
              lastErr = err;
              if (isSupersededLocally()) return { kind: "superseded" };
              if (attempt < retryDelaysMs.length) {
                await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
              }
            }
          }
          if (isSupersededLocally()) return { kind: "superseded" };
          if (lastErr !== undefined) {
            return {
              kind: "error",
              message: lastErr instanceof Error ? lastErr.message : String(lastErr),
            };
          }
          const nativeGenStale =
            typeof live?.profileGeneration === "number" &&
            typeof result.profileGeneration === "number" &&
            result.profileGeneration < live.profileGeneration;
          const nativeProfileChanged = Boolean(
            expectedProfile && live?.currentProfile && live.currentProfile !== expectedProfile,
          );
          if (nativeGenStale || nativeProfileChanged) {
            if (window.__HERMES_RUNTIME__ && live) {
              applyRuntimeConfigUpdate(window.__HERMES_RUNTIME__, live);
            }
            return { kind: "superseded", live };
          }
        }
        return isSupersededLocally() ? { kind: "superseded" } : { kind: "ok" };
      };

      const settleSupersededRestore = async (
        token: number | null,
        liveOverride?: Partial<NonNullable<Window["__HERMES_RUNTIME__"]>>,
      ): Promise<void> => {
        const winProfile =
          liveOverride?.currentProfile?.trim() || window.__HERMES_RUNTIME__?.currentProfile?.trim();
        const winGen =
          typeof liveOverride?.profileGeneration === "number"
            ? liveOverride.profileGeneration
            : window.__HERMES_RUNTIME__?.profileGeneration;
        const syncState = getUiStoreProfileSyncState(winProfile, winGen);
        if (!winProfile || syncState === "synced" || syncState === "hydrating" || syncState === "failed") {
          releaseProfileReconciliationLock(token);
          setConnectionWarning(`备份已恢复为新档案 ${target}，但期间已切换至其他档案，已保留当前档案。`);
          return;
        }
        // Runtime already moved to a newer winning profile whose switch reply is still in transit
        // or was rejected/lost while ui_store still holds an older owner. Upgrade the lock
        // atomically (zero unlock gap) and actively hydrate the winner before unlocking (R9 P0).
        const winToken = beginProfileReconciliationLock(winGen, winProfile);
        if (winToken === null) {
          releaseProfileReconciliationLock(token);
          setConnectionWarning(`备份已恢复为新档案 ${target}，但期间已切换至其他档案，已保留当前档案。`);
          return;
        }
        const winSwitchGen = advanceProfileSwitchGeneration();
        for (const key of PROFILE_AWARE_QUERY_KEYS) {
          void queryClient.cancelQueries({ queryKey: [key] });
        }
        void queryClient.invalidateQueries({ queryKey: ["memory"] });
        const winLoad = await reloadUiStoreForProfile({
          expectedProfile: winProfile,
          expectedNativeGeneration: winGen,
          isStale: () =>
            !isCurrentProfileGeneration(winSwitchGen) ||
            runtime.isProfileGenerationStale(winGen) ||
            isProfileGenerationSupersededByLock(winGen),
          kvOverrides: { "hermes.active-profile": winProfile },
        });
        if (
          !isCurrentProfileGeneration(winSwitchGen) ||
          (!winLoad.ok && winLoad.reason === "stale") ||
          runtime.isProfileGenerationStale(winGen)
        ) {
          releaseProfileReconciliationLock(winToken);
          setConnectionWarning(`备份已恢复为新档案 ${target}，但期间已切换至其他档案，已保留当前档案。`);
          return;
        }
        if (!winLoad.ok || !isUiStoreReady()) {
          setNeedsReconcile(true);
          setError(
            `备份已恢复为新档案 ${target}，但期间已切换至档案 ${winProfile} 且读取本地界面设置失败，已锁定写入，请点击“重新同步档案状态”或刷新页面。`,
          );
          return;
        }
        resetRememberedChatPaths();
        setWebappActiveProfile(winProfile);
        setActiveProfile(winProfile);
        setManagementProfile(null);
        await queryClient.invalidateQueries();
        setConnectionWarning(`备份已恢复为新档案 ${target}，但期间已切换至档案 ${winProfile}，已保留当前档案。`);
      };

      const expectedRestoredProfile = result.ok && result.targetProfileName ? result.targetProfileName : undefined;
      if (isSupersededLocally()) {
        await settleSupersededRestore(bridgeReconcileToken);
        return;
      }

      // Carry the bridge-acquired lock (R8 P1) or engage a new operation-scoped lock BEFORE
      // the first authority read (R7 P1-1) so the departing profile stays locked until hydration.
      const needsAuthorityVerification =
        Boolean(expectedRestoredProfile) && typeof window.hermesDesktop?.fetchRuntimeConfig === "function";
      let reconcileToken = bridgeReconcileToken;
      if (reconcileToken === null && needsAuthorityVerification) {
        const acquired = beginProfileReconciliationLock(
          result.profileGeneration,
          expectedRestoredProfile,
        );
        if (acquired === null) {
          await settleSupersededRestore(null);
          return;
        }
        reconcileToken = acquired;
      }
      if (reconcileToken !== null) {
        void queryClient.invalidateQueries({ queryKey: ["memory"] });
      }

      const authorityOutcome = await verifyAuthoritativeNative(expectedRestoredProfile);
      if (authorityOutcome.kind === "superseded") {
        await settleSupersededRestore(reconcileToken, authorityOutcome.live);
        return;
      }
      if (authorityOutcome.kind === "error") {
        if (!failProfileReconciliationLock(reconcileToken, result.profileGeneration)) {
          await settleSupersededRestore(reconcileToken);
          return;
        }
        setNeedsReconcile(true);
        setError(
          `备份已提交为新档案 ${target}，但校验原生档案状态失败（${authorityOutcome.message}）。已锁定写入以避免误改旧档案，请点击“重新同步档案状态”或刷新页面。`,
        );
        return;
      }

      if (result.ok && result.softSwitched) {
        // Unified Managed Gateway soft-switches in place with zero blocking overlay,
        // matching useSetActiveProfile() (#985) so a superseded restore can never wedge
        // profileSwitchingAtom in loading (R3 P1-1). Override cloned `hermes.active-profile`
        // before notify() so cloned SQLite state from the source profile never bounces UI (R4 P0).
        const switchGeneration = advanceProfileSwitchGeneration();
        try {
          if (window.__HERMES_RUNTIME__ && !runtime.applyBackupImportResult(result)) {
            await settleSupersededRestore(reconcileToken);
            return;
          }
          for (const key of PROFILE_AWARE_QUERY_KEYS) {
            void queryClient.cancelQueries({ queryKey: [key] });
          }
          const storeLoad = await reloadUiStoreForProfile({
            expectedProfile: target,
            expectedNativeGeneration: result.profileGeneration,
            isStale: () =>
              !isCurrentProfileGeneration(switchGeneration) ||
              runtime.isProfileGenerationStale(result.profileGeneration),
            kvOverrides: { "hermes.active-profile": target },
          });
          if (
            !isCurrentProfileGeneration(switchGeneration) ||
            (!storeLoad.ok && storeLoad.reason === "stale") ||
            runtime.isProfileGenerationStale(result.profileGeneration)
          ) {
            await settleSupersededRestore(reconcileToken);
            return;
          }
          if (!storeLoad.ok || !isUiStoreReady()) {
            setNeedsReconcile(true);
            setError(
              `备份已恢复为新档案 ${target}，但读取本地界面设置失败，已中止写入偏好状态，请刷新后重试。`,
            );
            return;
          }
          setMessage(`已恢复到新档案 ${target}，并已完成无感切换（不中断其他档案对话）。`);
          resetRememberedChatPaths();
          setWebappActiveProfile(target);
          setActiveProfile(target);
          setManagementProfile(null);
          if (runtime.isManaged()) {
            void reconcileManagedCoreLanguage(target, { force: true });
          }
          await queryClient.invalidateQueries();
        } catch (err) {
          if (failProfileReconciliationLock(reconcileToken, result.profileGeneration)) {
            setNeedsReconcile(true);
          }
          if (!isCurrentProfileGeneration(switchGeneration)) return;
          setConnectionWarning(err instanceof Error ? `刷新档案状态失败：${err.message}` : "刷新档案状态失败。");
        }
        return;
      }

      // Native import owns the file picker and the offline restart transition.
      // Only block the UI once a restored or recovered profile needs reconnecting.
      // Bind overlay cleanup to this specific overlayState instance so a superseded
      // restore always releases its own overlay without clobbering a newer owner (R3 P1-1).
      let switchGeneration: number | undefined;
      const overlayState = { active: true, title: "正在重新连接内核…", body: "正在载入档案配置。" };
      setSwitching(overlayState);
      try {
        if (window.__HERMES_RUNTIME__ && !runtime.applyBackupImportResult(result)) {
          await settleSupersededRestore(reconcileToken);
          return;
        }
        resetGatewaySessions();
        if (result.ok && result.targetProfileName) {
          switchGeneration = advanceProfileSwitchGeneration();
          // Load and validate the restored profile's ui_store FIRST with `hermes.active-profile`
          // overridden to `target`, BEFORE calling `setActiveProfile(target)` — otherwise
          // `setActiveProfile` writes `target` into the departing profile's store and a later
          // reload of the cloned SQLite snapshot bounces the UI back to the source profile (R4 P0).
          const storeLoad = await reloadUiStoreForProfile({
            expectedProfile: result.targetProfileName,
            expectedNativeGeneration: result.profileGeneration,
            isStale: () =>
              (switchGeneration !== undefined && !isCurrentProfileGeneration(switchGeneration)) ||
              runtime.isProfileGenerationStale(result.profileGeneration),
            kvOverrides: { "hermes.active-profile": result.targetProfileName },
          });
          if (
            !isCurrentProfileGeneration(switchGeneration) ||
            (!storeLoad.ok && storeLoad.reason === "stale") ||
            runtime.isProfileGenerationStale(result.profileGeneration)
          ) {
            await settleSupersededRestore(reconcileToken);
            return;
          }
          if (!storeLoad.ok || !isUiStoreReady()) {
            setNeedsReconcile(true);
            setError(
              `备份已恢复为新档案 ${target}，但读取本地界面设置失败，已中止写入偏好状态，请刷新后重试。`,
            );
            return;
          }
          setMessage(`已恢复到新档案 ${target}。`);
          resetRememberedChatPaths();
          setWebappActiveProfile(result.targetProfileName);
          setActiveProfile(result.targetProfileName);
          setManagementProfile(null);
        } else {
          releaseProfileReconciliationLock(reconcileToken);
          setMessage(`备份已导入为档案 ${target}，但新档案没能启动，已切回原来的档案。`);
        }
        const state = await verifyBackendVersion(result.apiBaseUrl, { connectionMode: runtime.getConnectionMode() });
        if (switchGeneration !== undefined && !isCurrentProfileGeneration(switchGeneration)) return;
        if (state.kind === "mismatch") {
          // The mismatch dialog initiates shutdown and throws to stop further requests.
          try { assertCompatible(); } catch { /* The native receipt is already recorded. */ }
          return;
        }
        if (state.kind !== "ok") {
          setConnectionWarning("暂时无法确认内核是否连上，请稍后到“健康检查”查看。");
          return;
        }
        forceExistingGatewayReconnect(result.ok ? "backup-import" : "backup-import-recovery");
        if (result.ok) {
          if (result.targetProfileName && runtime.isManaged()) {
            void reconcileManagedCoreLanguage(result.targetProfileName, { force: true });
          }
          await queryClient.invalidateQueries();
        }
      } catch (err) {
        if (failProfileReconciliationLock(reconcileToken, result.profileGeneration)) {
          setNeedsReconcile(true);
        }
        if (switchGeneration !== undefined && !isCurrentProfileGeneration(switchGeneration)) return;
        const reconnectReason = formatOperationError(err, "重新连接内核", "connection");
        setConnectionWarning(
          reconnectReason.startsWith("重新连接内核") ? reconnectReason : `重新连接内核失败：${reconnectReason}`,
        );
      } finally {
        setSwitching((current) => (current === overlayState ? { active: false } : current));
      }
    } catch (err) {
      setError(formatOperationError(err, "导入备份"));
    } finally {
      setImporting(false);
    }
  };

  const reconcileProfileState = async () => {
    const startSwitchGen = getProfileSwitchGeneration();
    setReconciling(true);
    setError("");
    try {
      const fetcher = window.hermesDesktop?.fetchRuntimeConfig;
      const live = typeof fetcher === "function" ? await fetcher() : window.__HERMES_RUNTIME__;
      // If a newer profile switch settled while this manual resync was in flight, abort
      // BEFORE touching runtime or starting a stale ui_store reload (R7 P1-2).
      if (runtime.isProfileGenerationStale(live?.profileGeneration)) {
        if (isUiStoreReady()) setNeedsReconcile(false);
        return;
      }
      if (typeof live?.profileGeneration !== "number" && !isCurrentProfileGeneration(startSwitchGen)) {
        if (isUiStoreReady()) setNeedsReconcile(false);
        return;
      }
      if (window.__HERMES_RUNTIME__ && live) {
        const applied = applyRuntimeConfigUpdate(window.__HERMES_RUNTIME__, live);
        if (!applied) {
          if (isUiStoreReady()) setNeedsReconcile(false);
          return;
        }
      }
      const liveProfile = live?.currentProfile?.trim() || runtime.getCurrentProfile() || "default";
      const storeLoad = await reloadUiStoreForProfile({
        expectedProfile: liveProfile,
        expectedNativeGeneration: live?.profileGeneration,
        isStale: () => runtime.isProfileGenerationStale(live?.profileGeneration),
        kvOverrides: { "hermes.active-profile": liveProfile },
      });
      if ((!storeLoad.ok && storeLoad.reason === "stale") || runtime.isProfileGenerationStale(live?.profileGeneration)) {
        if (isUiStoreReady()) setNeedsReconcile(false);
        return;
      }
      if (!storeLoad.ok || !isUiStoreReady()) {
        setError("重新同步本地界面设置仍失败，请稍后重试或重启应用。");
        return;
      }
      setNeedsReconcile(false);
      resetRememberedChatPaths();
      setWebappActiveProfile(liveProfile);
      setActiveProfile(liveProfile);
      setManagementProfile(null);
      await queryClient.invalidateQueries();
      setMessage(`已重新同步至当前档案 ${liveProfile}。`);
    } catch (err) {
      if (isUiStoreReady()) {
        setNeedsReconcile(false);
        return;
      }
      setError(formatOperationError(err, "重新同步档案状态"));
    } finally {
      setReconciling(false);
    }
  };

  const exportHasWarning = lastExport?.ok && Boolean(exportWarning(lastExport));
  const busy = exporting || importing || reconciling;

  const webapp = runtime.isGatewayWebapp();
  if (webapp || runtime.isAttached()) {
    return (
      <SectionShell
        title="备份恢复"
        sub="备份与恢复只适用于内置内核"
        tabs={<BackupMigrationHubTabs active="backup" />}
      >
        <Alert tone="info" size="sm">
          {webapp
            ? "备份与恢复仅在桌面端可用。请在桌面应用中打开“备份与迁移”。"
            : "当前正在使用外部 Hermes，桌面端无法替它备份或恢复。请到那台 Hermes 所在的机器上操作。"}
        </Alert>
      </SectionShell>
    );
  }

  return (
    <SectionShell
      title="备份恢复"
      sub="把当前档案导出为压缩包，或从压缩包恢复"
      tabs={<BackupMigrationHubTabs active="backup" />}
    >
      <SettingsHero
        ok={!busy}
        icon={<AiBackupIcon size={24} />}
        eyebrow="Hermes Agent 档案备份"
        title="备份与恢复档案"
        description="备份会包含当前档案的配置、密钥、技能、记忆、人格和对话记录。导入时不会覆盖现有档案，而是恢复成一个新档案，并自动切换过去。"
        badge={<span className={settings.statusBadge} data-on={!busy}>{busy ? "处理中" : "就绪"}</span>}
      />

      <Alert tone="warning" size="sm" icon={<SysWarnIcon size={16} aria-hidden="true" />}>
        备份文件里可能有 <code>.env</code>、OAuth 令牌、API Key 和对话记录，请妥善保管，不要随便发给别人。
      </Alert>

      <label className={b.optionBox}>
        <input
          type="checkbox"
          checked={preserveCronEnabled}
          disabled={busy}
          onChange={(event) => setPreserveCronEnabled(event.target.checked)}
        />
        <span className={b.optionText}>
          <strong>恢复后保持定时任务开启（换机迁移时勾选）</strong>
          <span>
            默认不勾选。同机恢复为新档案时会自动暂停副本中已启用的定时任务，避免与原档案重复执行；仅在原机已停用或换机迁移时勾选。
          </span>
        </span>
      </label>

      <div className={s.actions}>
        <Button type="button" variant="solid" tone="accent" onClick={exportBackup} loading={exporting} disabled={importing} leadingIcon={<DocDownloadIcon size={12} />}>
          导出当前档案备份
        </Button>
        <Button type="button" variant="outline" onClick={importBackup} loading={importing} disabled={exporting} leadingIcon={<DocUploadIcon size={12} />}>
          导入备份
        </Button>
      </div>

      {message && (
        <Alert
          tone={exportHasWarning ? "warning" : lastExport?.ok || lastImport?.ok ? "success" : "neutral"}
          role={exportHasWarning ? "alert" : "status"}
          size="sm"
        >
          {message}
        </Alert>
      )}
      {lastImport?.ok && (lastImport.pausedCronJobs ?? 0) > 0 && (
        <Alert tone="info" size="sm">
          <div className={b.cronNotice}>
            <span>
              已自动暂停 {lastImport.pausedCronJobs} 条定时任务，避免与原档案重复执行。如需继续运行，可按需手动恢复。
            </span>
            <Link to="/cron" className={b.cronLink}>前往定时任务</Link>
          </div>
        </Alert>
      )}
      {lastImport?.recoveredPreviousProfile && lastImport.error && <Alert tone="warning" size="sm">{lastImport.error}</Alert>}
      {connectionWarning && <Alert tone="warning" size="sm">{connectionWarning}</Alert>}
      {error && (
        <Alert tone="danger" size="sm">
          <div className={b.cronNotice}>
            <span>{error}</span>
            {needsReconcile && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={reconciling}
                onClick={() => void reconcileProfileState()}
              >
                重新同步档案状态
              </Button>
            )}
          </div>
        </Alert>
      )}

      <section className={s.previewPanel}>
        <h3 className={s.previewTitle}>
          <AiBackupIcon size={16} /> 备份说明
        </h3>
        <div className={s.entryList}>
          <div className={s.entryItem}>
            <span>导出范围</span>
            <span className={s.entryMeta}>当前档案</span>
          </div>
          <div className={s.entryItem}>
            <span>包含内容</span>
            <span className={s.entryMeta}>配置 / 密钥 / 技能 / 记忆 / 人格 / 对话</span>
          </div>
          <div className={s.entryItem}>
            <span>导入方式</span>
            <span className={s.entryMeta}>恢复为新档案并切换过去</span>
          </div>
        </div>
      </section>

      {lastExport?.ok && (
        <section className={s.previewPanel}>
          <h3 className={s.previewTitle}>
            {exportHasWarning ? <SysWarnIcon size={16} /> : <SysSuccessIcon size={16} />} 导出结果
          </h3>
          <div className={s.entryList}>
            <div className={s.entryItem}>
              <span>备份文件</span>
              <span className={s.entryMeta}>{lastExport.backupPath}</span>
            </div>
            <div className={s.entryItem}>
              <span>文件数量</span>
              <span className={s.entryMeta}>{lastExport.fileCount.toLocaleString()} 个</span>
            </div>
            <div className={s.entryItem}>
              <span>原始大小</span>
              <span className={s.entryMeta}>{formatBytes(lastExport.totalBytes)}</span>
            </div>
          </div>
          {lastExport.warnings.length > 0 && (
            <ul className={s.warningList}>
              {lastExport.warnings.map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          )}
          <div className={s.actions}>
            <Button
              type="button"
              variant="outline"
              onClick={() => void openBackupDirectory(lastExport.backupPath)}
              disabled={!lastExport.backupPath || !window.hermesDesktop?.openWorkspacePath}
            >
              <DocFolderOpenIcon size={12} />
              打开所在文件夹
            </Button>
          </div>
        </section>
      )}

      {lastImport && (lastImport.ok || lastImport.recoveredPreviousProfile) && (
        <section className={s.previewPanel}>
          <h3 className={s.previewTitle}>
            <SysSuccessIcon size={16} /> 导入结果
          </h3>
          <div className={s.entryList}>
            <div className={s.entryItem}>
              <span>恢复到档案</span>
              <span className={s.entryMeta}>{lastImport.targetProfileName}</span>
            </div>
            <div className={s.entryItem}>
              <span>切换方式</span>
              <span className={s.entryMeta}>
                {lastImport.softSwitched ? "无感切换（未重启内核）" : "重启内核切换"}
              </span>
            </div>
            <div className={s.entryItem}>
              <span>定时任务</span>
              <span className={s.entryMeta}>
                {(lastImport.pausedCronJobs ?? 0) > 0
                  ? `已自动暂停 ${lastImport.pausedCronJobs} 条`
                  : "未暂停"}
              </span>
            </div>
            <div className={s.entryItem}>
              <span>导入文件</span>
              <span className={s.entryMeta}>{lastImport.fileCount.toLocaleString()} 个 · {formatBytes(lastImport.totalBytes)}</span>
            </div>
            <div className={s.entryItem}>
              <span>顶层内容</span>
              <span className={s.entryMeta}>{lastImport.importedEntries.join("、") || "—"}</span>
            </div>
          </div>
          {lastImport.warnings.length > 0 && (
            <ul className={s.warningList}>
              {lastImport.warnings.map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          )}
        </section>
      )}
    </SectionShell>
  );
}
