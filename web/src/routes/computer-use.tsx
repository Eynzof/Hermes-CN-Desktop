import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  ChatCopyIcon, CtrlCheckIcon, CtrlChevronDownIcon, DocDownloadIcon, DocFolderOpenIcon,
  ImRefreshIcon, ImResetIcon, NavExternalIcon, SysLockIcon, SysShieldOkIcon,
} from "@hermes/icons";
import { Alert, Button, LoadingState } from "@hermes/shared-ui";
import { useConfig, useConfigDefaults, usePatchConfig } from "@/hooks/use-config";
import { useToggleToolset, useToolsets } from "@/hooks/use-context-inventory";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { effectiveApprovalMode, kernelDefaultApprovalMode } from "@/lib/approval-mode";
import * as cu from "@/lib/computer-use";
import { runtime } from "@/lib/runtime";
import { SectionShell } from "./section-shell";
import s from "./computer-use.module.css";

type InstallMode = "idle" | "native" | "post-setup";
const POST_SETUP_ACTION_KEY = ["actions", "tools-post-setup", "computer-use"] as const;
const GRANT_ACTION_KEY = ["actions", "computer-use-grant"] as const;
const INSTALL_STEPS = ["下载驱动包", "校验 SHA-256", "安装与体检"] as const;
const APP_DIR_PERM_ERR =
  "无法自动写入「应用程序」目录（无写入权限），请点击「在访达中定位 Cua Driver」，手动将其拖入「应用程序」目录后刷新状态。";

function StatusBadge({ text, tone, dot = true, testId }: { text: string; tone: cu.ComputerUseBadgeTone; dot?: boolean; testId?: string }) {
  return <span className={s.badge} data-tone={tone} data-testid={testId}>{dot ? <span className={s.badgeDot} aria-hidden="true" /> : null}<span>{text}</span></span>;
}

