import { useMemo, useRef, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import {
  AiReasoningIcon,
  CtrlArrowRightIcon,
  CtrlChevronDownIcon,
  DocTreeIcon,
  ModelBrandIcon,
} from "@hermes/icons";
import type { MoaPresetConfig, ModelOptionsResult } from "@hermes/protocol";
import { formatMoaPresetReasoningSummary, isMoaProvider } from "@/lib/moa-display";
import {
  DEFAULT_REASONING_EFFORT,
  REASONING_EFFORTS,
  REASONING_EFFORT_LABELS,
  REASONING_EFFORT_SHORT_LABELS,
  type ReasoningEffort,
} from "@/lib/reasoning-effort";
import type {
  ComposerModelPickerProps,
  ComposerModelSelection,
  ComposerReasoningPickerProps,
} from "./composer-types";
import s from "./goose-composer-reasoning.module.css";

export interface ReasoningSupportState {
  supported: boolean;
  reason?: string;
  isMoa?: boolean;
}

export function reasoningEffortHint(value: ReasoningEffort | null): string {
  if (value === "none") return REASONING_EFFORT_SHORT_LABELS.none;
  if (value) return REASONING_EFFORT_SHORT_LABELS[value];
  return `默认·${REASONING_EFFORT_SHORT_LABELS[DEFAULT_REASONING_EFFORT]}`;
}

export function reasoningEffortTitle(value: ReasoningEffort | null): string {
  return value
    ? `思考强度：${REASONING_EFFORT_LABELS[value]}`
    : `思考强度：默认（${REASONING_EFFORT_LABELS[DEFAULT_REASONING_EFFORT]}）`;
}

/**
 * 判断当前会话模型是否支持思考深度调节。
 * - 若调用方显式给出 `reasoningPicker.supported`，优先采信；
 * - 若 Core 下发的 `provider.capabilities[model]` 明确标明不支持推理且不可控，判定为不支持；
 * - 本地/自定义模型或尚未加载元数据时保持可用，不阻塞思考强度切换。
 */
export function resolveModelReasoningSupport(
  selected: ComposerModelSelection | null | undefined,
  options: ModelOptionsResult | null | undefined,
  sessionModelStatus?: ComposerModelPickerProps["sessionModelStatus"],
  reasoningPicker?: ComposerReasoningPickerProps,
): ReasoningSupportState {
  if (!reasoningPicker) return { supported: false };
  const activeModel = selected?.model ?? options?.model;
  const activeProvider = selected ? selected.provider : options?.provider;
  // MoA 参考模型禁止继承会话级 reasoning_effort，深度在各预设槽位独立配置。
  if (!sessionModelStatus && isMoaProvider(activeProvider)) {
    return {
      supported: false,
      isMoa: true,
      reason: "MoA 参考模型不继承会话级思考深度，请在 MoA 预设中为各槽位独立配置",
    };
  }

  if (reasoningPicker.supported === false) {
    return {
      supported: false,
      reason: reasoningPicker.disabledReason || "当前模型不支持思考深度调节",
    };
  }
  if (reasoningPicker.supported === true || sessionModelStatus) {
    return { supported: true };
  }

  if (!activeModel || !options?.providers?.length) {
    return { supported: true };
  }

  const provider = activeProvider
    ? options.providers.find((item) => item.slug === activeProvider)
    : options.providers.find((item) => item.models?.includes(activeModel));
  const meta = provider?.capabilities?.[activeModel];
  if (!meta) return { supported: true };

  if (
    meta.supports_reasoning_control === true ||
    meta.supports_reasoning === true ||
    meta.reasoning === true
  ) {
    return { supported: true };
  }

  if (meta.supports_reasoning === false || meta.reasoning === false) {
    return {
      supported: false,
      reason: reasoningPicker.disabledReason || "当前模型不支持思考深度调节",
    };
  }

  return { supported: true };
}

export function modelButtonAccessibleMeta(
  modelText: string,
  reasoningTitle?: string,
): { ariaLabel: string; title: string } {
  if (!reasoningTitle) {
    return {
      ariaLabel: `模型：${modelText}`,
      title: modelText,
    };
  }
  return {
    ariaLabel: `模型：${modelText}，${reasoningTitle}`,
    title: `${modelText} · ${reasoningTitle}`,
  };
}

interface ComposerModelButtonProps {
  className: string;
  iconClassName: string;
  modelNameClassName: string;
  modelPicker: ComposerModelPickerProps;
  visibleModelOptions: ModelOptionsResult | null;
  modelText: string;
  modelOpen: boolean;
  disabled: boolean;
  onToggle: () => void;
  reasoningPicker?: ComposerReasoningPickerProps;
}

export function ComposerModelButton({
  className,
  iconClassName,
  modelNameClassName,
  modelPicker,
  visibleModelOptions,
  modelText,
  modelOpen,
  disabled,
  onToggle,
  reasoningPicker,
}: ComposerModelButtonProps) {
  const sessionModelStatus = modelPicker.sessionModelStatus;
  const activeModel = sessionModelStatus
    ? undefined
    : (modelPicker.selected?.model ?? visibleModelOptions?.model);
  const activeProvider = sessionModelStatus
    ? undefined
    : (modelPicker.selected ? modelPicker.selected.provider : visibleModelOptions?.provider);
  const isMoa = !sessionModelStatus && isMoaProvider(activeProvider);

  const support = useMemo(
    () => resolveModelReasoningSupport(modelPicker.selected, visibleModelOptions, sessionModelStatus, reasoningPicker),
    [modelPicker.selected, visibleModelOptions, sessionModelStatus, reasoningPicker],
  );
  const showReasoning = Boolean(reasoningPicker && support.supported);
  const reasoningHint = showReasoning ? reasoningEffortHint(reasoningPicker!.value) : "";
  const reasoningTitle = showReasoning ? reasoningEffortTitle(reasoningPicker!.value) : undefined;
  const reasoningActive = Boolean(showReasoning && reasoningPicker!.value !== null && reasoningPicker!.value !== "none");
  const accessible = modelButtonAccessibleMeta(modelText, reasoningTitle);

  return (
    <button
      className={className}
      type="button"
      data-role="model-picker"
      onClick={onToggle}
      disabled={disabled}
      data-active={modelOpen ? "true" : undefined}
      data-has-model={activeModel ? "true" : undefined}
      data-moa={isMoa ? "true" : undefined}
      title={accessible.title}
      aria-label={accessible.ariaLabel}
      aria-haspopup="dialog"
      aria-expanded={modelOpen}
    >
      {isMoa ? (
        <DocTreeIcon
          size={12}
          className={s.modelBrandIcon}
          data-moa-icon="true"
          aria-hidden="true"
        />
      ) : (
        <ModelBrandIcon
          model={activeModel}
          provider={activeProvider}
          size={12}
          className={s.modelBrandIcon}
          aria-hidden="true"
        />
      )}
      <span className={`${modelNameClassName} ${activeModel ? s.modelNameActive : ""}`}>{modelText}</span>
      {showReasoning ? (
        <>
          <span className={s.modelSeparator} aria-hidden="true">·</span>
          <span
            className={s.modelReasoning}
            data-active={reasoningActive ? "true" : undefined}
            title={reasoningTitle}
          >
            {reasoningHint}
          </span>
        </>
      ) : null}
      <CtrlChevronDownIcon className={s.modelChevron} aria-hidden="true" />
    </button>
  );
}

interface ModelPickerReasoningBarProps {
  reasoningPicker: ComposerReasoningPickerProps;
  support: ReasoningSupportState;
  switchingModel?: boolean;
  moaPreset?: MoaPresetConfig;
  onOpenMoaSettings?: () => void;
}

export function ModelPickerReasoningBar({
  reasoningPicker,
  support,
  switchingModel = false,
  moaPreset,
  onOpenMoaSettings,
}: ModelPickerReasoningBarProps) {
  const groupRef = useRef<HTMLDivElement>(null);
  const { value, onSelect, disabled, disabledReason } = reasoningPicker;

  if (support.isMoa) {
    const slotSummary = formatMoaPresetReasoningSummary(moaPreset);
    const moaNote = slotSummary
      ? `${slotSummary} · 各槽位思考深度在 MoA 预设中独立配置`
      : (support.reason || "MoA 参考模型不继承会话级思考深度，请在 MoA 预设中独立配置");
    return (
      <div
        className={s.reasoningBar}
        data-moa="true"
        data-testid="model-picker-reasoning-bar"
      >
        <div className={s.reasoningHeader}>
          <span className={s.reasoningLabel}>
            <DocTreeIcon className={s.reasoningIcon} aria-hidden="true" />
            <span>MoA 思考深度</span>
          </span>
          <span className={s.reasoningHint}>{moaNote}</span>
        </div>
        <Link
          to="/models#moa"
          className={s.moaConfigLink}
          onClick={onOpenMoaSettings}
        >
          <span>前往 MoA 预设配置</span>
          <CtrlArrowRightIcon size={12} aria-hidden="true" />
        </Link>
      </div>
    );
  }

  const isDisabled = Boolean(disabled || switchingModel || !support.supported);

  const hintText = !support.supported
    ? (support.reason || "当前模型不支持思考深度调节")
    : disabled
      ? (disabledReason || "当前状态暂不可切换思考深度")
      : value === "none"
        ? "关闭思考，回答更快、更省 Token"
        : value === null
          ? `未设置时默认为“${REASONING_EFFORT_LABELS[DEFAULT_REASONING_EFFORT]}”，仅作用于当前对话`
          : "强度越高思考越深入，仅作用于当前对话";

  const handleGroupKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isDisabled) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const buttons = Array.from(
      groupRef.current?.querySelectorAll<HTMLButtonElement>('button[role="radio"]:enabled') ?? [],
    );
    if (!buttons.length) return;
    const currentIndex = buttons.findIndex((button) => button === document.activeElement);
    if (currentIndex < 0) return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextButton = buttons[(currentIndex + delta + buttons.length) % buttons.length];
    nextButton?.focus();
    nextButton?.click();
  };

  return (
    <div
      className={s.reasoningBar}
      data-disabled={isDisabled ? "true" : undefined}
      data-testid="model-picker-reasoning-bar"
    >
      <div className={s.reasoningHeader}>
        <span className={s.reasoningLabel}>
          <AiReasoningIcon className={s.reasoningIcon} aria-hidden="true" />
          <span>思考深度</span>
        </span>
        <span className={s.reasoningHint}>{hintText}</span>
      </div>
      <div
        ref={groupRef}
        className={s.segmented}
        role="radiogroup"
        aria-label="思考深度"
        aria-disabled={isDisabled || undefined}
        onKeyDown={handleGroupKeyDown}
      >
        {REASONING_EFFORTS.map((effort) => {
          const isActive = value === effort;
          const isDefaultFallback = value === null && effort === DEFAULT_REASONING_EFFORT;
          return (
            <button
              key={effort}
              type="button"
              role="radio"
              aria-checked={isActive}
              className={s.segment}
              data-active={isActive ? "true" : undefined}
              data-default={isDefaultFallback ? "true" : undefined}
              disabled={isDisabled}
              title={
                isDefaultFallback
                  ? `${REASONING_EFFORT_LABELS[effort]}（未显式设置时的默认档）`
                  : REASONING_EFFORT_LABELS[effort]
              }
              onClick={() => void onSelect(effort)}
            >
              {REASONING_EFFORT_LABELS[effort]}
            </button>
          );
        })}
      </div>
    </div>
  );
}
