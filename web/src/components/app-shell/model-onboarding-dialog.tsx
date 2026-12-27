import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  AiSkillsIcon,
  CtrlArrowRightIcon,
  ImGatewayIcon,
  SysKeyIcon,
  SysSuccessIcon,
  UiSlidersIcon,
} from "@hermes/icons";
import { Button, Dialog } from "@hermes/shared-ui";
import { useModelInfo } from "@/hooks/use-config";
import s from "./model-onboarding-dialog.module.css";

const DEFAULT_PROVIDER_HASH = "#provider-deepseek";
const DISMISS_KEY = "hermes:model-onboarding-dismissed";
const EXEMPT_PATH_PREFIXES = ["/models", "/connection", "/console"] as const;

export function hasConfiguredModel(
  modelInfo: { model?: string; provider?: string } | undefined,
): boolean {
  return Boolean(modelInfo?.model?.trim() && modelInfo?.provider?.trim());
}

interface ModelOnboardingVisibility {
  configured: boolean;
  dismissed: boolean;
  isError: boolean;
  isLoading: boolean;
  pathname: string;
}

export function shouldShowModelOnboarding({
  configured,
  dismissed,
  isError,
  isLoading,
  pathname,
}: ModelOnboardingVisibility): boolean {
  if (isLoading || isError || configured || dismissed) return false;
  return !EXEMPT_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function ModelOnboardingDialog() {
  const navigate = useNavigate();
  const location = useLocation();
  const { data: modelInfo, isLoading, isError } = useModelInfo();
  const [dismissed, setDismissed] = useState(() => (
    typeof window !== "undefined" && window.sessionStorage.getItem(DISMISS_KEY) === "1"
  ));
  const configured = hasConfiguredModel(modelInfo);

  useEffect(() => {
    if (!configured || typeof window === "undefined") return;
    window.sessionStorage.removeItem(DISMISS_KEY);
    setDismissed(false);
  }, [configured]);

  const visible = shouldShowModelOnboarding({
    configured,
    dismissed,
    isError,
    isLoading,
    pathname: location.pathname,
  });

  if (!visible) return null;

  const dismiss = () => {
    window.sessionStorage.setItem(DISMISS_KEY, "1");
    setDismissed(true);
  };

  const goModels = () => {
    navigate(`/models${DEFAULT_PROVIDER_HASH}`);
  };

  const goConnection = () => {
    navigate("/connection");
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content className={s.dialog}>
          <header className={s.header}>
            <span className={s.heroIcon} aria-hidden="true">
              <AiSkillsIcon size={28} />
            </span>
            <div>
              <p className={s.kicker}>首次使用</p>
              <Dialog.Title className={s.title}>开始使用 Hermes</Dialog.Title>
              <Dialog.Description className={s.description}>
                内置的 Hermes 已经就绪。配好一个模型就能开始对话，也可以先随便看看，
                稍后再设置。
              </Dialog.Description>
            </div>
          </header>

          <section className={s.modelPath} aria-labelledby="model-path-title">
            <div className={s.modelPathHeader}>
              <span className={s.pathIcon} aria-hidden="true">
                <SysKeyIcon size={20} />
              </span>
              <div>
                <h3 id="model-path-title">先配置模型</h3>
                <p>选好服务商、填入 API Key，会自动推荐合适的模型。</p>
              </div>
              <span className={s.recommended}>推荐</span>
            </div>

            <div className={s.steps} aria-label="模型配置步骤">
              <span><SysKeyIcon size={16} /> 选择服务商</span>
              <span><UiSlidersIcon size={16} /> 填写 API Key</span>
              <span><SysSuccessIcon size={16} /> 验证并启用</span>
            </div>

            <Button
              className={s.configureButton}
              variant="solid"
              tone="accent"
              size="lg"
              trailingIcon={<CtrlArrowRightIcon size={16} />}
              onClick={goModels}
              autoFocus
            >
              配置模型
            </Button>
          </section>

          <aside className={s.ownKernel}>
            <span className={s.kernelIcon} aria-hidden="true">
              <ImGatewayIcon size={20} />
            </span>
            <div>
              <span className={s.advancedLabel}>高级选项</span>
              <strong>已经有自己的 Hermes？</strong>
              <p>可以连接本机上的其他 Hermes，或部署在服务器上的 Hermes。</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              trailingIcon={<CtrlArrowRightIcon size={12} />}
              onClick={goConnection}
            >
              连接已有的 Hermes
            </Button>
          </aside>

          <footer className={s.footer}>
            <span>这些设置之后都能在“模型”和“连接”页面修改。</span>
            <Button variant="ghost" size="sm" onClick={dismiss}>
              先随便看看
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
