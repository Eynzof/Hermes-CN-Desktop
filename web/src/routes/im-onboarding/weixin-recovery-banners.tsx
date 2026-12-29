import { SysFailIcon } from "@hermes/icons";
import type {
  WeixinEnableRetryState,
  WeixinHomeClearRecovery,
} from "@/lib/weixin-onboarding-replacement";
import s from "../im-onboarding.module.css";

export function WeixinRecoveryBanners({
  pauseError,
  homeClearRecovery,
  enableError,
  busy,
  onRetryClearHome,
  onRetryEnable,
}: {
  pauseError: string | null;
  homeClearRecovery: WeixinHomeClearRecovery | null;
  enableError: WeixinEnableRetryState | null;
  busy: boolean;
  onRetryClearHome: () => void;
  onRetryEnable: () => void;
}) {
  const isRestoreError = enableError?.kind === "restore";
  return (
    <>
      {pauseError ? (
        <div className={s.errorBox} role="alert" data-testid="weixin-pause-error">
          <SysFailIcon size={16} />
          <span>{pauseError}</span>
        </div>
      ) : null}
      {homeClearRecovery ? (
        <div className={s.errorBox} role="alert" data-testid="weixin-home-clear-error">
          <SysFailIcon size={16} />
          <span>{homeClearRecovery.message}</span>
          <button
            className={s.inlineBtn}
            type="button"
            onClick={onRetryClearHome}
            disabled={busy}
          >
            重试清空旧 Home 并启用
          </button>
        </div>
      ) : null}
      {enableError ? (
        <div
          className={s.errorBox}
          role="alert"
          data-testid={isRestoreError ? "weixin-restore-enable-error" : "weixin-enable-error"}
        >
          <SysFailIcon size={16} />
          <span>
            {isRestoreError
              ? `新微信凭据保存失败，原机器人与 Home 频道未改动，但恢复原机器人启用状态失败：${enableError.message}`
              : `微信凭据已保存，但重新启用平台失败：${enableError.message}`}
          </span>
          <button
            className={s.inlineBtn}
            type="button"
            onClick={onRetryEnable}
            disabled={busy}
          >
            {isRestoreError ? "重试恢复启用" : "重试启用"}
          </button>
        </div>
      ) : null}
    </>
  );
}
