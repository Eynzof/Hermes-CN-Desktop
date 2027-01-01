import type { ReactNode } from "react";
import {
  ImPlatformIcon,
  ImQrScanIcon,
  ImRefreshIcon,
  SysFailIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type {
  MessagingPlatformInfo,
  MessagingPlatformTestResponse,
  StatusResponse,
} from "@hermes/protocol";
import {
  IM_PLATFORM_LABELS,
  platformStateLabel,
  type ImDiagnosticIssue,
  type ImOnboardingPlatform,
} from "@/lib/im-onboarding-diagnostics";
import { runtime } from "@/lib/runtime";
import s from "../im-onboarding.module.css";
import { textFromError, type GatewayStartControl } from "./shared";

export interface ImHeroBandProps {
  platform: ImOnboardingPlatform;
  connectedView: boolean;
  /** Short human-readable subtitle (setup guidance or connected identity summary). */
  subtitle: string;
  /** Setup state 2-step labels, e.g. ["扫码绑定", "发布权限并启用"]. */
  setupSteps?: readonly [string, string];
  setupActiveStep?: 1 | 2;
  /** Live platform info (localized). */
  platformInfo?: MessagingPlatformInfo | null;
  statusData?: StatusResponse;
  hasSavedCredentials: boolean;
  /** Problem detected for this platform (e.g. wecom_kicked, qq 4014, dingtalk auth failed). */
  problem?: ImDiagnosticIssue | null;
  /** Latest connection test response / error. */
  testResult?: MessagingPlatformTestResponse | null;
  testError?: unknown;
  testPending?: boolean;
  onTest?: () => void;
  /** Connected view re-scan drawer toggle. */
  rescanOpen?: boolean;
  onOpenRescan?: () => void;
  onToggleRescan?: () => void;
  rescanDisabled?: boolean;
  /** Optional secondary action in connected view (e.g. Telegram credential edit toggle). */
  secondaryAction?: ReactNode;
  /** Gateway start control for stopped gateway repair banner. */
  gatewayStart?: GatewayStartControl;
  /** True when credentials were saved but gateway restart failed (do not claim connected). */
  notStarted?: boolean;
  /** Optional extra notice (e.g. Weixin login expiry warning). */
  extraBanner?: ReactNode;
}

type PillTone = "ok" | "warn" | "error" | "idle";

function resolveStatusPill(input: {
  connectedView: boolean;
  platformInfo?: MessagingPlatformInfo | null;
  statusData?: StatusResponse;
  hasSavedCredentials: boolean;
  problem?: ImDiagnosticIssue | null;
  notStarted?: boolean;
}): { label: string; tone: PillTone } {
  const { connectedView, platformInfo, statusData, hasSavedCredentials, problem, notStarted } = input;
  if (!connectedView) {
    if (platformInfo?.enabled === false && hasSavedCredentials) {
      return { label: "已停用", tone: "warn" };
    }
    return { label: "未接入", tone: "idle" };
  }

  if (notStarted) {
    return { label: "需要重启网关", tone: "warn" };
  }

  if (problem?.level === "error") {
    return { label: "需要处理", tone: "error" };
  }

  const state = platformInfo?.state ?? null;
  if (statusData && !statusData.gateway_running) {
    return { label: "网关未运行", tone: "warn" };
  }
  if (state === "gateway_stopped") {
    return { label: platformStateLabel(state), tone: "warn" };
  }
  if (state === "connected") {
    return { label: "已连接", tone: "ok" };
  }
  if (state === "connecting" || state === "starting" || state === "retrying") {
    return { label: platformStateLabel(state), tone: "warn" };
  }
  if (state === "pending_restart") {
    return { label: "等待重启", tone: "warn" };
  }
  if (state === "fatal" || state === "error" || state === "startup_failed") {
    return { label: platformStateLabel(state), tone: "error" };
  }
  if (state === "disconnected") {
    return { label: platformStateLabel(state), tone: "warn" };
  }
  if (state === "disabled") {
    return { label: "未启用", tone: "warn" };
  }
  return { label: hasSavedCredentials ? "已配置" : "待连接", tone: "ok" };
}

export function ImHeroBand({
  platform,
  connectedView,
  subtitle,
  setupSteps = ["扫码绑定", "试发消息"],
  setupActiveStep = 1,
  platformInfo,
  statusData,
  hasSavedCredentials,
  problem,
  testResult,
  testError,
  testPending = false,
  onTest,
  rescanOpen = false,
  onOpenRescan,
  onToggleRescan,
  rescanDisabled = false,
  secondaryAction,
  gatewayStart,
  notStarted = false,
  extraBanner,
}: ImHeroBandProps) {
  const isRemote = runtime.isRemote();
  const label = IM_PLATFORM_LABELS[platform];
  const pill = resolveStatusPill({
    connectedView,
    platformInfo,
    statusData,
    hasSavedCredentials,
    problem,
    notStarted,
  });
  const testMessage = testResult?.message ?? textFromError(testError);
  const rawTestPosture = (testResult as { auth_posture?: unknown } | null | undefined)?.auth_posture;
  const testDenyAll =
    Boolean(testResult?.ok) &&
    typeof rawTestPosture === "string" &&
    rawTestPosture.trim().toLowerCase() === "deny_all";
  const testBannerTone = testResult?.ok && !testDenyAll ? "ok" : "warn";
  const gatewayStopped =
    platformInfo?.state === "gateway_stopped" ||
    (Boolean(statusData) && !statusData?.gateway_running);
  const showGatewayStoppedBanner =
    !isRemote &&
    Boolean(gatewayStart) &&
    gatewayStopped &&
    hasSavedCredentials;

  return (
    <div className={s.heroStack}>
      <section className={s.heroBand} aria-label={`${label}状态概览`} data-tour="im-hero-status">
        <div className={s.heroLeft}>
          <span className={s.heroIconBox} aria-hidden="true">
            <ImPlatformIcon platform={platform} size={24} />
          </span>
          <div className={s.heroCopy}>
            <div className={s.heroTitleRow}>
              <h1 className={s.heroTitle}>{label}</h1>
              <span className={s.statusPill} data-tone={pill.tone}>
                <span className={s.statusDot} data-tone={pill.tone} aria-hidden="true" />
                <span>{pill.label}</span>
              </span>
              {isRemote ? (
                <span className={s.statusPill} data-tone="idle">
                  远程模式 · 只读
                </span>
              ) : null}
            </div>
            <p className={s.heroMeta}>{subtitle}</p>
          </div>
        </div>

        <div className={s.heroRight}>
          {connectedView ? (
            <>
              {onTest ? (
                <button
                  type="button"
                  className={s.btn}
                  data-testid="im-test-connection-btn"
                  onClick={onTest}
                  disabled={testPending}
                >
                  <ImRefreshIcon size={12} aria-hidden="true" />
                  <span>{testPending ? "检测中…" : "测试连接"}</span>
                </button>
              ) : null}
              {onToggleRescan ? (
                <button
                  type="button"
                  className={rescanOpen ? `${s.btn} ${s.btnActive}` : s.btn}
                  onClick={onToggleRescan}
                  disabled={isRemote || rescanDisabled}
                  aria-expanded={rescanOpen}
                >
                  <ImQrScanIcon size={12} aria-hidden="true" />
                  <span>{rescanOpen ? "收起扫码" : "重新扫码"}</span>
                </button>
              ) : null}
              {secondaryAction}
            </>
          ) : (
            <div className={s.miniSteps} aria-label="接入步骤">
              <span className={s.miniStep} data-active={setupActiveStep === 1 ? "true" : undefined}>
                <span className={s.miniStepNum}>1</span>
                <span>{setupSteps[0]}</span>
              </span>
              <span className={s.miniStepArrow} aria-hidden="true">→</span>
              <span className={s.miniStep} data-active={setupActiveStep === 2 ? "true" : undefined}>
                <span className={s.miniStepNum}>2</span>
                <span>{setupSteps[1]}</span>
              </span>
            </div>
          )}
        </div>
      </section>

      {isRemote ? (
        <div className={s.errorBox} role="alert" data-testid="im-remote-mode-banner">
          <SysFailIcon size={16} aria-hidden="true" />
          <div>
            <b>当前连接的是远程 Hermes，本页不会修改远程服务器</b>
            <span>
              消息接入向导仅管理本机配置。如需为远程主机配置消息平台，请在远程服务器操作，或在「连接」中切回本机内置内核。
            </span>
          </div>
        </div>
      ) : null}

      {statusData?.gateway_channel_notice ? (
        <div className={s.actionFeedback} data-tone="info" role="status">
          <div>
            <b>网关提示</b>
            <span>{statusData.gateway_channel_notice}</span>
          </div>
        </div>
      ) : null}

      {showGatewayStoppedBanner && gatewayStart ? (
        <div className={s.repairBanner} data-tone="warn" role="group" aria-label="启动网关">
          <div className={s.repairCopy}>
            <b>消息网关当前未运行</b>
            <span>
              网关没有运行，消息收不到。用已保存的设置启动即可，不用重新扫码。
              {gatewayStart.message ? ` ${gatewayStart.message}` : ""}
            </span>
          </div>
          <button
            type="button"
            className={`${s.btn} ${s.primary}`}
            onClick={gatewayStart.onStart}
            disabled={gatewayStart.busy}
            aria-busy={gatewayStart.busy}
          >
            <ImRefreshIcon size={12} aria-hidden="true" />
            <span>{gatewayStart.busy ? "正在启动网关…" : "启动网关"}</span>
          </button>
        </div>
      ) : null}

      {problem ? (
        <div
          className={s.repairBanner}
          data-tone={problem.level === "error" ? "error" : "warn"}
          role={problem.level === "error" ? "alert" : "status"}
        >
          <div className={s.repairCopy}>
            <b>{problem.title}</b>
            <span>
              {problem.detail}
              {problem.nextStep}
            </span>
          </div>
          <div className={s.repairActions}>
            {connectedView && (onOpenRescan || onToggleRescan) && !isRemote ? (
              <button
                type="button"
                className={`${s.btn} ${s.primary}`}
                onClick={() => {
                  if (onOpenRescan) {
                    onOpenRescan();
                  } else if (!rescanOpen) {
                    onToggleRescan?.();
                  }
                }}
                disabled={rescanDisabled}
              >
                <ImQrScanIcon size={12} aria-hidden="true" />
                <span>立即重新扫码</span>
              </button>
            ) : null}
            {gatewayStart && !isRemote ? (
              <button
                type="button"
                className={s.btn}
                onClick={gatewayStart.onStart}
                disabled={gatewayStart.busy}
              >
                <ImRefreshIcon size={12} aria-hidden="true" />
                <span>{gatewayStart.busy ? "重启中…" : "重启网关"}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {extraBanner}

      {testMessage ? (
        <div
          className={s.testBanner}
          data-tone={testBannerTone}
          role="status"
        >
          {testResult?.ok && !testDenyAll ? (
            <SysSuccessIcon size={16} aria-hidden="true" />
          ) : testDenyAll ? (
            <SysWarnIcon size={16} aria-hidden="true" />
          ) : (
            <SysFailIcon size={16} aria-hidden="true" />
          )}
          <span>{testMessage}</span>
        </div>
      ) : null}
    </div>
  );
}
