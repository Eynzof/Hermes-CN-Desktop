import { useMemo, useState } from "react";
import { useAtomValue } from "jotai";
import { ExternalLink, RotateCcw } from "lucide-react";
import { LoadingIndicator, Popover, StatusDot } from "@hermes/shared-ui";
import { useStatus } from "@/hooks/use-status";
import { useModelInfo } from "@/hooks/use-config";
import { useSessions } from "@/hooks/use-sessions";
import { useAnalytics } from "@/hooks/use-analytics";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { dashboardPortFromUrl, dashboardUrlFromInputs } from "@/lib/dashboard-url";
import { openExternalUrl } from "@/lib/external-links";
import { isSessionRunning, mergeLiveRuntimeSessions } from "@/lib/session-activity";
import { formatTokens } from "@/lib/format";
import {
  gatewayRestartAntivirusHint,
  gatewayRestartButtonLabel,
  gatewayRestartTitle,
} from "@/lib/gateway-restart";
import { detectHostOS, runtime } from "@/lib/runtime";
import { buildSidebarVersionRows } from "./sidebar-version-tag";
import { SoftwareUpdateStatus } from "./software-update-status";
import s from "./gateway-status.module.css";

type GatewayRestart = ReturnType<typeof useGatewayRestartAction>;

function formatModelShort(model: string | null | undefined): string {
  if (!model) return "—";
  return model.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}

