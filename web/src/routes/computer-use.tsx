import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  ChatCopyIcon,
  CtrlCheckIcon,
  CtrlChevronDownIcon,
  DocDownloadIcon,
  ImRefreshIcon,
  NavExternalIcon,
  SysLockIcon,
  SysShieldOkIcon,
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
    enabled: backendReady,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const driverInfoQuery = useQuery({
    queryKey: ["computer-use", "driver-info"],
    queryFn: () => cu.fetchComputerUseDriverInfo(),
    enabled: isManagedDesktop,
    retry: false,
    refetchOnWindowFocus: false,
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
  const [tccCopied, setTccCopied] = useState(false);
  const [tccOpen, setTccOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const unlistenRef = useRef<(() => void) | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const postSetupWasRunningRef = useRef(false);
  const grantWasRunningRef = useRef(false);

  const refreshAll = useCallback(async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["computer-use"] }),
      qc.invalidateQueries({ queryKey: ["toolsets"] }),
      qc.invalidateQueries({ queryKey: ["config"] }),
    ]);
  }, [qc]);

  useEffect(() => {
    setActionError(null);
    setActionNotice(null);
    setNeedsRestartNotice(false);
  }, [profile]);

  useEffect(
    () => () => {
      unlistenRef.current?.();
      unlistenRef.current = null;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const status = statusQuery.data;
  const driverInfo = isManagedDesktop ? (driverInfoQuery.data ?? null) : null;
  const effectivePlatform = cu.resolveEffectivePlatform(status, driverInfo);
  const platformLabel = cu.formatDriverPlatformLabel(
    effectivePlatform,
    driverInfo?.arch ?? window.__HERMES_RUNTIME__?.hostArch,
  );

  const canGrant = Boolean(status?.can_grant);
  const installedByDesktop = Boolean(driverInfo?.installedByDesktop && isManagedDesktop);
  const coreDetectedInstalled = Boolean(status?.installed);
  const driverInstalled = coreDetectedInstalled || installedByDesktop;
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
    if (!watchingPostSetup) {
      postSetupWasRunningRef.current = false;
      return;
    }
    if (postSetupStatusQuery.isError) {
      postSetupWasRunningRef.current = false;
      setWatchingPostSetup(false);
      setInstallMode("idle");
      setActionNotice(null);
      setActionError(cu.resolveComputerUseError(postSetupStatusQuery.error, "查询后端驱动安装进度失败"));
      return;
    }
    if (postSetupRunning) {
      postSetupWasRunningRef.current = true;
      return;
    }
    const data = postSetupStatusQuery.data;
    if (!data) return;
    if (postSetupWasRunningRef.current || data.running === false || typeof data.exit_code === "number") {
      postSetupWasRunningRef.current = false;
      setWatchingPostSetup(false);
      setInstallMode("idle");
      const failMsg = cu.resolveActionFailure(data, "后端驱动安装未完成，请展开日志或重试");
      if (failMsg) {
        setActionNotice(null);
        setActionError(failMsg);
        void refreshAll();
      } else {
        const finalize = !toolsetEnabled
          ? toggleToolset.mutateAsync({ name: "computer_use", enabled: true }).catch(() => {})
          : Promise.resolve();
        setActionNotice("驱动安装已完成");
        void finalize.finally(() => void refreshAll());
      }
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
    if (!watchingGrant) {
      grantWasRunningRef.current = false;
      return;
    }
    if (grantStatusQuery.isError) {
      grantWasRunningRef.current = false;
      setWatchingGrant(false);
      setActionNotice(null);
      setActionError(cu.resolveComputerUseError(grantStatusQuery.error, "查询系统权限授权状态失败"));
      return;
    }
    if (grantActionRunning) {
      grantWasRunningRef.current = true;
      return;
    }
    const data = grantStatusQuery.data;
    if (!data) return;
    if (grantWasRunningRef.current || data.running === false || typeof data.exit_code === "number") {
      grantWasRunningRef.current = false;
      setWatchingGrant(false);
      void qc.invalidateQueries({ queryKey: ["computer-use", "status"] });
      const failMsg = cu.resolveActionFailure(data, "系统权限授权失败");
      if (failMsg) {
        setActionNotice(null);
        setActionError(failMsg);
      } else {
        setActionNotice("已刷新系统权限状态");
      }
    }
  }, [grantActionRunning, grantStatusQuery.data, grantStatusQuery.error, grantStatusQuery.isError, qc, watchingGrant]);

  const isInstalling = installMode !== "idle" || watchingPostSetup || postSetupRunning;

  const accessibilityGranted = status?.accessibility === true;
  const screenRecordingGranted = status?.screen_recording === true;
  const screenCapturable = status?.screen_recording_capturable;
  const allMacPermsGranted =
    coreDetectedInstalled && accessibilityGranted && screenRecordingGranted && screenCapturable !== false;
  const needsPermissions =
    canGrant &&
    coreDetectedInstalled &&
    (!accessibilityGranted || !screenRecordingGranted || screenCapturable === false);
  const driverReady = coreDetectedInstalled && status?.ready === true && !needsPermissions;

  const readiness = {
    isInstalling,
    driverInstalled,
    pendingGatewayEnv,
    toolsetEnabled,
    needsPermissions,
    driverReady,
    statusError: status?.error,
    statusReady: status?.ready,
  };
  const overviewBadge = cu.resolveOverviewBadge(readiness);
  const driverCardBadge = cu.resolveDriverCardBadge(readiness);

  const versionTag = cu.formatVersionTag(status?.version ?? driverInfo?.version) ?? "cua-driver";
  const resolvedInstalledPath =
    (installedByDesktop ? driverInfo?.managedBinaryPath : null) ??
    cu.extractStatusBinaryPath(status) ??
    "外部环境 PATH";

  const noOverlay = cu.resolveNoOverlayValue(config, effectivePlatform);
  const approvalBadge = cu.resolveApprovalBadge(
    effectiveApprovalMode(config?.approvals?.mode, kernelDefaultApprovalMode(configDefaults)),
  );
  const guardrails = cu.hardBlockedGuardrailsForPlatform(effectivePlatform);
  const progressView = cu.computeInstallProgressView(installProgress, driverInfo?.packageSizeBytes);
  const isManuallyPaused = driverInstalled && !toolsetEnabled && !isInstalling;

  const startPostSetupFallback = useCallback(async () => {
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
  }, [profile, qc]);

  const handleInstall = useCallback(
    async (force = false) => {
      if (isInstalling) return;
      setActionError(null);
      setActionNotice(null);

      // Frozen Core only supports `chromium` in post-setup; in Tauri managed mode,
      // driver installation MUST go through H290-rust native IPC. Attached local/remote
      // and web modes use Core post-setup on the connected backend.
      if (!isManagedDesktop) {
        await startPostSetupFallback();
        return;
      }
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
        if (result.needsGatewayRestart) {
          setNeedsRestartNotice(true);
        } else if (!toolsetEnabled) {
          await toggleToolset.mutateAsync({ name: "computer_use", enabled: true }).catch(() => {});
        }
        await refreshAll();
        const sourceLabel = result.source === "mirror" ? "国内镜像" : "GitHub";
        setActionNotice(
          result.needsGatewayRestart
            ? `已通过${sourceLabel}安装 cua-driver v${result.version}，请重启内置内核生效`
            : `已通过${sourceLabel}安装 cua-driver v${result.version}`,
        );
      } catch (error) {
        if (cu.isUnsupportedDesktopIpcError(error)) {
          setActionError("当前桌面端版本暂不支持内置驱动安装，请更新桌面客户端后重试");
          return;
        }
        setActionError(cu.resolveComputerUseError(error, "安装驱动失败"));
      } finally {
        unlistenRef.current?.();
        unlistenRef.current = null;
        setInstallMode((prev) => (prev === "native" ? "idle" : prev));
      }
    },
    [isInstalling, isManagedDesktop, refreshAll, startPostSetupFallback, toggleToolset, toolsetEnabled],
  );

  const handleUninstall = useCallback(async () => {
    if (!installedByDesktop || uninstalling || isInstalling) return;
    setActionError(null);
    setActionNotice(null);
    setUninstalling(true);
    try {
      const result = await cu.uninstallComputerUseDriverNative();
      if (!result.ok) throw new Error("卸载驱动失败");
      setNeedsRestartNotice(false);
      if (toolsetEnabled) {
        await toggleToolset.mutateAsync({ name: "computer_use", enabled: false }).catch(() => {});
      }
      await refreshAll();
      setActionNotice(result.removed ? "已卸载桌面端托管的 cua-driver" : "未发现可移除的托管驱动文件");
    } catch (error) {
      setActionError(cu.resolveComputerUseError(error, "卸载驱动失败"));
    } finally {
      setUninstalling(false);
    }
  }, [installedByDesktop, isInstalling, refreshAll, toggleToolset, toolsetEnabled, uninstalling]);

  const handleMasterToggle = useCallback(async () => {
    if (!canToggleMaster || toggleToolset.isPending || isInstalling || uninstalling) return;
    setActionError(null);
    setActionNotice(null);
    try {
      await toggleToolset.mutateAsync({ name: "computer_use", enabled: !toolsetEnabled });
      setActionNotice(!toolsetEnabled ? "已启用电脑操控" : "已停用电脑操控");
    } catch (error) {
      setActionError(cu.resolveComputerUseError(error, "切换电脑操控开关失败"));
    }
  }, [canToggleMaster, isInstalling, toggleToolset, toolsetEnabled, uninstalling]);

  const handleToggleNoOverlay = useCallback(async () => {
    if (patchConfig.isPending) return;
    setActionError(null);
    setActionNotice(null);
    try {
      await patchConfig.mutateAsync({ computer_use: { no_overlay: !noOverlay } });
      setActionNotice(!noOverlay ? "已隐藏光标浮层" : "已开启光标浮层");
    } catch (error) {
      setActionError(cu.resolveComputerUseError(error, "保存光标浮层设置失败"));
    }
  }, [noOverlay, patchConfig]);

  const handleRecheck = useCallback(async () => {
    if (rechecking) return;
    setRechecking(true);
    setActionError(null);
    try {
      await Promise.all([statusQuery.refetch(), isManagedDesktop ? driverInfoQuery.refetch() : Promise.resolve()]);
      setActionNotice("已完成驱动状态检测");
    } catch (error) {
      setActionError(cu.resolveComputerUseError(error, "检测驱动状态失败"));
    } finally {
      setRechecking(false);
    }
  }, [driverInfoQuery, isManagedDesktop, rechecking, statusQuery]);

  const handleGrantPermissions = useCallback(async () => {
    if (!canGrant || !coreDetectedInstalled || grantSubmitting || watchingGrant) return;
    setActionError(null);
    setActionNotice(null);
    setGrantSubmitting(true);
    grantWasRunningRef.current = false;
    qc.removeQueries({ queryKey: GRANT_ACTION_KEY });
    try {
      await cu.requestComputerUsePermissionsGrant(profile);
      setWatchingGrant(true);
      setActionNotice("已拉起系统权限授权窗口，请在系统弹窗中批准后刷新状态");
    } catch (error) {
      setActionError(cu.resolveComputerUseError(error, "触发系统权限授权失败"));
    } finally {
      setGrantSubmitting(false);
    }
  }, [canGrant, coreDetectedInstalled, grantSubmitting, profile, qc, watchingGrant]);

  const handleCopyTcc = useCallback(() => {
    if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(cu.TCC_RESET_COMMAND).catch(() => {});
    setTccCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setTccCopied(false), 1_800);
  }, []);

  const handleRestartManagedRuntime = useCallback(async () => {
    if (!isManagedDesktop) return;
    const restart = window.hermesDesktop?.restartManagedRuntime;
    if (!restart || restartingRuntime) return;
    setRestartingRuntime(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const result = await restart();
      if (!result?.ok) {
        throw new Error(result?.error || "重启内置内核失败");
      }
      setNeedsRestartNotice(false);
      await refreshAll();
      setActionNotice("内置内核已重启，驱动状态已更新");
    } catch (error) {
      setActionError(cu.resolveComputerUseError(error, "重启内置内核失败"));
    } finally {
      setRestartingRuntime(false);
    }
  }, [isManagedDesktop, refreshAll, restartingRuntime]);

  const postSetupLogText = postSetupStatusQuery.data?.lines?.length
    ? postSetupStatusQuery.data.lines.join("\n")
    : postSetupStatusQuery.data?.output || "";
  const dimmedClass = isManuallyPaused ? `${s.card} ${s.cardDimmed}` : s.card;

  return (
    <SectionShell title="电脑操控" sub="桌面驱动、系统权限与安全护栏">
      {configLoading && statusQuery.isLoading ? (
        <LoadingState variant="page" label="正在读取电脑操控状态…" />
      ) : (
        <div className={s.page} data-testid="computer-use-page">
          <section className={s.card} aria-label="电脑操控总览">
            <div className={s.row}>
              <div className={s.rowText}>
                <div className={s.rowLabel}>
                  <span>启用电脑操控</span>
                  <span className={s.badge} data-tone={overviewBadge.tone} data-testid="computer-use-overview-badge">
                    <span className={s.badgeDot} aria-hidden="true" />
                    <span>{overviewBadge.text}</span>
                  </span>
                </div>
                <div className={s.overviewMeta}>
                  <span className={s.overviewMetaMono}>{platformLabel} · {versionTag}</span>
                  {!canGrant ? (
                    <>
                      <span className={s.metaSep} aria-hidden="true">·</span>
                      <span className={s.noGrantNote} data-testid="computer-use-no-grant-note">
                        <span className={s.noGrantDot} aria-hidden="true" />
                        <span>当前系统无需额外系统授权</span>
                      </span>
                    </>
                  ) : null}
                </div>
              </div>
              <div className={s.rowActions}>
                <button
                  type="button"
                  className={s.toggle}
                  role="switch"
                  aria-checked={toolsetEnabled && canToggleMaster}
                  aria-label="启用电脑操控"
                  title={
                    !driverInstalled
                      ? "请先安装驱动后再启用"
                      : masterToggleBlockedByRestart
                        ? "请先重启内置内核使驱动生效后再启用"
                        : undefined
                  }
                  data-testid="computer-use-master-toggle"
                  data-on={toolsetEnabled && canToggleMaster ? "true" : undefined}
                  disabled={!canToggleMaster || toggleToolset.isPending || isInstalling || uninstalling}
                  onClick={() => void handleMasterToggle()}
                />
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

          <section className={dimmedClass} aria-label="驱动安装与运行状态" data-testid="computer-use-driver-card">
            <div className={s.cardHead}>
              <div className={s.cardTitleGroup}>
                <h2 className={s.cardTitle}>驱动安装与运行状态</h2>
                <span className={s.badge} data-tone={driverCardBadge.tone} data-testid="computer-use-driver-badge">{driverCardBadge.text}</span>
              </div>
              {driverInstalled && !isInstalling ? (
                <div className={s.cardActions}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={rechecking || statusQuery.isFetching}
                    leadingIcon={<ImRefreshIcon size={12} className={rechecking || statusQuery.isFetching ? s.spin : undefined} aria-hidden="true" />}
                    onClick={() => void handleRecheck()}
                  >
                    重新检测
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled={uninstalling} onClick={() => void handleInstall(true)}>重装</Button>
                  {installedByDesktop ? (
                    <Button type="button" variant="ghost" tone="danger" size="sm" loading={uninstalling} data-testid="computer-use-uninstall-btn" onClick={() => void handleUninstall()}>卸载</Button>
                  ) : null}
                </div>
              ) : null}
            </div>

            {!driverInstalled && !isInstalling ? (
              <div className={s.subStack} data-testid="computer-use-uninstalled-view">
                <div className={s.kvGrid}>
                  <div className={s.kvItem}>
                    <span className={s.kvLabel}>驱动组件</span>
                    <span className={s.kvVal}><span className={s.kvMono}>{versionTag}</span></span>
                  </div>
                  <div className={s.kvItem}>
                    <span className={s.kvLabel}>安装包体积</span>
                    <span className={s.kvVal}>
                      {driverInfo?.packageSizeBytes ? (
                        <>
                          <span className={s.kvMono}>{cu.formatBytesMb(driverInfo.packageSizeBytes)}</span>
                          <span className={s.kvSub}>{platformLabel}</span>
                        </>
                      ) : (
                        <span className={s.kvSub}>由内核自动匹配平台包</span>
                      )}
                    </span>
                  </div>
                  <div className={s.kvItem}>
                    <span className={s.kvLabel}>下载源</span>
                    <span className={s.kvVal}>
                      {driverInfo ? (
                        driverInfo.mirrorUrl ? (
                          <><span>国内加速镜像</span><span className={s.kvSub}>失败回退 GitHub</span></>
                        ) : (
                          <span>GitHub 官方发布</span>
                        )
                      ) : (
                        <span>内核自动安装通道</span>
                      )}
                    </span>
                  </div>
                </div>
                <div className={s.installCtaRow}>
                  <span className={s.shaPill}>
                    <SysShieldOkIcon size={12} aria-hidden="true" />
                    <span>{driverInfo?.expectedSha256 ? `SHA-256: ${cu.formatShortSha256(driverInfo.expectedSha256)}` : "通过 Core post-setup 自动校验安装"}</span>
                  </span>
                  <Button type="button" variant="solid" tone="accent" size="md" data-testid="computer-use-install-btn" leadingIcon={<DocDownloadIcon size={16} aria-hidden="true" />} onClick={() => void handleInstall(false)}>
                    一键安装驱动
                  </Button>
                </div>
              </div>
            ) : null}

            {isInstalling ? (
              <div className={s.progressBox} data-testid="computer-use-installing-view">
                {installMode === "native" ? (
                  <>
                    <div className={s.stepTrack}>
                      <div className={s.stepItem} data-step-state={progressView.step > 1 ? "done" : "active"}>
                        <span className={s.stepNum}>1</span><span className={s.stepLabel}>下载驱动包</span>
                      </div>
                      <div className={s.stepItem} data-step-state={progressView.step > 2 ? "done" : progressView.step === 2 ? "active" : "pending"}>
                        <span className={s.stepNum}>2</span><span className={s.stepLabel}>校验 SHA-256</span>
                      </div>
                      <div className={s.stepItem} data-step-state={progressView.step === 3 ? "active" : "pending"}>
                        <span className={s.stepNum}>3</span><span className={s.stepLabel}>安装与体检</span>
                      </div>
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
                  <div className={s.kvItem}>
                    <span className={s.kvLabel}>安装路径</span>
                    <span className={s.kvVal}><span className={s.kvMono} title={resolvedInstalledPath}>{resolvedInstalledPath}</span></span>
                  </div>
                  <div className={s.kvItem}>
                    <span className={s.kvLabel}>版本与来源</span>
                    <span className={s.kvVal}>
                      <span className={s.kvMono}>{status?.version ?? driverInfo?.version ?? "已检测"}</span>
                      <span className={s.kvSub} data-testid="computer-use-management-note">{installedByDesktop ? "SHA-256 已通过" : "外部环境管理（不自动卸载）"}</span>
                    </span>
                  </div>
                </div>

                {pendingGatewayEnv ? (
                  <Alert
                    tone="warning"
                    layout="inline"
                    data-testid="computer-use-restart-notice"
                    actions={isManagedDesktop && window.hermesDesktop?.restartManagedRuntime ? <Button type="button" variant="solid" tone="accent" size="xs" loading={restartingRuntime} onClick={() => void handleRestartManagedRuntime()}>重启内置内核</Button> : undefined}
                  >
                    <p>托管驱动已写入本地，重启内置内核后即可生效。</p>
                  </Alert>
                ) : null}
                {status?.error ? <Alert tone="danger" layout="inline"><p>{status.error}</p></Alert> : null}

                {(status?.checks.length ?? 0) > 0 ? (
                  <div className={s.doctorGrid} aria-label="驱动体检项" data-testid="computer-use-doctor-grid">
                    {status!.checks.map((check) => {
                      const state = cu.normalizeDoctorCheckStatus(check.status);
                      return (
                        <div key={`${check.label}-${check.message}`} className={s.doctorItem} data-status={state}>
                          <div className={s.doctorLeft}>
                            <span className={s.statusDot} data-status={state} aria-hidden="true" />
                            <span className={s.doctorName}>{check.label}</span>
                          </div>
                          <span className={s.doctorMsg} title={check.message}>{check.message || check.status}</span>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>

          {canGrant ? (
            <section className={dimmedClass} aria-label="系统权限" data-testid="computer-use-mac-perms-card">
              <div className={s.cardHead}>
                <div className={s.cardTitleGroup}>
                  <h2 className={s.cardTitle}>系统权限</h2>
                  <span className={s.badge} data-tone={!coreDetectedInstalled ? "neutral" : allMacPermsGranted ? "ok" : "warn"}>
                    <span className={s.badgeDot} aria-hidden="true" />
                    <span>{!coreDetectedInstalled ? "安装驱动后授权" : allMacPermsGranted ? "已全部授予" : "需授予系统权限"}</span>
                  </span>
                </div>
                <div className={s.cardActions}>
                  <Button type="button" variant="outline" size="sm" disabled={!coreDetectedInstalled || rechecking || statusQuery.isFetching} onClick={() => void handleRecheck()}>刷新状态</Button>
                  <Button type="button" variant="solid" tone="accent" size="sm" loading={grantSubmitting || watchingGrant} disabled={!coreDetectedInstalled || allMacPermsGranted} data-testid="computer-use-grant-btn" onClick={() => void handleGrantPermissions()}>
                    {allMacPermsGranted ? "权限已就绪" : "授予权限"}
                  </Button>
                </div>
              </div>

              <div className={s.rowList}>
                <div className={s.row}>
                  <div className={s.rowText}>
                    <div className={s.rowLabel}><span>辅助功能（Accessibility）</span></div>
                    <div className={s.rowSub}>窗口枚举与键鼠操控 · <code className={s.inlineCode}>{cu.CUA_DRIVER_BUNDLE_ID}</code></div>
                  </div>
                  <div className={s.rowActions}>
                    <span className={s.badge} data-testid="computer-use-perm-accessibility" data-tone={!coreDetectedInstalled ? "neutral" : accessibilityGranted ? "ok" : "err"}>
                      <span className={s.badgeDot} aria-hidden="true" />
                      <span>{!coreDetectedInstalled ? "待安装驱动" : accessibilityGranted ? "已授予" : "未授权"}</span>
                    </span>
                  </div>
                </div>

                <div className={s.row}>
                  <div className={s.rowText}>
                    <div className={s.rowLabel}><span>屏幕录制（Screen Recording）</span></div>
                    <div className={s.rowSub}>窗口截图与元素定位 · <code className={s.inlineCode}>{cu.CUA_DRIVER_BUNDLE_ID}</code></div>
                  </div>
                  <div className={s.rowActions}>
                    <span className={s.badge} data-testid="computer-use-perm-screen" data-tone={!coreDetectedInstalled ? "neutral" : !screenRecordingGranted ? "err" : screenCapturable === false ? "warn" : "ok"}>
                      <span className={s.badgeDot} aria-hidden="true" />
                      <span>{!coreDetectedInstalled ? "待安装驱动" : !screenRecordingGranted ? "未授权" : screenCapturable === false ? "屏幕不可捕获" : "已授予"}</span>
                    </span>
                  </div>
                </div>
              </div>

              <details className={s.collapse} open={tccOpen} onToggle={(event) => setTccOpen(event.currentTarget.open)} data-testid="computer-use-tcc-collapse">
                <summary className={s.collapseSummary}>
                  <span>权限失效修复（系统设置已开启但仍报错时使用）</span>
                  <span className={s.collapseChevron}><span>{tccOpen ? "收起" : "展开"}</span><CtrlChevronDownIcon size={12} aria-hidden="true" /></span>
                </summary>
                <div className={s.collapseBody}>
                  <div className={s.cmdBar}>
                    <code className={s.cmdCode} data-testid="computer-use-tcc-cmd">{cu.TCC_RESET_COMMAND}</code>
                    <Button type="button" variant="outline" size="xs" data-testid="computer-use-copy-tcc-btn" leadingIcon={tccCopied ? <CtrlCheckIcon size={12} aria-hidden="true" /> : <ChatCopyIcon size={12} aria-hidden="true" />} onClick={handleCopyTcc}>
                      {tccCopied ? "已复制" : "复制命令"}
                    </Button>
                  </div>
                </div>
              </details>
            </section>
          ) : null}

          <section className={dimmedClass} aria-label="操控方式与安全护栏" data-testid="computer-use-guard-card">
            <div className={s.cardHead}>
              <div className={s.cardTitleGroup}><h2 className={s.cardTitle}>操控方式与安全护栏</h2></div>
            </div>

            <div className={s.rowList}>
              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}><span>操控方式</span></div>
                  <div className={s.rowSub}>默认后台投递不打断当前窗口，前台接管需单独审批</div>
                </div>
                <div className={s.rowActions}><span className={s.badge} data-tone="neutral">后台投递</span></div>
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>隐藏光标浮层</span><code className={s.inlineCode}>no_overlay</code>
                  </div>
                  <div className={s.rowSub}>关闭光标覆盖层以降低空闲 CPU 占用（macOS / Linux X11 默认开启，Windows / Wayland 默认关闭）</div>
                </div>
                <div className={s.rowActions}>
                  <button
                    type="button"
                    className={s.toggle}
                    role="switch"
                    aria-checked={noOverlay}
                    aria-label="隐藏光标浮层"
                    data-testid="computer-use-no-overlay-toggle"
                    data-on={noOverlay ? "true" : undefined}
                    disabled={patchConfig.isPending}
                    onClick={() => void handleToggleNoOverlay()}
                  />
                </div>
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}><span>高危操作审批</span></div>
                  <div className={s.rowSub}>复用「安全与隐私」审批策略，前台接管单独审批</div>
                </div>
                <div className={s.rowActions}>
                  <span className={s.badge} data-tone={approvalBadge.tone} data-testid="computer-use-approval-badge">
                    <span className={s.badgeDot} aria-hidden="true" />
                    <span>{approvalBadge.text}</span>
                  </span>
                  <Button type="button" variant="outline" size="xs" data-testid="computer-use-goto-security-btn" trailingIcon={<NavExternalIcon size={12} aria-hidden="true" />} onClick={() => navigate("/security")}>
                    前往安全设置
                  </Button>
                </div>
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>系统硬拦截保护</span>
                    <span className={s.lockChip}><SysLockIcon size={12} aria-hidden="true" /><span>不可关闭</span></span>
                  </div>
                  <div className={s.rowSub}>早于审批阶段强制拦截</div>
                </div>
                <div className={s.guardTags} aria-label="系统硬拦截列表" data-testid="computer-use-guard-tags">
                  {guardrails.map((item) => (
                    <span key={item.label} className={item.mono ? s.guardTag : `${s.guardTag} ${s.guardTagCn}`}>{item.label}</span>
                  ))}
                </div>
              </div>
            </div>
          </section>
        </div>
      )}
    </SectionShell>
  );
}
