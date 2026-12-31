import { Button } from "@hermes/shared-ui";
import type { RetryWaitState } from "@/stores/chat-runtime/types";
import b from "./message-bubble.module.css";

export interface RetryModelSwitchAction {
  /** Confirmed deferred target model name waiting for the next turn. */
  pendingModel: string;
  /** True while interrupt-and-switch is in flight (disables trigger & shows progress copy). */
  switching: boolean;
  /** Trigger interrupt-and-switch state machine (calls interruptSession, never redirectSession). */
  onInterruptAndSwitch: () => void | Promise<void>;
}

/** Trim provider prefix and bound display length so buttons never break timeline layout. */
export function formatShortSwitchModelName(model: string, maxLength = 18): string {
  const trimmed = model.trim();
  if (!trimmed) return "";
  const tail = trimmed.split("/").filter(Boolean).at(-1) ?? trimmed;
  if (tail.length <= maxLength) return tail;
  return `${tail.slice(0, Math.max(1, maxLength - 1))}…`;
}

export function formatInterruptSwitchButtonLabel(model?: string): string {
  const short = model ? formatShortSwitchModelName(model) : "";
  return short ? `中断并改用 ${short}` : "中断并改用新模型";
}

export function RetryModelSwitchButton({
  action,
  label,
  className,
  testId = "retry-interrupt-switch-model-btn",
}: {
  action: RetryModelSwitchAction;
  label?: string;
  className?: string;
  testId?: string;
}) {
  const idleLabel = label?.trim() || formatInterruptSwitchButtonLabel(action.pendingModel);
  const fullModel = action.pendingModel.trim();
  const displayLabel = action.switching ? "正在中断并切换…" : idleLabel;
  return (
    <Button
      type="button"
      variant="outline"
      tone="accent"
      size="xs"
      disabled={action.switching}
      className={className ? `${b.retrySwitchAction} ${className}` : b.retrySwitchAction}
      data-testid={testId}
      title={fullModel ? `中断当前重试并改用 ${fullModel}` : "中断当前重试并改用新模型"}
      onClick={() => void action.onInterruptAndSwitch()}
    >
      <span className={b.retrySwitchLabel}>{displayLabel}</span>
    </Button>
  );
}

export function ProgressRetrySwitchControl({
  offline,
  retryWait,
  action,
}: {
  offline: boolean;
  retryWait?: RetryWaitState;
  action?: RetryModelSwitchAction;
}) {
  if (offline || !action?.pendingModel.trim() || (!retryWait && !action.switching)) return null;
  return <RetryModelSwitchButton action={action} />;
}
