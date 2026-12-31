import { useCallback, useEffect, useId, useState, type RefObject } from "react";
import { Link } from "react-router-dom";
import {
  ChatCopyIcon,
  CtrlArrowRightIcon,
  CtrlChevronDownIcon,
  DocBundleIcon,
  ImRefreshIcon,
  ImResetIcon,
  SysFailIcon,
  SysLogsIcon,
} from "@hermes/icons";
import type { UpdateConfig, UpdateCredentialStatus } from "@hermes/protocol";
import { Button, CopyButton, StatusDot } from "@hermes/shared-ui";
import { Collapsible } from "@/components/ui/collapsible";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { versionLabel } from "@/lib/build-info";
import { redact, redactSummary } from "@/lib/debug-redact";
import { formatOperationError } from "@/lib/error-normalizer";
import { forceExistingGatewayReconnect } from "@/lib/gateway-client";
import { runtime } from "@/lib/runtime";
import {
  formatDownloadSourceLabel,
  formatUiHotfixInstalledAt,
  formatUpdateChannelLabel,
  formatUpdatePhaseLabel,
} from "@/lib/software-update";
import {
  DEFAULT_UPDATE_TIMEOUT_SECONDS,
  defaultUpdateConfig,
  getUpdateConfig,
  getUpdateCredentialStatus,
  hasUpdateConfigBridge,
  normalizeUpdateConfig,
} from "@/lib/update-config";
import { useConfirm } from "@/lib/use-confirm";
import {
  ChannelSourcePartition,
  toEndpointDraft,
  toManifestDraft,
} from "./channel-source-partition";
import s from "./advanced-update-options.module.css";

type InlineFeedback = { tone: "ok" | "error"; text: string } | null;

export interface AdvancedUpdateOptionsProps {
  offlineMode?: boolean;
  diagDetailOpen?: boolean;
  onDiagDetailOpenChange?: (open: boolean) => void;
  diagPartitionRef?: RefObject<HTMLElement | null>;
}