function formatContext(ctx: number | null | undefined): string {
  if (!ctx || ctx <= 0) return "—";
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(0)}M`;
  if (ctx >= 1_000) return `${(ctx / 1_000).toFixed(0)}k`;
  return `${ctx}`;
}

function connectionModeLabel(): string {
  if (runtime.isRemote()) return "远程 Hermes";
  if (runtime.isLocalConnection()) return "本机其他 Hermes";
  return "内置内核";
}

/** 网关连接信息：图标栏的状态点和弹出面板共用。 */
function useGatewayConnection() {
  const { data: status, isError } = useStatus();
  const { data: runtimeInfo } = useRuntimeInfo();
  const dashboardUrl = dashboardUrlFromInputs({
    healthUrl: status?.gateway_health_url,
    runtimeConfig: typeof window === "undefined" ? null : window.__HERMES_RUNTIME__,
    envOrigin: import.meta.env.VITE_HERMES_DASHBOARD_ORIGIN,
  });
  return {
    status,
    online: !!status && !isError,
    dashboardUrl,
    port: dashboardPortFromUrl(dashboardUrl),
    modeLabel: connectionModeLabel(),
    versionRows: buildSidebarVersionRows({ status, runtimeInfo, connectionMode: runtime.getConnectionMode() }),
  };
}

interface GatewayStatusDetailsProps {
  restart: GatewayRestart;
}

/** 弹出面板内容：原来底部状态栏的全部指标 + 重启网关。 */
export function GatewayStatusDetails({ restart }: GatewayStatusDetailsProps) {
  const { status, online, dashboardUrl, port, modeLabel, versionRows } = useGatewayConnection();
  const { data: modelInfo } = useModelInfo();
  const { data: sessions } = useSessions(20);
  const { data: analytics } = useAnalytics(1);
  const runtimeBySession = useAtomValue(chatRuntimeBySessionAtom);

  const runningCount = useMemo(() => {
    const merged = mergeLiveRuntimeSessions(sessions?.sessions ?? [], runtimeBySession);
    const localCount = merged.filter((sess) => isSessionRunning(sess, runtimeBySession)).length;
    if (sessions?.sessions) return localCount;
    return Math.max(localCount, status?.active_sessions ?? 0);
  }, [sessions, runtimeBySession, status?.active_sessions]);

  const recentErrors = sessions?.sessions.filter(
    (session) => session.ended_at != null && session.end_reason === "error",
  ).length;
  const attached = runtime.isAttached();
  const restartTitle = attached
    ? "外部 Hermes 的网关由它自己管理"
    : online || restart.phase !== "idle"
      ? gatewayRestartTitle(restart.phase, restart.message)
      : "连接状态未知，仍会尝试重启网关";
  const antivirusHint = restart.phase === "error" ? gatewayRestartAntivirusHint(detectHostOS()) : null;

  return (
    <div className={s.details}>
      <div className={s.head}>
        <StatusDot tone={online ? "success" : "danger"} />
        <span className={s.headLabel}>{modeLabel}</span>
        <span className={s.headValue}>{online ? `端口 ${port}` : "未连接"}</span>
        <button
          type="button"
          className={s.headLink}
          onClick={() => void openExternalUrl(dashboardUrl)}
          title={`打开 ${dashboardUrl}`}
          aria-label={`在浏览器打开 ${dashboardUrl}`}
        >
          <ExternalLink size={16} aria-hidden="true" />
        </button>
      </div>

      <dl className={s.rows}>
        <div className={s.row}>
          <dt>默认模型</dt>
          <dd>{formatModelShort(modelInfo?.model)}</dd>
        </div>
        <div className={s.row} title="当前模型的上下文窗口">
          <dt>上下文</dt>
          <dd>{formatContext(modelInfo?.effective_context_length ?? modelInfo?.auto_context_length)}</dd>
        </div>
        <div className={s.row} title={versionRows.kernel}>
          <dt>内核</dt>
          <dd>
            {versionRows.kernelLine.version} {versionRows.kernelLine.commit}
          </dd>
        </div>
        <div className={s.row} title={versionRows.ui}>
          <dt>界面</dt>
          <dd>
            {versionRows.uiLine.version} {versionRows.uiLine.commit}
          </dd>
        </div>
        <div className={s.row}>
          <dt>进行中</dt>
          <dd>{runningCount}</dd>
        </div>
        <div className={s.row} data-tone={recentErrors ? "warn" : undefined} title="最近 20 个对话中，以出错结束的数量">
          <dt>近 20 个对话出错</dt>
          <dd>{recentErrors ?? "—"}</dd>
        </div>
        <div className={s.row} title="最近 24 小时内新建对话的输入与输出 Token 总量">
          <dt>24 小时新对话 Token</dt>
          <dd>{formatTokens(analytics?.totals.total_tokens)}</dd>
        </div>
      </dl>

      <SoftwareUpdateStatus variant="row" />

      <button
        type="button"
        className={s.restartButton}
        data-state={restart.phase}
        onClick={() => void restart.restart()}
        disabled={restart.locked || attached}
        title={restartTitle}
        aria-busy={restart.busy}
      >
        {restart.busy ? <LoadingIndicator size="xs" /> : <RotateCcw size={16} aria-hidden="true" />}
        <span>{gatewayRestartButtonLabel(restart.phase)}</span>
      </button>
      <span className={s.srOnly} aria-live="polite">
        {restart.message ?? ""}
      </span>
      {restart.phase === "error" ? (
        <div className={s.error} role="alert">
          <strong>{restart.message ?? "网关重启失败"}</strong>
          {antivirusHint ? <span className={s.errorHint}>{antivirusHint}</span> : null}
          <button type="button" className={s.errorRetry} onClick={() => void restart.restart()}>
            <RotateCcw size={16} aria-hidden="true" />
            <span>重试</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 图标栏底部的网关状态点。悬停看端口和版本；点开是原来底部状态栏的全部指标和「重启网关」。
 * 重启状态放在这一层，面板收起再打开也不会丢。
 */
export function GatewayStatus() {
  const [open, setOpen] = useState(false);
  const restart = useGatewayRestartAction();
  const { online, port, modeLabel, versionRows } = useGatewayConnection();
  const failed = restart.phase === "error";
  const stateLabel = failed ? "重启失败" : restart.busy ? "正在重启" : online ? "运行中" : "未连接";
  const hint = `${modeLabel} · ${online ? `端口 ${port}` : "未连接"} · 内核 ${versionRows.kernelLine.version} · 界面 ${versionRows.uiLine.version}`;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={s.trigger}
          aria-label={`网关状态：${stateLabel}`}
          title={hint}
          data-state={open ? "open" : undefined}
        >
          {restart.busy ? (
            <LoadingIndicator size="xs" />
          ) : (
            <StatusDot tone={failed ? "warning" : online ? "success" : "danger"} />
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={s.popover} side="right" align="end" sideOffset={8} aria-label="运行状态">
          <GatewayStatusDetails restart={restart} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