export function ComputerUseRoute() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  const backendReady = runtime.isBackendReady();
  const isManagedDesktop = cu.isManagedDesktopMode();

  const { data: config, isLoading: configLoading } = useConfig();
  const { data: configDefaults } = useConfigDefaults();
  const { data: toolsets } = useToolsets(backendReady, profile);
  const toggleToolset = useToggleToolset(profile);
  const patchConfig = usePatchConfig(profile);

  const statusQuery = useQuery({
    queryKey: ["computer-use", "status", profile],
    queryFn: ({ signal }) => cu.fetchComputerUseStatus(profile, signal),
    enabled: backendReady, retry: false, refetchOnWindowFocus: false,
  });
  const driverInfoQuery = useQuery({
    queryKey: ["computer-use", "driver-info"],
    queryFn: () => cu.fetchComputerUseDriverInfo(),
    enabled: isManagedDesktop, retry: false, refetchOnWindowFocus: false,
  });

  const [installMode, setInstallMode] = useState<InstallMode>("idle");
  const [installProgress, setInstallProgress] = useState<cu.ComputerUseInstallProgressPayload | null>(null);
  const [watchingPostSetup, setWatchingPostSetup] = useState(false);
  const [watchingGrant, setWatchingGrant] = useState(false);
  const [needsRestartNotice, setNeedsRestartNotice] = useState(false);
  const [restartingRuntime, setRestartingRuntime] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const [grantSubmitting, setGrantSubmitting] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [preparingApp, setPreparingApp] = useState(false);
  const [openingSettingsTarget, setOpeningSettingsTarget] = useState<cu.ComputerUsePermissionSettingsTarget | null>(null);
  const [revealingApp, setRevealingApp] = useState(false);
  const [resettingPerms, setResettingPerms] = useState(false);
  const [pollingPerms, setPollingPerms] = useState(false);
  const [doctorOpenOverride, setDoctorOpenOverride] = useState<boolean | null>(null);
  const [tccCopied, setTccCopied] = useState(false);
  const [tccOpen, setTccOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const unlistenRef = useRef<(() => void) | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const postSetupWasRunningRef = useRef(false);
  const grantWasRunningRef = useRef(false);
  const lastFocusRefetchRef = useRef(0);
  const pollStartedAtRef = useRef(0);
  const statusRefetchRef = useRef(statusQuery.refetch);
  statusRefetchRef.current = statusQuery.refetch;
  const driverInfoRefetchRef = useRef(driverInfoQuery.refetch);
  driverInfoRefetchRef.current = driverInfoQuery.refetch;

  const refreshAll = useCallback(async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: ["computer-use"] }), qc.invalidateQueries({ queryKey: ["toolsets"] }), qc.invalidateQueries({ queryKey: ["config"] })]);
  }, [qc]);

  useEffect(() => {
    setActionError(null); setActionNotice(null); setNeedsRestartNotice(false); setPollingPerms(false); setDoctorOpenOverride(null);
  }, [profile]);

  useEffect(() => () => {
    unlistenRef.current?.();
    unlistenRef.current = null;
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const status = statusQuery.data;
  const driverInfo = isManagedDesktop ? (driverInfoQuery.data ?? null) : null;
  const effectivePlatform = cu.resolveEffectivePlatform(status, driverInfo);
  const platformLabel = cu.formatDriverPlatformLabel(effectivePlatform, driverInfo?.arch ?? window.__HERMES_RUNTIME__?.hostArch);

  const canGrant = Boolean(status?.can_grant);
  const installedByDesktop = Boolean(driverInfo?.installedByDesktop && isManagedDesktop);
  const coreDetectedInstalled = Boolean(status?.installed);
  const driverInstalled = coreDetectedInstalled || installedByDesktop;
  const needsMacosAppMigration = isManagedDesktop && effectivePlatform === "darwin" && driverInfo?.needsApplicationsInstall === true;
  const canPrepareMacosApp = cu.canPrepareMacosAppNative();
  const canRevealDriver = cu.canRevealDriverAppNative();
  const canResetPerms = cu.canResetMacosPermissionsNative();

  const pendingGatewayEnv =
    isManagedDesktop &&
    (needsRestartNotice ||
      (installedByDesktop && !coreDetectedInstalled) ||
      (installedByDesktop && driverInfo?.activeGatewayHasManagedEnv === false));
  const masterToggleBlockedByRestart =
    isManagedDesktop && (needsRestartNotice || (installedByDesktop && !coreDetectedInstalled));
  const canToggleMaster = driverInstalled && coreDetectedInstalled && !masterToggleBlockedByRestart;
  const toolsetRow = toolsets?.find((item) => item.name === "computer_use");
  const toolsetEnabled = toolsetRow ? toolsetRow.enabled : driverInstalled;

  const postSetupStatusQuery = useQuery({
    queryKey: POST_SETUP_ACTION_KEY,
    queryFn: ({ signal }) => cu.fetchComputerUsePostSetupStatus(signal),
    enabled: watchingPostSetup && backendReady,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (q) => (watchingPostSetup && cu.isActionRunning(q.state.data) ? 1_500 : false),
  });
  const postSetupRunning = cu.isActionRunning(postSetupStatusQuery.data);
  useEffect(() => {
    if (!watchingPostSetup) { postSetupWasRunningRef.current = false; return; }
    if (postSetupStatusQuery.isError) {
      postSetupWasRunningRef.current = false;
      setWatchingPostSetup(false);
      setInstallMode("idle");
      setActionNotice(null);
      setActionError(cu.resolveComputerUseError(postSetupStatusQuery.error, "查询后端驱动安装进度失败"));
      return;
    }
    if (postSetupRunning) { postSetupWasRunningRef.current = true; return; }
    const data = postSetupStatusQuery.data;
    if (!data || (!postSetupWasRunningRef.current && data.running !== false && typeof data.exit_code !== "number")) return;
    postSetupWasRunningRef.current = false;
    setWatchingPostSetup(false);
    setInstallMode("idle");
    const failMsg = cu.resolveActionFailure(data, "后端驱动安装未完成，请展开日志或重试");
    if (failMsg) {
      setActionNotice(null);
      setActionError(failMsg);
      void refreshAll();
    } else {
      const finalize = !toolsetEnabled ? toggleToolset.mutateAsync({ name: "computer_use", enabled: true }).catch(() => {}) : Promise.resolve();
      setActionNotice("驱动安装已完成");
      void finalize.finally(() => void refreshAll());
    }
  }, [postSetupRunning, postSetupStatusQuery.data, postSetupStatusQuery.error, postSetupStatusQuery.isError, refreshAll, toggleToolset, toolsetEnabled, watchingPostSetup]);

  const grantStatusQuery = useQuery({
    queryKey: GRANT_ACTION_KEY,
    queryFn: ({ signal }) => cu.fetchComputerUseGrantActionStatus(signal),
    enabled: watchingGrant && backendReady,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (q) => (watchingGrant && cu.isActionRunning(q.state.data) ? 1_500 : false),
  });
  const grantActionRunning = cu.isActionRunning(grantStatusQuery.data);
  useEffect(() => {
    if (!watchingGrant) { grantWasRunningRef.current = false; return; }
    if (grantStatusQuery.isError) {
      grantWasRunningRef.current = false;
      setWatchingGrant(false);
      setActionNotice(null);
      setActionError(cu.resolveComputerUseError(grantStatusQuery.error, "查询系统权限授权状态失败"));
      return;
    }
    if (grantActionRunning) { grantWasRunningRef.current = true; return; }
    const data = grantStatusQuery.data;
    if (!data || (!grantWasRunningRef.current && data.running !== false && typeof data.exit_code !== "number")) return;
    grantWasRunningRef.current = false;
    setWatchingGrant(false);
    void qc.invalidateQueries({ queryKey: ["computer-use", "status"] });
    const failMsg = cu.resolveActionFailure(data, "系统权限授权失败");
    if (failMsg) { setActionNotice(null); setActionError(failMsg); }
    else setActionNotice("已刷新系统权限状态");
  }, [grantActionRunning, grantStatusQuery.data, grantStatusQuery.error, grantStatusQuery.isError, qc, watchingGrant]);

  const isInstalling = installMode !== "idle" || watchingPostSetup || postSetupRunning;
  const accessibilityGranted = status?.accessibility === true;
  const screenRecordingGranted = status?.screen_recording === true;
  const screenCapturable = status?.screen_recording_capturable;
  const allMacPermsGranted =
    coreDetectedInstalled && accessibilityGranted && screenRecordingGranted && screenCapturable !== false;
  const needsPermissions =
    canGrant && coreDetectedInstalled && (!accessibilityGranted || !screenRecordingGranted || screenCapturable === false);
  const driverReady = coreDetectedInstalled && status?.ready === true && !needsPermissions;
  const promoteMacPermsCard = canGrant && driverInstalled && (needsPermissions || needsMacosAppMigration);

  useEffect(() => {
    if (!promoteMacPermsCard) return;
    const onReturn = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastFocusRefetchRef.current < cu.PERMISSION_FOCUS_THROTTLE_MS) return;
      lastFocusRefetchRef.current = now;
      void statusRefetchRef.current({ cancelRefetch: false });
      if (needsMacosAppMigration) void driverInfoRefetchRef.current({ cancelRefetch: false });
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [needsMacosAppMigration, promoteMacPermsCard]);

  useEffect(() => {
    if (!pollingPerms) return;
    if (!canGrant || !driverInstalled || !coreDetectedInstalled || allMacPermsGranted) { setPollingPerms(false); return; }
    const id = window.setInterval(() => {
      if (Date.now() - pollStartedAtRef.current >= cu.PERMISSION_POLL_MAX_MS) { setPollingPerms(false); return; }
      void statusRefetchRef.current({ cancelRefetch: false });
    }, cu.PERMISSION_POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [allMacPermsGranted, canGrant, coreDetectedInstalled, driverInstalled, pollingPerms]);

  const startPermissionPolling = () => {
    if (!canGrant || !coreDetectedInstalled || allMacPermsGranted) return;
    pollStartedAtRef.current = Date.now();
    setPollingPerms(true);
  };

  const readiness = {
    isInstalling, driverInstalled, pendingGatewayEnv, toolsetEnabled, needsPermissions, driverReady,
    statusError: status?.error, statusReady: status?.ready,
  };
  const overviewBadge = cu.resolveOverviewBadge(readiness);
  const driverCardBadge = cu.resolveDriverCardBadge(readiness);
  const doctorSummary = cu.summarizeDoctorChecks(status?.checks ?? []);
  const doctorOpen = doctorOpenOverride ?? doctorSummary.failCount > 0;
  const permBadgeOpts = { driverInstalled, coreDetectedInstalled, accessibilityGranted, screenRecordingGranted, screenCapturable };
  const accessibilityBadge = cu.resolveMacPermissionBadge("accessibility", permBadgeOpts);
  const screenBadge = cu.resolveMacPermissionBadge("screen_recording", permBadgeOpts);

  const versionTag = cu.formatVersionTag(status?.version ?? driverInfo?.version) ?? "cua-driver";
  const resolvedInstalledPath =
    (installedByDesktop ? (driverInfo?.appBundlePath ?? driverInfo?.managedBinaryPath) : null) ??
    cu.extractStatusBinaryPath(status) ?? "外部环境 PATH";
  const noOverlay = cu.resolveNoOverlayValue(config, effectivePlatform);
  const approvalBadge = cu.resolveApprovalBadge(
    effectiveApprovalMode(config?.approvals?.mode, kernelDefaultApprovalMode(configDefaults)),
  );
  const guardrails = cu.hardBlockedGuardrailsForPlatform(effectivePlatform);
  const progressView = cu.computeInstallProgressView(installProgress, driverInfo?.packageSizeBytes);
  const isManuallyPaused = driverInstalled && !toolsetEnabled && !isInstalling;

  async function runBusy(setBusy: (v: boolean) => void, fallback: string, fn: () => Promise<void>, clearNotice = true) {
    setBusy(true);
    setActionError(null);
    if (clearNotice) setActionNotice(null);
    try { await fn(); }
    catch (error) { setActionError(cu.resolveComputerUseError(error, fallback)); }
    finally { setBusy(false); }
  }

  async function startPostSetupFallback() {
    setInstallMode("post-setup");
    setInstallProgress(null);
    setActionError(null);
    setActionNotice(null);
    postSetupWasRunningRef.current = false;
    qc.removeQueries({ queryKey: POST_SETUP_ACTION_KEY });
    try {
      await cu.startComputerUsePostSetup(profile);
      setWatchingPostSetup(true);
    } catch (error) {
      setInstallMode("idle");
      setActionError(cu.resolveComputerUseError(error, "启动后端驱动安装失败"));
    }
  }

  async function handleInstall(force = false) {
    if (isInstalling) return;
    setActionError(null);
    setActionNotice(null);
    if (!isManagedDesktop) { await startPostSetupFallback(); return; }
    if (!cu.canUseNativeComputerUseDriver()) {
      setActionError("当前桌面端版本暂不支持内置驱动安装，请更新桌面客户端后重试");
      return;
    }
    setInstallMode("native");
    setInstallProgress(null);
    unlistenRef.current?.();
    unlistenRef.current = cu.subscribeComputerUseInstallProgress((payload) => setInstallProgress(payload));
    try {
      const result = await cu.installComputerUseDriverNative({ force });
      if (!result.ok) throw new Error("驱动安装返回失败状态");
      if (result.needsGatewayRestart) setNeedsRestartNotice(true);
      else if (!toolsetEnabled) await toggleToolset.mutateAsync({ name: "computer_use", enabled: true }).catch(() => {});
      await refreshAll();
      const src = result.source === "mirror" ? "国内镜像" : "GitHub";
      setActionNotice(
        result.needsGatewayRestart
          ? `已通过${src}安装 cua-driver v${result.version}，请重启内置内核生效`
          : `已通过${src}安装 cua-driver v${result.version}`,
      );
    } catch (error) {
      setActionError(
        cu.isUnsupportedDesktopIpcError(error)
          ? "当前桌面端版本暂不支持内置驱动安装，请更新桌面客户端后重试"
          : cu.resolveComputerUseError(error, "安装驱动失败"),
      );
    } finally {
      unlistenRef.current?.();
      unlistenRef.current = null;
      setInstallMode((prev) => (prev === "native" ? "idle" : prev));
    }
  }

  async function handleUninstall() {
    if (!installedByDesktop || uninstalling || isInstalling) return;
    await runBusy(setUninstalling, "卸载驱动失败", async () => {
      const result = await cu.uninstallComputerUseDriverNative();
      if (!result.ok) throw new Error("卸载驱动失败");
      setNeedsRestartNotice(false);
      if (toolsetEnabled) await toggleToolset.mutateAsync({ name: "computer_use", enabled: false }).catch(() => {});
      await refreshAll();
      setActionNotice(result.removed ? "已卸载桌面端托管的 cua-driver" : "未发现可移除的托管驱动文件");
    });
  }

  async function handleMasterToggle() {
    if (!canToggleMaster || toggleToolset.isPending || isInstalling || uninstalling) return;
    setActionError(null);
    setActionNotice(null);
    try {
      await toggleToolset.mutateAsync({ name: "computer_use", enabled: !toolsetEnabled });
      setActionNotice(!toolsetEnabled ? "已启用电脑操控" : "已停用电脑操控");
    } catch (error) {
      setActionError(cu.resolveComputerUseError(error, "切换电脑操控开关失败"));
    }
  }

  async function handleToggleNoOverlay() {
    if (patchConfig.isPending) return;
    setActionError(null);
    setActionNotice(null);
    try {
      await patchConfig.mutateAsync({ computer_use: { no_overlay: !noOverlay } });
      setActionNotice(!noOverlay ? "已隐藏光标浮层" : "已开启光标浮层");
    } catch (error) {
      setActionError(cu.resolveComputerUseError(error, "保存光标浮层设置失败"));
    }
  }

  async function handleRecheck() {
    if (rechecking) return;
    await runBusy(setRechecking, "检测驱动状态失败", async () => {
      await Promise.all([statusQuery.refetch(), isManagedDesktop ? driverInfoQuery.refetch() : Promise.resolve()]);
      setActionNotice("已完成驱动状态检测");
    }, false);
  }

  async function execPrepareMacosApp(): Promise<{
    error: string | null;
    needsGatewayRestart: boolean;
    result: cu.ComputerUsePrepareMacosAppResult | null;
  }> {
    try {
      const result = await cu.prepareMacosAppNative();
      if (!result) {
        return { error: "当前桌面端版本暂不支持自动迁移，请更新桌面客户端或手动将 CuaDriver.app 移入「应用程序」目录", needsGatewayRestart: false, result: null };
      }
      if (!result.ok) return { error: "迁移 CuaDriver.app 到「应用程序」目录失败", needsGatewayRestart: false, result: null };
      if (result.needsGatewayRestart) setNeedsRestartNotice(true);
      return { error: null, needsGatewayRestart: result.needsGatewayRestart, result };
    } catch (error) {
      return {
        error: cu.isApplicationsPermissionError(error) ? APP_DIR_PERM_ERR : cu.resolveComputerUseError(error, "迁移 CuaDriver.app 到「应用程序」目录失败"),
        needsGatewayRestart: false,
        result: null,
      };
    }
  }

  const maybePreMigrateMacosApp = () =>
    needsMacosAppMigration
      ? execPrepareMacosApp()
      : Promise.resolve({ error: null, needsGatewayRestart: false, result: null });

  async function handlePrepareMacosApp() {
    if (!isManagedDesktop || preparingApp || isInstalling || uninstalling) return;
    await runBusy(setPreparingApp, "迁移 CuaDriver.app 到「应用程序」目录失败", async () => {
      const prep = await execPrepareMacosApp();
      if (prep.error || !prep.result) { setActionError(prep.error ?? "迁移 CuaDriver.app 到「应用程序」目录失败"); return; }
      await refreshAll();
      setActionNotice(cu.resolvePrepareMacosAppNotice(prep.result));
    });
  }

  async function runGrantPermissions(skipPreMigrate: boolean) {
    if (!canGrant || !coreDetectedInstalled || grantSubmitting || watchingGrant) return;
    await runBusy(setGrantSubmitting, "触发系统权限授权失败", async () => {
      grantWasRunningRef.current = false;
      qc.removeQueries({ queryKey: GRANT_ACTION_KEY });
      if (!skipPreMigrate) {
        const prep = await maybePreMigrateMacosApp();
        if (prep.error) { setActionError(prep.error); return; }
        if (prep.needsGatewayRestart && prep.result) {
          await refreshAll();
          setActionNotice(cu.resolvePrepareMacosAppNotice(prep.result));
          return;
        }
        if (prep.result) void refreshAll();
      }
      startPermissionPolling();
      await cu.requestComputerUsePermissionsGrant(profile);
      setWatchingGrant(true);
      setActionNotice("已拉起系统权限授权窗口，请在系统弹窗中批准，返回后将自动刷新状态");
    }, !skipPreMigrate);
  }

  async function handleOpenPermissionSettings(target: cu.ComputerUsePermissionSettingsTarget) {
    if (!canGrant || !driverInstalled || openingSettingsTarget !== null) return;
    setOpeningSettingsTarget(target);
    setActionError(null);
    setActionNotice(null);
    try {
      const prep = await maybePreMigrateMacosApp();
      if (prep.error) { setActionError(prep.error); return; }
      const result = await cu.openPermissionSettingsNative(target);
      if (!result) {
        if (prep.needsGatewayRestart && prep.result) { await refreshAll(); setActionNotice(cu.resolvePrepareMacosAppNotice(prep.result)); return; }
        if (prep.result) void refreshAll();
        if (coreDetectedInstalled) await runGrantPermissions(true);
        else setActionError("当前桌面端版本暂不支持直达系统设置，请先重启内置内核或更新客户端");
        return;
      }
      if (!result.ok) {
        if (prep.result) await refreshAll();
        setActionError("打开系统设置失败，请手动前往「系统设置 → 隐私与安全性」");
        return;
      }
      if (prep.needsGatewayRestart) {
        await refreshAll();
        setActionNotice("已迁移至「应用程序」并打开系统设置，开启 Cua Driver 后请点击「重启内置内核」以刷新授权状态");
        return;
      }
      if (prep.result) void refreshAll();
      startPermissionPolling();
      setActionNotice(`已打开系统设置「${target === "accessibility" ? "辅助功能" : "屏幕录制"}」，开启 Cua Driver 后将自动刷新状态`);
    } catch (error) {
      setActionError(cu.resolveComputerUseError(error, "打开系统设置失败"));
    } finally {
      setOpeningSettingsTarget(null);
    }
  }

  async function handleRevealDriverApp() {
    if (!isManagedDesktop || revealingApp) return;
    await runBusy(setRevealingApp, "在访达中定位 Cua Driver 失败", async () => {
      const result = await cu.revealDriverAppNative();
      if (!result) { setActionError("当前桌面端版本暂不支持打开访达定位，请手动在「应用程序」目录查找 Cua Driver"); return; }
      if (!result.ok) throw new Error("在访达中定位 Cua Driver 失败");
      setActionNotice("已在访达中定位 Cua Driver，可直接将其拖入系统设置列表");
    }, false);
  }

  async function handleResetMacosPermissions() {
    if (!isManagedDesktop || resettingPerms || isInstalling || uninstalling) return;
    await runBusy(setResettingPerms, "重置系统权限记录失败", async () => {
      const result = await cu.resetMacosPermissionsNative();
      if (!result) { setActionError("当前桌面端版本暂不支持一键重置权限，请复制下方终端命令手动执行"); return; }
      if (!result.ok) throw new Error("重置系统权限记录失败");
      await refreshAll();
      setActionNotice("已重置系统权限记录，请重新开启上方两项权限");
    });
  }

  function handleCopyTcc() {
    if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(cu.TCC_RESET_COMMAND).catch(() => {});
    setTccCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setTccCopied(false), 1_800);
  }

  async function handleRestartManagedRuntime() {
    const restart = isManagedDesktop ? window.hermesDesktop?.restartManagedRuntime : undefined;
    if (!restart || restartingRuntime) return;
    await runBusy(setRestartingRuntime, "重启内置内核失败", async () => {
      const result = await restart();
      if (!result?.ok) throw new Error(result?.error || "重启内置内核失败");
      setNeedsRestartNotice(false);
      await refreshAll();
      setActionNotice("内置内核已重启，驱动状态已更新");
    });
  }

  const postSetupLogText = postSetupStatusQuery.data?.lines?.length
    ? postSetupStatusQuery.data.lines.join("\n")
    : postSetupStatusQuery.data?.output || "";
  const dimmedClass = isManuallyPaused ? `${s.card} ${s.cardDimmed}` : s.card;

  const permSteps = [
    {
      num: 1, target: "accessibility" as const, title: "步骤 1 · 辅助功能（Accessibility）", desc: "窗口枚举与键鼠操控",
      badge: accessibilityBadge, badgeTestId: "computer-use-perm-accessibility", done: accessibilityGranted,
      needsAction: driverInstalled && !accessibilityGranted && (coreDetectedInstalled || needsMacosAppMigration),
      primary: !needsMacosAppMigration, btnTestId: "computer-use-open-accessibility-btn", btnLabel: "打开辅助功能设置",
    },
    {
      num: 2, target: "screen_recording" as const, title: "步骤 2 · 屏幕录制（Screen Recording）", desc: "窗口截图与元素定位",
      badge: screenBadge, badgeTestId: "computer-use-perm-screen", done: screenRecordingGranted && screenCapturable !== false,
      needsAction: driverInstalled && (!screenRecordingGranted || screenCapturable === false) && (coreDetectedInstalled || needsMacosAppMigration),
      primary: !needsMacosAppMigration && accessibilityGranted, btnTestId: "computer-use-open-screen-recording-btn", btnLabel: "打开屏幕录制设置",
    },
  ];

  const driverCardNode = (
    <section className={dimmedClass} aria-label="驱动安装与运行状态" data-testid="computer-use-driver-card">
      <div className={s.cardHead}>
        <div className={s.cardTitleGroup}>
          <h2 className={s.cardTitle}>驱动安装与运行状态</h2>
          <StatusBadge text={driverCardBadge.text} tone={driverCardBadge.tone} dot={false} testId="computer-use-driver-badge" />
        </div>
        {driverInstalled && !isInstalling ? (
          <div className={s.cardActions}>
            <Button type="button" variant="outline" size="sm" disabled={rechecking || statusQuery.isFetching} leadingIcon={<ImRefreshIcon size={12} className={rechecking || statusQuery.isFetching ? s.spin : undefined} aria-hidden="true" />} onClick={() => void handleRecheck()}>重新检测</Button>
            <Button type="button" variant="outline" size="sm" disabled={uninstalling} onClick={() => void handleInstall(true)}>重装</Button>
            {installedByDesktop ? <Button type="button" variant="ghost" tone="danger" size="sm" loading={uninstalling} data-testid="computer-use-uninstall-btn" onClick={() => void handleUninstall()}>卸载</Button> : null}
          </div>
        ) : null}
      </div>

      {!driverInstalled && !isInstalling ? (
        <div className={s.subStack} data-testid="computer-use-uninstalled-view">
          <div className={s.kvGrid}>
            <div className={s.kvItem}><span className={s.kvLabel}>驱动组件</span><span className={s.kvVal}><span className={s.kvMono}>{versionTag}</span></span></div>
            <div className={s.kvItem}>
              <span className={s.kvLabel}>安装包体积</span>
              <span className={s.kvVal}>{driverInfo?.packageSizeBytes ? <><span className={s.kvMono}>{cu.formatBytesMb(driverInfo.packageSizeBytes)}</span><span className={s.kvSub}>{platformLabel}</span></> : <span className={s.kvSub}>由内核自动匹配平台包</span>}</span>
            </div>
            <div className={s.kvItem}>
              <span className={s.kvLabel}>下载源</span>
              <span className={s.kvVal}>{driverInfo ? (driverInfo.mirrorUrl ? <><span>国内加速镜像</span><span className={s.kvSub}>失败回退 GitHub</span></> : <span>GitHub 官方发布</span>) : <span>内核自动安装通道</span>}</span>
            </div>
          </div>
          <div className={s.installCtaRow}>
            <span className={s.shaPill}>
              <SysShieldOkIcon size={12} aria-hidden="true" />
              <span>{driverInfo?.expectedSha256 ? `SHA-256: ${cu.formatShortSha256(driverInfo.expectedSha256)}` : "通过 Core post-setup 自动校验安装"}</span>
            </span>
            <Button type="button" variant="solid" tone="accent" size="md" data-testid="computer-use-install-btn" leadingIcon={<DocDownloadIcon size={16} aria-hidden="true" />} onClick={() => void handleInstall(false)}>一键安装驱动</Button>
          </div>
        </div>
      ) : null}

      {isInstalling ? (
        <div className={s.progressBox} data-testid="computer-use-installing-view">
          {installMode === "native" ? (
            <>
              <div className={s.stepTrack}>
                {INSTALL_STEPS.map((label, idx) => (
                  <div key={label} className={s.stepItem} data-step-state={progressView.step > idx + 1 ? "done" : progressView.step === idx + 1 ? "active" : "pending"}>
                    <span className={s.stepNum}>{idx + 1}</span><span className={s.stepLabel}>{label}</span>
                  </div>
                ))}
              </div>
              <div className={s.progressTrack} role="progressbar" aria-label="驱动安装进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressView.percent}>
                <div className={s.progressFill} style={{ width: `${progressView.percent}%` }} />
              </div>
              <div className={s.progressFoot}>
                <span data-testid="computer-use-progress-detail">{progressView.detailText}</span>
                <span data-testid="computer-use-progress-percent">{progressView.percentLabel}</span>
              </div>
            </>
          ) : (
            <>
              <div className={s.progressFoot}><span>正在通过后端安装通道安装 cua-driver</span><span>进行中</span></div>
              {postSetupLogText ? <pre className={s.terminalLog} data-testid="computer-use-post-setup-log">{postSetupLogText}</pre> : null}
            </>
          )}
        </div>
      ) : null}

      {driverInstalled && !isInstalling ? (
        <div className={s.subStack} data-testid="computer-use-installed-view">
          <div className={`${s.kvGrid} ${s.kvGrid2}`}>
            <div className={s.kvItem}><span className={s.kvLabel}>安装路径</span><span className={s.kvVal}><span className={s.kvMono} title={resolvedInstalledPath}>{resolvedInstalledPath}</span></span></div>
            <div className={s.kvItem}>
              <span className={s.kvLabel}>版本与来源</span>
              <span className={s.kvVal}>
                <span className={s.kvMono}>{status?.version ?? driverInfo?.version ?? "已检测"}</span>
                <span className={s.kvSub} data-testid="computer-use-management-note">{installedByDesktop ? "SHA-256 已通过" : "外部环境管理（不自动卸载）"}</span>
              </span>
            </div>
          </div>
          {pendingGatewayEnv ? (
            <Alert className={s.inlineAlert} tone="warning" layout="inline" data-testid="computer-use-restart-notice" actions={isManagedDesktop && window.hermesDesktop?.restartManagedRuntime ? <Button type="button" variant="solid" tone="accent" size="xs" loading={restartingRuntime} onClick={() => void handleRestartManagedRuntime()}>重启内置内核</Button> : undefined}>
              <p>托管驱动已写入本地，重启内置内核后即可生效。</p>
            </Alert>
          ) : null}
          {status?.error ? <Alert tone="danger" layout="inline"><p>{status.error}</p></Alert> : null}
          {doctorSummary.hasDuplicateCopiesWarning ? (
            <Alert className={s.inlineAlert} tone="warning" layout="inline" data-testid="computer-use-duplicate-copies-alert" actions={isManagedDesktop && effectivePlatform === "darwin" && canPrepareMacosApp ? <Button type="button" variant="outline" size="xs" loading={preparingApp} data-testid="computer-use-clean-duplicates-btn" onClick={() => void handlePrepareMacosApp()}>清理重复登记</Button> : undefined}>
              <p>检测到旧版 CuaDriver.app 重复副本，可能导致系统设置里找不到或勾错权限，建议清理重复登记。</p>
            </Alert>
          ) : null}
          {doctorSummary.total > 0 ? (
            <details className={s.collapse} open={doctorOpen} onToggle={(e) => { const next = e.currentTarget.open; if (next !== doctorOpen) setDoctorOpenOverride(next); }} data-testid="computer-use-doctor-collapse">
              <summary className={s.collapseSummary}>
                <span className={s.doctorSummaryLeft}><span className={s.statusDot} data-status={doctorSummary.worstStatus} aria-hidden="true" /><span>{doctorSummary.summaryText}</span></span>
                <span className={s.collapseChevron}><span>{doctorOpen ? "收起详情" : "展开详情"}</span><CtrlChevronDownIcon size={12} aria-hidden="true" /></span>
              </summary>
              <div className={s.collapseBody}>
                <div className={s.doctorGrid} aria-label="驱动体检项" data-testid="computer-use-doctor-grid">
                  {status!.checks.map((check) => {
                    const state = cu.normalizeDoctorCheckStatus(check.status);
                    return (
                      <div key={`${check.label}-${check.message}`} className={s.doctorItem} data-status={state}>
                        <div className={s.doctorLeft}><span className={s.statusDot} data-status={state} aria-hidden="true" /><span className={s.doctorName}>{check.label}</span></div>
                        <span className={s.doctorMsg} title={check.message}>{check.message || check.status}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );

  const macPermsCardNode = canGrant ? (
    <section className={dimmedClass} aria-label="系统权限" data-testid="computer-use-mac-perms-card" data-tour="computer-use-permissions">
      <div className={s.cardHead}>
        <div className={s.cardTitleGroup}>
          <h2 className={s.cardTitle}>系统权限</h2>
          <StatusBadge text={!driverInstalled ? "安装驱动后授权" : allMacPermsGranted ? "已全部授予" : "需授予系统权限"} tone={!driverInstalled ? "neutral" : allMacPermsGranted ? "ok" : "warn"} />
        </div>
        <div className={s.cardActions}>
          <Button type="button" variant="outline" size="sm" disabled={!driverInstalled || rechecking || statusQuery.isFetching} onClick={() => void handleRecheck()}>刷新状态</Button>
          <Button type="button" variant="outline" size="sm" loading={grantSubmitting || watchingGrant} disabled={!coreDetectedInstalled || allMacPermsGranted} data-testid="computer-use-grant-btn" onClick={() => void runGrantPermissions(false)}>
            {allMacPermsGranted ? "权限已就绪" : "自动引导授权"}
          </Button>
        </div>
      </div>

      {needsMacosAppMigration ? (
        <Alert className={s.inlineAlert} tone="warning" layout="inline" data-testid="computer-use-macos-migrate-alert" actions={<Button type="button" variant="solid" tone="accent" size="xs" loading={preparingApp} disabled={isInstalling || uninstalling} data-testid="computer-use-migrate-app-btn" onClick={() => void handlePrepareMacosApp()}>一键迁移到「应用程序」</Button>}>
          <p>macOS 系统权限与驱动运行要求 <code className={s.inlineCode}>CuaDriver.app</code> 位于「应用程序」目录，否则系统设置中无法识别且授权会失效。</p>
        </Alert>
      ) : null}

      <div className={s.rowList}>
        {permSteps.map((step) => (
          <div key={step.target} className={s.row}>
            <div className={s.rowText}>
              <div className={s.rowLabel}>
                <span className={s.permStepTitle}>
                  <span className={s.permStepNum} data-state={step.done ? "done" : "pending"} aria-hidden="true">{step.done ? <CtrlCheckIcon size={12} /> : step.num}</span>
                  <span>{step.title}</span>
                </span>
                <StatusBadge text={step.badge.text} tone={step.badge.tone} testId={step.badgeTestId} />
              </div>
              <div className={s.rowSub}>{step.desc} · <code className={s.inlineCode}>{cu.CUA_DRIVER_BUNDLE_ID}</code></div>
            </div>
            <div className={s.rowActions}>
              {step.needsAction ? (
                <Button type="button" variant={step.primary ? "solid" : "outline"} tone={step.primary ? "accent" : "neutral"} size="sm" loading={openingSettingsTarget === step.target} disabled={openingSettingsTarget !== null || preparingApp} data-testid={step.btnTestId} trailingIcon={<NavExternalIcon size={12} aria-hidden="true" />} onClick={() => void handleOpenPermissionSettings(step.target)}>{step.btnLabel}</Button>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      {driverInstalled && (needsPermissions || needsMacosAppMigration) ? (
        <div className={s.permGuide} data-testid="computer-use-perm-guide">
          <p className={s.permGuideText}>
            在系统设置列表中打开 <strong>Cua Driver</strong> 开关即可；若列表中找不到，点击下方按钮在访达中定位 <strong>Cua Driver</strong>，直接把它拖进系统设置列表（或点列表左下角 <code className={s.inlineCode}>+</code> 从「应用程序」选中）。
          </p>
          {canRevealDriver || pollingPerms ? (
            <div className={s.permGuideActions}>
              {canRevealDriver ? <Button type="button" variant="outline" size="xs" loading={revealingApp} data-testid="computer-use-reveal-driver-btn" leadingIcon={<DocFolderOpenIcon size={12} aria-hidden="true" />} onClick={() => void handleRevealDriverApp()}>在访达中定位 Cua Driver</Button> : null}
              {pollingPerms ? <span className={s.permGuideMeta}>正在自动检测授权状态，开启后将自动变绿</span> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <details className={s.collapse} open={tccOpen} onToggle={(event) => setTccOpen(event.currentTarget.open)} data-testid="computer-use-tcc-collapse">
        <summary className={s.collapseSummary}>
          <span>权限失效修复（系统设置已开启但仍报错时使用）</span>
          <span className={s.collapseChevron}><span>{tccOpen ? "收起" : "展开"}</span><CtrlChevronDownIcon size={12} aria-hidden="true" /></span>
        </summary>
        <div className={s.collapseBody}>
          {canResetPerms ? (
            <div className={s.tccResetRow}>
              <span className={s.kvSub}>系统设置已开启但仍报错时，可先一键重置权限记录再重新开启上方两项权限。</span>
              <Button type="button" variant="outline" size="xs" loading={resettingPerms} disabled={isInstalling || uninstalling} data-testid="computer-use-reset-perms-btn" leadingIcon={<ImResetIcon size={12} aria-hidden="true" />} onClick={() => void handleResetMacosPermissions()}>一键重置权限记录</Button>
            </div>
          ) : null}
          <div className={s.cmdBar}>
            <code className={s.cmdCode} data-testid="computer-use-tcc-cmd">{cu.TCC_RESET_COMMAND}</code>
            <Button type="button" variant="outline" size="xs" data-testid="computer-use-copy-tcc-btn" leadingIcon={tccCopied ? <CtrlCheckIcon size={12} aria-hidden="true" /> : <ChatCopyIcon size={12} aria-hidden="true" />} onClick={handleCopyTcc}>{tccCopied ? "已复制" : "复制命令"}</Button>
          </div>
        </div>
      </details>
    </section>
  ) : null;

  return (
    <SectionShell title="电脑操控" sub="桌面驱动、系统权限与安全护栏">
      {configLoading && statusQuery.isLoading ? (
        <LoadingState variant="page" label="正在读取电脑操控状态…" />
      ) : (
        <div className={s.page} data-testid="computer-use-page">
          <section className={s.card} aria-label="电脑操控总览" data-tour="computer-use-status">
            <div className={s.row}>
              <div className={s.rowText}>
                <div className={s.rowLabel}>
                  <span>启用电脑操控</span>
                  <StatusBadge text={overviewBadge.text} tone={overviewBadge.tone} testId="computer-use-overview-badge" />
                </div>
                <div className={s.overviewMeta}>
                  <span className={s.overviewMetaMono}>{platformLabel} · {versionTag}</span>
                  {!canGrant ? (
                    <>
                      <span className={s.metaSep} aria-hidden="true">·</span>
                      <span className={s.noGrantNote} data-testid="computer-use-no-grant-note"><span className={s.noGrantDot} aria-hidden="true" /><span>当前系统无需额外系统授权</span></span>
                    </>
                  ) : null}
                </div>
              </div>
              <div className={s.rowActions}>
                <button type="button" className={s.toggle} role="switch" aria-checked={toolsetEnabled && canToggleMaster} aria-label="启用电脑操控" title={!driverInstalled ? "请先安装驱动后再启用" : masterToggleBlockedByRestart ? "请先重启内置内核使驱动生效后再启用" : undefined} data-testid="computer-use-master-toggle" data-on={toolsetEnabled && canToggleMaster ? "true" : undefined} disabled={!canToggleMaster || toggleToolset.isPending || isInstalling || uninstalling} onClick={() => void handleMasterToggle()} />
              </div>
            </div>
          </section>

          {statusQuery.isError ? (
            <Alert tone="danger" title="无法读取电脑操控状态" actions={<Button type="button" variant="outline" size="sm" onClick={() => void statusQuery.refetch()}>重试</Button>}>
              <p>{cu.resolveComputerUseError(statusQuery.error, "请确认内核已就绪")}</p>
            </Alert>
          ) : null}
          {actionError ? <Alert tone="danger" layout="inline" role="alert"><p>{actionError}</p></Alert> : null}
          {actionNotice ? <div className={s.feedbackOk} role="status" data-testid="computer-use-notice">{actionNotice}</div> : null}

          {promoteMacPermsCard ? <>{macPermsCardNode}{driverCardNode}</> : <>{driverCardNode}{macPermsCardNode}</>}

          <section className={dimmedClass} aria-label="操控方式与安全护栏" data-testid="computer-use-guard-card">
            <div className={s.cardHead}><div className={s.cardTitleGroup}><h2 className={s.cardTitle}>操控方式与安全护栏</h2></div></div>
            <div className={s.rowList}>
              <div className={s.row}>
                <div className={s.rowText}><div className={s.rowLabel}><span>操控方式</span></div><div className={s.rowSub}>默认后台投递不打断当前窗口，前台接管需单独审批</div></div>
                <div className={s.rowActions}><StatusBadge text="后台投递" tone="neutral" dot={false} /></div>
              </div>
              <div className={s.row}>
                <div className={s.rowText}><div className={s.rowLabel}><span>隐藏光标浮层</span><code className={s.inlineCode}>no_overlay</code></div><div className={s.rowSub}>关闭光标覆盖层以降低空闲 CPU 占用（macOS / Linux X11 默认开启，Windows / Wayland 默认关闭）</div></div>
                <div className={s.rowActions}><button type="button" className={s.toggle} role="switch" aria-checked={noOverlay} aria-label="隐藏光标浮层" data-testid="computer-use-no-overlay-toggle" data-on={noOverlay ? "true" : undefined} disabled={patchConfig.isPending} onClick={() => void handleToggleNoOverlay()} /></div>
              </div>
              <div className={s.row}>
                <div className={s.rowText}><div className={s.rowLabel}><span>高危操作审批</span></div><div className={s.rowSub}>复用「安全与隐私」审批策略，前台接管单独审批</div></div>
                <div className={s.rowActions}>
                  <StatusBadge text={approvalBadge.text} tone={approvalBadge.tone} testId="computer-use-approval-badge" />
                  <Button type="button" variant="outline" size="xs" data-testid="computer-use-goto-security-btn" trailingIcon={<NavExternalIcon size={12} aria-hidden="true" />} onClick={() => navigate("/security")}>前往安全设置</Button>
                </div>
              </div>
              <div className={s.row}>
                <div className={s.rowText}><div className={s.rowLabel}><span>系统硬拦截保护</span><span className={s.lockChip}><SysLockIcon size={12} aria-hidden="true" /><span>不可关闭</span></span></div><div className={s.rowSub}>早于审批阶段强制拦截</div></div>
                <div className={s.guardTags} aria-label="系统硬拦截列表" data-testid="computer-use-guard-tags">
                  {guardrails.map((item) => <span key={item.label} className={item.mono ? s.guardTag : `${s.guardTag} ${s.guardTagCn}`}>{item.label}</span>)}
                </div>
              </div>
            </div>
          </section>
        </div>
      )}
    </SectionShell>
  );
}