export function AdvancedUpdateOptions({
  offlineMode = false,
  diagDetailOpen,
  onDiagDetailOpenChange,
  diagPartitionRef,
}: AdvancedUpdateOptionsProps) {
  const updates = useSoftwareUpdate();
  const { state, busy, uiVersion, uiHotfixActive, uiHotfixInstalledAt } = updates;
  const runtimeInfoQuery = useRuntimeInfo();
  const { confirm } = useConfirm();

  const p2HeadingId = useId();
  const p3HeadingId = useId();

  const [savedConfig, setSavedConfig] = useState<UpdateConfig>(() => ({
    ...defaultUpdateConfig(),
    channel: state.channel || "stable",
  }));
  const [endpointDraft, setEndpointDraft] = useState("");
  const [manifestDraft, setManifestDraft] = useState("");
  const [timeoutDraft, setTimeoutDraft] = useState(String(DEFAULT_UPDATE_TIMEOUT_SECONDS));
  const [cfgLoaded, setCfgLoaded] = useState(false);
  const [credentialStatus, setCredentialStatus] = useState<UpdateCredentialStatus | null>(null);
  const [loadFeedback, setLoadFeedback] = useState<InlineFeedback>(null);
  const [recoveryFeedback, setRecoveryFeedback] = useState<InlineFeedback>(null);

  const [checkingUiHotfix, setCheckingUiHotfix] = useState(false);
  const [restoringUi, setRestoringUi] = useState(false);
  const [reextractingKernel, setReextractingKernel] = useState(false);

  const [internalDiagOpen, setInternalDiagOpen] = useState(false);
  const isDiagDetailOpen = diagDetailOpen ?? internalDiagOpen;
  const setDiagDetailOpen = useCallback(
    (next: boolean) => {
      if (onDiagDetailOpenChange) onDiagDetailOpenChange(next);
      else setInternalDiagOpen(next);
    },
    [onDiagDetailOpenChange],
  );

  const adoptConfigSnapshot = useCallback(
    (rawConfig: UpdateConfig, stateCustomSource?: boolean) => {
      const normalized = normalizeUpdateConfig(rawConfig);
      setSavedConfig(normalized);
      setEndpointDraft(toEndpointDraft(normalized.shellUpdaterEndpoint, stateCustomSource));
      setManifestDraft(toManifestDraft(normalized.releaseManifestUrl));
      setTimeoutDraft(String(normalized.timeoutSeconds));
    },
    [],
  );

  const markConfigLoaded = useCallback(() => setCfgLoaded(true), []);

  useEffect(() => {
    let cancelled = false;
    if (!hasUpdateConfigBridge()) return;
    void (async () => {
      try {
        const [snapshot, latestState] = await Promise.all([
          getUpdateConfig(),
          window.hermesDesktop?.softwareUpdateSnapshot
            ? updates.refresh()
            : Promise.resolve(state),
        ]);
        if (cancelled) return;
        if (!snapshot.ok) {
          setLoadFeedback({
            tone: "error",
            text: formatOperationError(snapshot.configError ?? "读取更新配置失败", "读取更新配置"),
          });
          return;
        }
        adoptConfigSnapshot(snapshot.config, latestState.customSource);
        if (snapshot.configError) {
          setLoadFeedback({ tone: "error", text: formatOperationError(snapshot.configError, "读取更新配置") });
        } else {
          setLoadFeedback(null);
        }
        if (window.hermesDesktop?.getUpdateCredentialStatus) {
          const cred = await getUpdateCredentialStatus();
          if (!cancelled) setCredentialStatus(cred);
        }
        if (!cancelled) setCfgLoaded(true);
      } catch (error) {
        if (!cancelled) {
          setLoadFeedback({ tone: "error", text: formatOperationError(error, "读取更新配置") });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [adoptConfigSnapshot, updates.refresh]);

  const effectiveChannel = cfgLoaded ? savedConfig.channel : state.channel || savedConfig.channel;
  // Rely strictly on the Rust-authoritative customSource flag (release builds carry a non-empty official endpoint).
  const customSourceActive = Boolean(state.customSource);

  const runtimeInfo = runtimeInfoQuery.data;
  const runtimeVersion = runtimeInfo?.current?.runtimeVersion;
  const kernelVersion = runtimeInfo?.current?.kernelVersion;
  const boundKernelDisplay =
    runtimeVersion && !runtimeVersion.startsWith("dev-local-")
      ? runtimeVersion
      : kernelVersion
        ? versionLabel(kernelVersion)
        : "随安装包配套";

  const managed = runtime.isManaged();
  const canReextractKernel =
    managed &&
    Boolean(runtimeInfo?.packaged) &&
    Boolean(typeof window !== "undefined" && window.hermesDesktop?.reinstallManagedRuntime);

  const reextractDisabledTitle = !managed
    ? "当前连接外部内核，无法重新解压内置内核"
    : !runtimeInfo?.packaged
      ? "当前开发环境未附带随包内置内核"
      : undefined;

  const uiInstalledAtLabel = formatUiHotfixInstalledAt(uiHotfixInstalledAt);
  const downloadChannelLabel = formatDownloadSourceLabel(state.downloadSource, customSourceActive);
  const phaseLabel = formatUpdatePhaseLabel(state.phase);
  const phaseTone =
    state.phase === "error"
      ? "danger"
      : state.phase === "idle" || state.phase === "completed"
        ? "success"
        : "info";

  const handleCheckUiHotfix = useCallback(async () => {
    setCheckingUiHotfix(true);
    setRecoveryFeedback(null);
    try {
      const result = await updates.check("ui");
      if (result.phase === "error") {
        setRecoveryFeedback({
          tone: "error",
          text: formatOperationError(result.error, "检查轻量界面热修"),
        });
      } else if (result.targets.some((target) => target.kind === "ui")) {
        setRecoveryFeedback({
          tone: "ok",
          text: "检测到轻量界面热修，可在上方更新卡片下载并应用",
        });
      } else {
        setRecoveryFeedback({
          tone: "ok",
          text: "当前界面已是最新热修版本，无需重启内核",
        });
      }
    } catch (error) {
      setRecoveryFeedback({
        tone: "error",
        text: formatOperationError(error, "检查轻量界面热修"),
      });
    } finally {
      setCheckingUiHotfix(false);
    }
  }, [updates.check]);

  const handleRestoreBundledUi = useCallback(async () => {
    if (!uiHotfixActive) return;
    const confirmed = await confirm({
      title: "还原随包界面",
      body: `将移除当前生效的界面热修补丁（${versionLabel(uiVersion)}），恢复为安装包自带的 ${versionLabel(state.currentVersion)} 界面并刷新窗口。内置内核、配置与对话均不受影响。`,
      confirmLabel: "确认还原界面",
      danger: true,
    });
    if (!confirmed) return;
    setRestoringUi(true);
    setRecoveryFeedback(null);
    try {
      const result = await updates.restoreBundledUi();
      if (result.phase === "error") {
        setRecoveryFeedback({
          tone: "error",
          text: formatOperationError(result.error, "还原随包界面"),
        });
        return;
      }
      setRecoveryFeedback({
        tone: "ok",
        text: `已还原为随包内嵌界面（${versionLabel(state.currentVersion)}）`,
      });
    } catch (error) {
      setRecoveryFeedback({
        tone: "error",
        text: formatOperationError(error, "还原随包界面"),
      });
    } finally {
      setRestoringUi(false);
    }
  }, [confirm, state.currentVersion, uiHotfixActive, uiVersion, updates.restoreBundledUi]);

  const handleReextractKernel = useCallback(async () => {
    if (!canReextractKernel || !window.hermesDesktop?.reinstallManagedRuntime) return;
    const confirmed = await confirm({
      title: "重新解压当前内置内核",
      body: `此操作仅用于修复损坏或缺失的内核文件：会从当前桌面安装包重新解压配套内置内核（${boundKernelDisplay}）并短暂重启内核，不会修改你的模型配置、记忆与对话记录。`,
      confirmLabel: "确认重新解压",
      danger: false,
    });
    if (!confirmed) return;
    const wasOffline =
      offlineMode ||
      (typeof window !== "undefined" && window.__HERMES_RUNTIME__?.backendReady === false);
    setReextractingKernel(true);
    setRecoveryFeedback(null);
    try {
      const result = await window.hermesDesktop.reinstallManagedRuntime();
      runtime.applyRuntimeControlResult?.(result);
      if (!result.ok) {
        await runtimeInfoQuery.refetch().catch(() => undefined);
        setRecoveryFeedback({
          tone: "error",
          text: formatOperationError(result.error, "重新解压内置内核"),
        });
        return;
      }
      if (result.backendReady) {
        await runtime.refreshGatewayUrl?.().catch(() => undefined);
        forceExistingGatewayReconnect("reinstall-managed-runtime");
        window.dispatchEvent(new Event("hermes-runtime-changed"));
      }
      await runtimeInfoQuery.refetch().catch(() => undefined);
      setRecoveryFeedback({
        tone: "ok",
        text:
          wasOffline && result.backendReady
            ? `已重新解压并启动配套内置内核（${boundKernelDisplay}），正在进入工作台…`
            : `已重新解压并验证配套内置内核（${boundKernelDisplay}）`,
      });
      if (wasOffline && result.backendReady) {
        window.setTimeout(() => window.location.reload(), 350);
      }
    } catch (error) {
      setRecoveryFeedback({
        tone: "error",
        text: formatOperationError(error, "重新解压内置内核"),
      });
    } finally {
      setReextractingKernel(false);
    }
  }, [boundKernelDisplay, canReextractKernel, confirm, offlineMode, runtimeInfoQuery]);

  const buildDiagnosticPayload = useCallback(() => {
    const payload = redact({
      desktopVersion: state.currentVersion,
      bundledKernel: boundKernelDisplay,
      uiLayer: uiVersion,
      uiHotfixActive,
      uiHotfixInstalledAt,
      channel: formatUpdateChannelLabel(effectiveChannel),
      downloadChannel: downloadChannelLabel,
      status: phaseLabel,
      checkedAt: state.checkedAt ? new Date(state.checkedAt).toISOString() : null,
      customSource: customSourceActive,
      error: state.error
        ? {
            code: state.error.code,
            summary: formatOperationError(state.error, "软件更新"),
            detail: state.error.detail,
          }
        : null,
      warnings: state.warnings.map((warning) => ({
        code: warning.code,
        detail: warning.detail,
      })),
    });
    return JSON.stringify(payload, null, 2);
  }, [
    boundKernelDisplay,
    customSourceActive,
    downloadChannelLabel,
    effectiveChannel,
    phaseLabel,
    state.checkedAt,
    state.currentVersion,
    state.error,
    state.warnings,
    uiHotfixActive,
    uiHotfixInstalledAt,
    uiVersion,
  ]);

  const hasDiagnosticIssues = Boolean(state.error) || state.warnings.length > 0;
  const diagnosticSummary = state.error
    ? formatOperationError(state.error, "软件更新")
    : "部分更新检查项暂未完成";
  const diagnosticCode = state.error?.code || state.warnings[0]?.code || "无";
  const diagnosticDetailText = redactSummary(
    [
      state.error?.detail,
      ...state.warnings
        .map((warning) => warning.detail)
        .filter((detail) => detail && detail !== state.error?.detail),
    ]
      .filter((entry): entry is string => Boolean(entry && entry.trim()))
      .join("；") || "暂无更多技术详情",
  );

  const recoveryBusy = busy || checkingUiHotfix || restoringUi || reextractingKernel;

  return (
    <div className={s.root}>
      <ChannelSourcePartition
        savedConfig={savedConfig}
        cfgLoaded={cfgLoaded}
        endpointDraft={endpointDraft}
        setEndpointDraft={setEndpointDraft}
        manifestDraft={manifestDraft}
        setManifestDraft={setManifestDraft}
        timeoutDraft={timeoutDraft}
        setTimeoutDraft={setTimeoutDraft}
        credentialStatus={credentialStatus}
        setCredentialStatus={setCredentialStatus}
        effectiveChannel={effectiveChannel}
        customSourceActive={customSourceActive}
        updateBusy={busy}
        loadFeedback={loadFeedback}
        adoptConfigSnapshot={adoptConfigSnapshot}
        markConfigLoaded={markConfigLoaded}
        onRefreshUpdate={updates.refresh}
        onCheckUpdate={() => updates.check()}
      />

      {/* Partition 2: 版本绑定与本机恢复 */}
      <section className={s.partition} aria-labelledby={p2HeadingId}>
        <div className={s.partitionHeader}>
          <div className={s.partitionTitleGroup}>
            <span className={s.partitionIndex} aria-hidden="true">2</span>
            <h3 className={s.partitionTitle} id={p2HeadingId}>版本绑定与本机恢复</h3>
          </div>
          <span className={s.partitionNote}>内置内核与桌面应用强绑定交付，不再提供单独升级内核入口</span>
        </div>

        <div className={s.bindingGrid} aria-label="组件版本绑定状态">
          <div className={s.bindingCell}>
            <div className={s.bindingLabelRow}>
              <span className={s.bindingLabel}>桌面应用</span>
              <span className={s.pill}>主程序</span>
            </div>
            <div className={s.bindingValue}>{versionLabel(state.currentVersion)}</div>
            <div className={s.bindingDesc}>通过完整桌面安装包统一升级与校验</div>
          </div>

          <div className={s.bindingCell}>
            <div className={s.bindingLabelRow}>
              <span className={s.bindingLabel}>配套内置内核</span>
              <span className={s.pill} data-tone="success">随应用强绑定</span>
            </div>
            <div className={s.bindingValue}>{boundKernelDisplay}</div>
            <div className={s.bindingDesc}>随桌面安装包自动匹配，禁止单独升级</div>
          </div>

          <div className={s.bindingCell}>
            <div className={s.bindingLabelRow}>
              <span className={s.bindingLabel}>当前界面层</span>
              <span className={s.pill} data-tone={uiHotfixActive ? "info" : undefined}>
                {uiHotfixActive ? "热修补丁生效" : "随包内嵌"}
              </span>
            </div>
            <div className={s.bindingValue}>{versionLabel(uiVersion)}</div>
            <div className={s.bindingDesc}>
              {uiHotfixActive
                ? uiInstalledAtLabel
                  ? `安装于 ${uiInstalledAtLabel}（未重启内核）`
                  : "已启用轻量界面热修补丁（未重启内核）"
                : "与当前桌面安装包内嵌界面一致"}
            </div>
          </div>
        </div>

        <div className={s.recoveryBar}>
          <div className={s.actionGroup}>
            <Button
              variant="outline"
              size="sm"
              loading={checkingUiHotfix}
              disabled={recoveryBusy || !updates.supported}
              leadingIcon={<ImRefreshIcon size={12} />}
              onClick={() => void handleCheckUiHotfix()}
            >
              检查轻量界面热修
            </Button>

            <Button
              variant="outline"
              size="sm"
              tone={uiHotfixActive ? "danger" : "neutral"}
              loading={restoringUi}
              disabled={!uiHotfixActive || recoveryBusy || !updates.supported}
              leadingIcon={<ImResetIcon size={12} />}
              onClick={() => void handleRestoreBundledUi()}
            >
              还原随包界面
            </Button>

            <Button
              variant="outline"
              size="sm"
              loading={reextractingKernel}
              disabled={!canReextractKernel || recoveryBusy}
              title={reextractDisabledTitle}
              leadingIcon={<DocBundleIcon size={12} />}
              onClick={() => void handleReextractKernel()}
            >
              重新解压当前内置内核
            </Button>
          </div>

          {recoveryFeedback && (
            <span
              className={s.inlineFeedback}
              data-tone={recoveryFeedback.tone === "error" ? "error" : undefined}
              role={recoveryFeedback.tone === "error" ? "alert" : "status"}
            >
              {recoveryFeedback.text}
            </span>
          )}
        </div>

        <div className={s.recoveryFooterHint}>
          <span>以上操作仅用于轻量界面补丁或本机故障修复；内核启动异常时桌面端会自动进入 PE 模式。</span>
          <Link to="/kernel" className={s.kernelLink}>
            <span>前往内核管理</span>
            <CtrlArrowRightIcon size={12} aria-hidden="true" />
          </Link>
        </div>
      </section>

      {/* Partition 3: 更新诊断（全中文） */}
      <section ref={diagPartitionRef} className={s.partition} aria-labelledby={p3HeadingId}>
        <div className={s.partitionHeader}>
          <div className={s.partitionTitleGroup}>
            <span className={s.partitionIndex} aria-hidden="true">3</span>
            <h3 className={s.partitionTitle} id={p3HeadingId}>更新诊断</h3>
          </div>
          <div className={s.actionGroup}>
            <CopyButton
              variant="outline"
              size="xs"
              text={buildDiagnosticPayload}
              copiedLabel="已复制诊断"
            >
              <ChatCopyIcon size={12} />
              复制诊断信息
            </CopyButton>
            <Link to={offlineMode ? "/debug" : "/logs"} className={s.logLink}>
              <SysLogsIcon size={12} aria-hidden="true" />
              <span>查看更新日志</span>
            </Link>
          </div>
        </div>

        <dl className={s.diagGrid}>
          <div className={s.diagCell}>
            <dt className={s.diagTerm}>更新渠道</dt>
            <dd className={s.diagValue}>{formatUpdateChannelLabel(effectiveChannel)}</dd>
          </div>
          <div className={s.diagCell}>
            <dt className={s.diagTerm}>下载通道</dt>
            <dd className={s.diagValue}>{downloadChannelLabel}</dd>
          </div>
          <div className={s.diagCell}>
            <dt className={s.diagTerm}>当前状态</dt>
            <dd className={s.diagValue} data-tone={phaseTone}>
              <StatusDot size="sm" tone={phaseTone} aria-hidden="true" />
              <span>{phaseLabel}</span>
            </dd>
          </div>
          <div className={s.diagCell}>
            <dt className={s.diagTerm}>最近检查时间</dt>
            <dd className={s.diagValue}>
              {state.checkedAt ? new Date(state.checkedAt).toLocaleString("zh-CN") : "尚未检查"}
            </dd>
          </div>
        </dl>

        {hasDiagnosticIssues && (
          <div className={s.diagErrorBox} role="region" aria-label="更新异常诊断">
            <div className={s.diagErrorHeader}>
              <div className={s.diagErrorSummary}>
                <SysFailIcon size={12} aria-hidden="true" />
                <span>{diagnosticSummary}</span>
              </div>
              <Button
                variant="outline"
                size="xs"
                tone="danger"
                aria-expanded={isDiagDetailOpen}
                trailingIcon={(
                  <CtrlChevronDownIcon
                    size={12}
                    className={isDiagDetailOpen ? s.chevronExpanded : s.chevronCollapsed}
                  />
                )}
                onClick={() => setDiagDetailOpen(!isDiagDetailOpen)}
              >
                {isDiagDetailOpen ? "收起诊断详情" : "展开诊断详情"}
              </Button>
            </div>
            <Collapsible open={isDiagDetailOpen} speed="fast">
              <div className={s.diagDetailBody}>
                <div className={s.diagDetailItem}>
                  <span className={s.diagDetailKey}>诊断码</span>
                  <span className={s.diagDetailVal}>{diagnosticCode}</span>
                </div>
                <div className={s.diagDetailItem}>
                  <span className={s.diagDetailKey}>尝试下载通道</span>
                  <span className={s.diagDetailVal}>{downloadChannelLabel}</span>
                </div>
                <div className={s.diagDetailItem}>
                  <span className={s.diagDetailKey}>详细说明</span>
                  <span className={s.diagDetailVal}>{diagnosticDetailText}</span>
                </div>
              </div>
            </Collapsible>
          </div>
        )}
      </section>
    </div>
  );
}
