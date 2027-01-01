import { useNavigate } from "react-router-dom";
import { CtrlCloseIcon, ImRefreshIcon, NavGuideIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import {
  clearDemoNotice,
  exitDemoMode,
  isDemoEmbedMode,
  resetDemoMode,
  setDemoTourOpen,
  useDemoModeSnapshot,
} from "../flag";
import s from "./demo-mode-banner.module.css";

export function DemoModeBanner() {
  const snapshot = useDemoModeSnapshot();
  const navigate = useNavigate();

  if (!snapshot.active) return null;

  if (isDemoEmbedMode()) {
    return snapshot.notice ? (
      <div
        className={s.embedNotice}
        role="status"
        data-testid="demo-mode-notice"
      >
        <span className={s.noticeText}>{snapshot.notice.message}</span>
        <Button
          size="xs"
          variant="outline"
          className={s.embedNoticeDismiss}
          leadingIcon={<CtrlCloseIcon size={12} aria-hidden="true" />}
          onClick={clearDemoNotice}
          aria-label="关闭提示"
        >
          知道了
        </Button>
      </div>
    ) : null;
  }

  // runtime.isBackendReady() describes the simulated gateway during a demo.
  const showConfigureCta = window.__HERMES_RUNTIME__?.backendReady !== false
    && snapshot.entryContext?.hadConfiguredModel === false;

  const handleConfigureModel = () => {
    const target = snapshot.entryContext?.enteredFromGuide ? "/guide?step=2" : "/models";
    void exitDemoMode({ targetPath: target, navigate });
  };

  const handleReset = () => {
    void resetDemoMode({ navigate });
  };

  const handleExit = () => {
    void exitDemoMode({ navigate });
  };

  return (
    <div
      className={s.banner}
      role="region"
      aria-label="演示模式提示栏"
      data-testid="demo-mode-banner"
    >
      <div className={s.lead}>
        <span className={s.pill}>演示模式</span>
        <span className={s.copy}>
          数据仅在内存中模拟，不会修改你的真实配置或消耗模型额度
        </span>
      </div>

      <div className={s.actions}>
        <Button
          variant="outline"
          size="sm"
          active={snapshot.tourOpen}
          leadingIcon={<NavGuideIcon size={12} aria-hidden="true" />}
          data-testid="demo-banner-tour-btn"
          onClick={() => setDemoTourOpen(!snapshot.tourOpen)}
        >
          {snapshot.tourOpen ? "收起导览" : "导览"}
        </Button>

        <Button
          variant="outline"
          size="sm"
          leadingIcon={<ImRefreshIcon size={12} aria-hidden="true" />}
          data-testid="demo-banner-reset-btn"
          onClick={handleReset}
        >
          重置演示
        </Button>

        {showConfigureCta ? (
          <Button
            variant="outline"
            size="sm"
            data-testid="demo-banner-configure-btn"
            onClick={handleConfigureModel}
          >
            去配置模型
          </Button>
        ) : null}

        <Button
          variant="solid"
          tone="accent"
          size="sm"
          data-testid="demo-banner-exit-btn"
          onClick={handleExit}
        >
          退出演示
        </Button>
      </div>

      {snapshot.notice ? (
        <div className={s.noticeRow} role="status" data-testid="demo-mode-notice">
          <span className={s.noticeText}>{snapshot.notice.message}</span>
          <Button
            variant="outline"
            size="xs"
            leadingIcon={<CtrlCloseIcon size={12} aria-hidden="true" />}
            onClick={clearDemoNotice}
            aria-label="关闭提示"
          >
            知道了
          </Button>
        </div>
      ) : null}
    </div>
  );
}
