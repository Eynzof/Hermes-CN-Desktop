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
  isReasoningEffort,
  normalizeReasoningEffort,
  REASONING_EFFORTS,
  REASONING_EFFORT_DEFAULT_LABEL,
  REASONING_EFFORT_LABELS,
  reasoningEffortFullLabel,
  reasoningEffortShortLabel,
  type ReasoningEffort,
  type ReasoningEffortDisplay,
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
  /** Explicit per-model supported reasoning tiers from Core catalog metadata, when declared. */
  allowedEfforts?: readonly ReasoningEffort[];
}

export function reasoningEffortHint(value: ReasoningEffortDisplay | null | undefined): string {
  return reasoningEffortShortLabel(value);
}

export function reasoningEffortTitle(value: ReasoningEffortDisplay | null | undefined): string {
  return value
    ? `思考强度：${reasoningEffortFullLabel(value)}`
    : `思考强度：${REASONING_EFFORT_DEFAULT_LABEL}`;
}

function normalizeDeclaredEfforts(raw: readonly string[] | null | undefined): readonly ReasoningEffort[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const unique: ReasoningEffort[] = [];
  for (const item of raw) {
    const normalized = normalizeReasoningEffort(item);
    if (normalized && !unique.includes(normalized)) unique.push(normalized);
  }
  return unique.length > 0 ? unique : undefined;
}

/**
 * 判断当前会话模型是否支持思考深度调节。
 * - 若调用方显式给出 `reasoningPicker.supported`，优先采信；
 * - 若 Core 下发的 `provider.capabilities[model]` 明确标明不支持推理且不可控，判定为不支持；
 * - 若 Core 下发了明确的 `reasoning_efforts` 档位列表，透传给选择器标注/禁用不支持的档位；
 * - 本地/自定义模型或尚未加载元数据时保持全部档位可用，不阻塞思考强度切换。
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

  const provider = activeModel && options?.providers?.length
    ? (activeProvider
      ? options.providers.find((item) => item.slug === activeProvider)
      : options.providers.find((item) => item.models?.includes(activeModel)))
    : undefined;
  const meta = activeModel ? provider?.capabilities?.[activeModel] : undefined;
  const allowedEfforts = normalizeDeclaredEfforts(meta?.reasoning_efforts);

  if (reasoningPicker.supported === true || sessionModelStatus) {
    return allowedEfforts ? { supported: true, allowedEfforts } : { supported: true };
  }

  if (!meta) return { supported: true };

  if (
    meta.supports_reasoning_control === true ||
    meta.supports_reasoning === true ||
    meta.reasoning === true ||
    allowedEfforts
  ) {
    return allowedEfforts ? { supported: true, allowedEfforts } : { supported: true };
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
      data-tour="chat-model-picker"
      onClick={onToggle}
      disabled={disabled}
      data-active={modelOpen ? "true" : undefined}
      data-has-model={activeModel ? "true" : undefined}
      data-moa={isMoa ? "true" : undefined}
      title={modelOpen ? undefined : accessible.title}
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
            title={modelOpen ? undefined : reasoningTitle}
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

interface ReasoningBarOption {
  key: string;
  effort: ReasoningEffort | null;
  label: string;
  title: string;
  active: boolean;
  inherited: boolean;
  unsupported: boolean;
}

export function ModelPickerReasoningBar({
  reasoningPicker,
  support,
  switchingModel = false,
  moaPreset,
  onOpenMoaSettings,
}: ModelPickerReasoningBarProps) {
  const groupRef = useRef<HTMLDivElement>(null);
  const { value, override, onSelect, disabled, disabledReason } = reasoningPicker;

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
  const explicitOverride = override !== undefined ? override : value;
  const isFollowingDefault = explicitOverride === null;
  const allowedSet = support.allowedEfforts ? new Set(support.allowedEfforts) : null;

  const hintText = !support.supported
    ? (support.reason || "当前模型不支持思考深度调节")
    : disabled
      ? (disabledReason || "当前状态暂不可切换思考深度")
      : explicitOverride === "none"
        ? "关闭思考，回答更快、更省 Token"
        : explicitOverride === "ultra"
          ? "当前生效：极限（可改选下方档位或点「跟随默认」）"
          : isFollowingDefault
            ? (value !== null
              ? `跟随默认（当前生效：${reasoningEffortShortLabel(value)}），仅作用于当前对话`
              : "跟随模型或档案默认设置，仅作用于当前对话")
            : "强度越高思考越深入，仅作用于当前对话";

  const options: ReasoningBarOption[] = [
    {
      key: "default",
      effort: null,
      label: "跟随默认",
      title: value !== null && isFollowingDefault
        ? `跟随模型或档案默认设置（当前生效：${reasoningEffortShortLabel(value)}）`
        : "恢复跟随模型或档案默认设置",
      active: isFollowingDefault,
      inherited: false,
      unsupported: false,
    },
    ...REASONING_EFFORTS.map((effort) => {
      const unsupported = Boolean(allowedSet && !allowedSet.has(effort));
      const label = REASONING_EFFORT_LABELS[effort];
      return {
        key: effort,
        effort,
        label,
        title: unsupported ? `${label}（当前模型不支持）` : label,
        active: !isFollowingDefault && explicitOverride === effort,
        inherited: isFollowingDefault && isReasoningEffort(value) && value === effort,
        unsupported,
      };
    }),
  ];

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
        {options.map((option) => (
          <button
            key={option.key}
            type="button"
            role="radio"
            aria-checked={option.active}
            className={s.segment}
            data-active={option.active ? "true" : undefined}
            data-inherited={option.inherited ? "true" : undefined}
            data-unsupported={option.unsupported ? "true" : undefined}
            disabled={isDisabled || option.unsupported}
            title={option.title}
            onClick={() => void onSelect(option.effort)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
