import { useQuery } from "@tanstack/react-query";
import {
  ImConnectIcon,
  ImNetworkIcon,
  ImRefreshIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { useNavigate } from "react-router-dom";
import { Button, IconButton, LoadingIndicator } from "@hermes/shared-ui";
import {
  externalConnectionFailureSummary,
  summarizeExternalConnectionHealth,
} from "@/lib/external-connection-health";
import { ExternalCoreLanguageBanner } from "@/components/core-language-reconciler";
import { runtime } from "@/lib/runtime";
import s from "./connection-target-notice.module.css";

export function ConnectionTargetNotice() {
  const navigate = useNavigate();
  const attached = runtime.isAttached();
  const remote = runtime.isRemote();
  const runtimeConfig = window.__HERMES_RUNTIME__;
  const target = runtimeConfig?.dashboardApiBaseUrl ?? runtimeConfig?.apiBaseUrl ?? "外部目标";
  const desktop = window.hermesDesktop;
  const canCheck = attached && Boolean(desktop?.getConnectionConfig && desktop?.testConnectionConfig);
  const health = useQuery({
    queryKey: ["external-connection-health", remote ? "remote" : "local", target],
    enabled: canCheck,
    retry: false,
    staleTime: 10_000,
    refetchInterval: 30_000,
    queryFn: async () => {
      if (!desktop?.getConnectionConfig || !desktop.testConnectionConfig) {
        throw new Error("当前版本的桌面端不支持检测外部连接");
      }
      const config = await desktop.getConnectionConfig();
      return desktop.testConnectionConfig({
        mode: remote ? "remote" : "local",
        localUrl: remote ? undefined : target,
        remoteUrl: remote ? target : undefined,
        remoteToken: remote && config.remoteAuthMode === "token"
          ? runtimeConfig?.sessionToken
          : undefined,
        remoteAuthMode: remote ? config.remoteAuthMode : undefined,
      });
    },
  });

  if (!attached) return null;

  const summary = health.data
    ? summarizeExternalConnectionHealth(health.data)
    : health.error
      ? externalConnectionFailureSummary(health.error)
      : null;
  const failed = summary?.ok === false;
  const iconTone = failed ? "error" : summary?.ok ? "success" : "info";

  return (
    <>
      <div
        className={s.notice}
        data-tone={failed ? "error" : "normal"}
        data-testid="connection-target-notice"
        role={failed ? "alert" : "status"}
      >
        <span className={s.icon} data-tone={iconTone} aria-hidden="true">
          {failed
            ? <SysWarnIcon size={16} />
            : remote
              ? <ImNetworkIcon size={16} />
              : <ImConnectIcon size={16} />}
        </span>
        <div className={s.copy}>
          <div className={s.heading}>
            <strong className={s.title}>
              {summary?.title ?? (health.isFetching ? "正在检查外部 Hermes Agent…" : remote ? "远程服务器上的 Hermes" : "本机其他 Hermes")}
            </strong>
            <span className={s.codePill} title={target}>
              <span className={s.codePillText}>{target}</span>
            </span>
          </div>
          {failed && <div className={s.detail}>{summary.detail}</div>}
        </div>
        <div className={s.actions}>
          {!failed && !health.isFetching && (
            <span className={s.hint}>此页的修改会作用于所连接的 Hermes</span>
          )}
          {failed && (
            <Button
              variant="outline"
              tone="danger"
              size="sm"
              onClick={() => navigate("/connection")}
            >
              检查连接设置
            </Button>
          )}
          {canCheck && (
            <IconButton
              variant="ghost"
              size="sm"
              onClick={() => void health.refetch()}
              disabled={health.isFetching}
              aria-label="重新检测外部 Hermes Agent"
              title="重新检测"
            >
              {health.isFetching
                ? <LoadingIndicator size="xs" />
                : <ImRefreshIcon size={12} aria-hidden="true" />}
            </IconButton>
          )}
        </div>
      </div>
      <ExternalCoreLanguageBanner />
    </>
  );
}
