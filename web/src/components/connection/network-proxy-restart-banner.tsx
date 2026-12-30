import { Alert, Button } from "@hermes/shared-ui";
import { describeProxyIpcError } from "./network-proxy-model";
import s from "./network-proxy-section.module.css";

export interface NetworkProxyRestartBannerProps {
  configCorrupt: boolean;
  desktopError: string | null;
  restartRequired: boolean;
  restartDismissed: boolean;
  canRevertToRunning: boolean;
  savedVersion?: number;
  gatewayVersion?: number | null;
  gatewayError?: string | null;
  busy: boolean;
  restarting: boolean;
  resetting: boolean;
  onRestartNow: () => void;
  onDismissRestart: () => void;
  onRevertToRunning: () => void;
  onResetToSystem: () => void;
  onEmergencyDirect: () => void;
}

export function NetworkProxyRestartBanner({
  configCorrupt,
  desktopError,
  restartRequired,
  restartDismissed,
  canRevertToRunning,
  savedVersion,
  gatewayVersion,
  gatewayError,
  busy,
  restarting,
  resetting,
  onRestartNow,
  onDismissRestart,
  onRevertToRunning,
  onResetToSystem,
  onEmergencyDirect,
}: NetworkProxyRestartBannerProps) {
  return (
    <>
      {configCorrupt ? (
        <Alert
          tone="danger"
          size="sm"
          title="本地代理配置文件异常"
          data-testid="proxy-corrupt-recovery"
          actions={
            <div className={s.bannerActions}>
              <Button
                type="button"
                variant="solid"
                tone="accent"
                size="sm"
                loading={resetting}
                disabled={busy}
                onClick={onResetToSystem}
              >
                恢复默认（跟随系统）
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={resetting}
                disabled={busy}
                onClick={onEmergencyDirect}
              >
                设为直连（应急恢复）
              </Button>
            </div>
          }
        >
          <p>
            {desktopError || "无法解析本地代理配置文件。"}
            本机控制通道始终直连，可直接点击下方按钮修复配置。
          </p>
        </Alert>
      ) : null}

      {restartRequired && !restartDismissed ? (
        <Alert
          tone="warning"
          size="sm"
          title="受管内核待重启生效"
          data-testid="proxy-restart-banner"
          actions={
            <div className={s.bannerActions}>
              <Button
                type="button"
                variant="solid"
                tone="accent"
                size="sm"
                loading={restarting}
                disabled={busy}
                onClick={onRestartNow}
              >
                立即重启内核生效
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={onDismissRestart}
              >
                稍后重启
              </Button>
              {canRevertToRunning ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={onRevertToRunning}
                >
                  撤回到当前内核配置
                </Button>
              ) : null}
            </div>
          }
        >
          <p>
            桌面端请求已按最新配置（v{savedVersion ?? "-"}）运行；当前运行中的受管内核仍在使用旧配置
            {typeof gatewayVersion === "number" ? `（v${gatewayVersion}）` : ""}
            。重启会短暂中断进行中的任务与共享档案。
          </p>
        </Alert>
      ) : null}

      {restartRequired && restartDismissed ? (
        <div className={s.compactReminder} data-testid="proxy-restart-reminder" role="status">
          <span>受管内核仍沿用旧版代理配置，桌面端已按新配置运行。</span>
          <div className={s.bannerActions}>
            <Button
              type="button"
              variant="outline"
              size="xs"
              loading={restarting}
              disabled={busy}
              onClick={onRestartNow}
            >
              立即重启内核
            </Button>
            {canRevertToRunning ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={onRevertToRunning}
              >
                撤回到当前内核配置
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {gatewayError ? (
        <Alert tone="warning" size="sm" data-testid="proxy-gateway-error">
          <p>{describeProxyIpcError(gatewayError)}</p>
        </Alert>
      ) : null}
    </>
  );
}
