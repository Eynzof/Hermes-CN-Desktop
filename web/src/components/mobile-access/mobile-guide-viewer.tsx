import { useRef, useState } from "react";
import {
  ChatExpandIcon,
  CtrlChevronLeftIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
  ImMobileIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { Alert, Badge, Button, Dialog } from "@hermes/shared-ui";
import {
  MOBILE_GUIDE_STEPS,
  OFFICIAL_MOBILE_APP_INFO,
  type MobileGuideStep,
} from "./mobile-guide-steps";
import s from "./mobile-access.module.css";

export interface MobileGuideViewerProps {
  liveUrl: string | null;
  onOpenWebappFallback: () => void;
}

export function MobileGuideViewer({ liveUrl, onOpenWebappFallback }: MobileGuideViewerProps) {
  const [zoomIndex, setZoomIndex] = useState<number | null>(null);
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);
  const activeStep: MobileGuideStep | null =
    zoomIndex !== null ? (MOBILE_GUIDE_STEPS[zoomIndex] ?? null) : null;

  const openZoom = (index: number, triggerEl: HTMLButtonElement | null) => {
    lastTriggerRef.current = triggerEl;
    setZoomIndex(index);
  };

  const moveZoom = (delta: number) => {
    setZoomIndex((current) => {
      if (current === null) return null;
      const next = current + delta;
      if (next < 0) return MOBILE_GUIDE_STEPS.length - 1;
      if (next >= MOBILE_GUIDE_STEPS.length) return 0;
      return next;
    });
  };

  return (
    <section className={s.card} aria-labelledby="mobile-guide-heading" data-testid="mobile-guide-section">
      <div className={s.cardHeader}>
        <div className={s.cardTitleGroup}>
          <h3 id="mobile-guide-heading" className={s.cardTitle}>
            <ImMobileIcon size={16} aria-hidden="true" />
            官方手机 App 中文图文连接教程
          </h3>
          <p className={s.cardSub}>
            以下 4 张界面截图均取自官方 {OFFICIAL_MOBILE_APP_INFO.appName} 实机，点击任意截图可放大查看中英文按钮对照。
          </p>
        </div>
        <Badge tone="info" size="md">
          4 步图文教程
        </Badge>
      </div>

      <div className={s.downloadBanner} data-testid="mobile-app-download-guidance">
        <div className={s.downloadCell}>
          <span className={s.downloadHeading}>
            官方应用：{OFFICIAL_MOBILE_APP_INFO.appName} by {OFFICIAL_MOBILE_APP_INFO.publisher}
          </span>
          <p className={s.metaText}>{OFFICIAL_MOBILE_APP_INFO.iosStoreNote}</p>
          <p className={s.metaText}>
            Android 可在 Google Play 搜索安装（包名{" "}
            <code className={s.inlineCode}>{OFFICIAL_MOBILE_APP_INFO.androidPackage}</code>）。
          </p>
        </div>
        <div className={s.downloadCell}>
          <span className={s.downloadHeading}>语言与大陆使用建议</span>
          <p className={s.metaText}>{OFFICIAL_MOBILE_APP_INFO.languageNote}</p>
          <p className={s.metaText}>{OFFICIAL_MOBILE_APP_INFO.mainlandFallbackNote}</p>
          <div className={s.actions}>
            <Button variant="outline" size="sm" onClick={onOpenWebappFallback}>
              {liveUrl ? "在手机浏览器打开中文网页版" : "先配置中文网页版地址"}
            </Button>
          </div>
        </div>
      </div>

      <Alert tone="info" size="sm">
        连接地址说明：请填写电脑端「远程网页访问」核验通过的完整地址，优先使用受信任的 HTTPS 地址（如 Tailscale Serve 或自有反向代理）。不要填写本机回环地址 127.0.0.1，也不要把模型 API Key 填进密码栏。
      </Alert>

      <div className={s.stepsGrid}>
        {MOBILE_GUIDE_STEPS.map((step, index) => (
          <article
            key={step.id}
            className={s.stepCard}
            data-testid={`mobile-guide-step-${step.stepNumber}`}
          >
            <div className={s.stepHeader}>
              <div className={s.stepHeading}>
                <span className={s.stepIndex} aria-hidden="true">
                  {step.stepNumber}
                </span>
                <h4 className={s.stepTitle}>{step.title}</h4>
              </div>
              <Button
                variant="plain"
                size="xs"
                leadingIcon={<ChatExpandIcon size={12} aria-hidden="true" />}
                onClick={(event) => openZoom(index, event.currentTarget)}
                aria-label={`放大查看步骤 ${step.stepNumber}：${step.title}`}
              >
                放大看图
              </Button>
            </div>

            <div className={s.stepBody}>
              <button
                type="button"
                className={s.phoneThumbButton}
                onClick={(event) => openZoom(index, event.currentTarget)}
                aria-label={`点击放大步骤 ${step.stepNumber} 截图：${step.title}`}
              >
                <img
                  className={s.phoneThumbImg}
                  src={step.imageSrc}
                  alt={step.imageAlt}
                  loading="lazy"
                />
              </button>

              <div className={s.stepDetails}>
                <p className={s.metaText}>{step.summary}</p>
                <ul className={s.calloutList} aria-label={`步骤 ${step.stepNumber} 英文界面对照`}>
                  {step.callouts.map((callout) => (
                    <li key={callout.enLabel} className={s.calloutItem}>
                      <span className={s.calloutEn}>{callout.enLabel}</span>
                      <span className={s.calloutZh}>{callout.zhHint}</span>
                    </li>
                  ))}
                </ul>
                {step.caution ? (
                  <div className={s.cautionBox}>
                    <SysWarnIcon size={16} className={s.cautionIcon} aria-hidden="true" />
                    <span>{step.caution}</span>
                  </div>
                ) : null}
              </div>
            </div>
          </article>
        ))}
      </div>

      <Dialog.Root
        open={activeStep !== null}
        onOpenChange={(open) => {
          if (!open) setZoomIndex(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content
            className={s.lightboxContent}
            data-testid="mobile-guide-zoom-dialog"
            onCloseAutoFocus={(event) => {
              const trigger = lastTriggerRef.current;
              if (trigger && trigger.isConnected) {
                event.preventDefault();
                trigger.focus();
              }
            }}
          >
            {activeStep ? (
              <>
                <Dialog.Header>
                  <Dialog.Title>
                    步骤 {activeStep.stepNumber} / {MOBILE_GUIDE_STEPS.length} · {activeStep.title}
                  </Dialog.Title>
                  <Dialog.Close asChild>
                    <Button variant="plain" size="xs" aria-label="关闭大图预览">
                      <CtrlCloseIcon size={16} aria-hidden="true" />
                    </Button>
                  </Dialog.Close>
                </Dialog.Header>
                <Dialog.Body>
                  <div className={s.lightboxBody}>
                    <div className={s.lightboxPhoneFrame}>
                      <img
                        className={s.lightboxImg}
                        src={activeStep.imageSrc}
                        alt={activeStep.imageAlt}
                      />
                    </div>
                    <div className={s.lightboxMeta}>
                      <Dialog.Description className={s.metaText}>
                        {activeStep.summary}
                      </Dialog.Description>
                      <ul className={s.calloutList}>
                        {activeStep.callouts.map((callout) => (
                          <li key={callout.enLabel} className={s.calloutItem}>
                            <span className={s.calloutEn}>{callout.enLabel}</span>
                            <span className={s.calloutZh}>{callout.zhHint}</span>
                          </li>
                        ))}
                      </ul>
                      {activeStep.caution ? (
                        <div className={s.cautionBox}>
                          <SysWarnIcon size={16} className={s.cautionIcon} aria-hidden="true" />
                          <span>{activeStep.caution}</span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </Dialog.Body>
                <Dialog.Footer>
                  <Button
                    variant="outline"
                    size="sm"
                    leadingIcon={<CtrlChevronLeftIcon size={16} aria-hidden="true" />}
                    onClick={() => moveZoom(-1)}
                  >
                    上一步
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    trailingIcon={<CtrlChevronRightIcon size={16} aria-hidden="true" />}
                    onClick={() => moveZoom(1)}
                  >
                    下一步
                  </Button>
                  <Dialog.Close asChild>
                    <Button variant="solid" tone="accent" size="sm">
                      关闭
                    </Button>
                  </Dialog.Close>
                </Dialog.Footer>
              </>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
