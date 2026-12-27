import { Fragment } from "react";
import { CtrlArrowRightIcon, CtrlCheckIcon } from "@hermes/icons";
import { HermesLogoMark } from "@/components/brand/hermes-logo-mark";
import type { OnboardingStep } from "@/lib/onboarding-state";
import s from "./onboarding.module.css";

const STEPS: ReadonlyArray<{ step: OnboardingStep; label: string }> = [
  { step: 1, label: "认识 Hermes" },
  { step: 2, label: "接通模型" },
  { step: 3, label: "速览用法" },
];

export interface OnboardingHeaderProps {
  currentStep: OnboardingStep;
  replay: boolean;
  busy?: boolean;
  onSelectStep: (step: OnboardingStep) => void;
  onSkip: () => void;
}

export function OnboardingHeader({
  currentStep,
  replay,
  busy = false,
  onSelectStep,
  onSkip,
}: OnboardingHeaderProps) {
  const skipLabel = replay
    ? "返回工作台"
    : currentStep === 1
      ? "跳过，先逛逛"
      : currentStep === 2
        ? "先跳过逛逛"
        : "跳过速览";

  return (
    <header className={s.topBar} data-testid="onboarding-header">
      <div className={s.brand}>
        <HermesLogoMark className={s.brandLogo} size={24} title="Hermes Agent 品牌 Logo" />
        <span className={s.brandName}>Hermes Agent</span>
        <span className={s.brandDivider} aria-hidden="true" />
        <span className={s.brandSub}>中文社区版 · hermesagent.org.cn</span>
      </div>

      <nav className={s.stepper} aria-label="新手引导步骤">
        {STEPS.map(({ step, label }, index) => {
          const isCurrent = step === currentStep;
          const isCompleted = step < currentStep;
          const clickable = replay || isCompleted;

          return (
            <Fragment key={step}>
              {index > 0 && <span className={s.stepLine} aria-hidden="true" />}
              <button
                type="button"
                className={s.stepItem}
                data-state={isCurrent ? "active" : isCompleted ? "done" : "upcoming"}
                aria-current={isCurrent ? "step" : undefined}
                disabled={busy || (!clickable && !isCurrent)}
                onClick={() => {
                  if (clickable) onSelectStep(step);
                }}
              >
                <span className={s.stepNum} aria-hidden="true">
                  {isCompleted ? <CtrlCheckIcon size={12} /> : step}
                </span>
                <span>{label}</span>
              </button>
            </Fragment>
          );
        })}
      </nav>

      <div className={s.topBarRight}>
        <button
          type="button"
          className={s.skipBtn}
          disabled={busy}
          onClick={onSkip}
        >
          <span>{skipLabel}</span>
          {(replay || currentStep === 1) && <CtrlArrowRightIcon size={12} aria-hidden="true" />}
        </button>
      </div>
    </header>
  );
}
