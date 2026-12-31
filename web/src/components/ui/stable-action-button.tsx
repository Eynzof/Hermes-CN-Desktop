import { forwardRef, type ReactNode } from "react";
import { Button, type ButtonProps, type ButtonTone, type ButtonVariant } from "@hermes/shared-ui";

export type StableActionButtonVariant =
  | "unstyled"
  | "primary"
  | "secondary"
  | "ghost"
  | "danger";

export interface StableActionButtonProps
  extends Omit<ButtonProps, "children" | "variant" | "tone" | "loading" | "loadingLabel"> {
  /** Idle label displayed when `busy` is false. */
  label: string;
  /** Label displayed alongside the inline spinner when `busy` is true. Defaults to `label`. */
  busyLabel?: string;
  /** Additional alternate labels (e.g. `["已复制", "已处理规则"]`) whose width is reserved in the grid cell. */
  reserveLabels?: readonly string[];
  /** When true, disables interaction, sets `aria-busy="true"`, and shows an inline spinner. */
  busy?: boolean;
  /** Optional leading icon rendered next to the idle label (replaced by the spinner when busy). */
  leadingIcon?: ReactNode;
  /** Built-in visual style; use `"unstyled"` (default) when styling via `className`. */
  variant?: StableActionButtonVariant;
}

const VARIANT_MAP: Record<StableActionButtonVariant, { variant: ButtonVariant; tone: ButtonTone }> = {
  unstyled: { variant: "plain", tone: "neutral" },
  primary: { variant: "solid", tone: "accent" },
  secondary: { variant: "outline", tone: "neutral" },
  ghost: { variant: "ghost", tone: "neutral" },
  danger: { variant: "soft", tone: "danger" },
};

/**
 * Compatibility wrapper around `@hermes/shared-ui` `Button` (`H247`).
 *
 * Delegates width-locked loading state (`loadingLabel` / `reserveLabels`) and
 * spinner rendering directly to the shared `Button` primitive so there is only
 * one button implementation across the app.
 */
export const StableActionButton = forwardRef<HTMLButtonElement, StableActionButtonProps>(
  function StableActionButton(
    {
      label,
      busyLabel,
      reserveLabels,
      busy = false,
      leadingIcon,
      variant = "unstyled",
      size = "md",
      type = "button",
      ...rest
    },
    ref,
  ) {
    const mapped = VARIANT_MAP[variant];
    return (
      <Button
        {...rest}
        ref={ref}
        type={type}
        variant={mapped.variant}
        tone={mapped.tone}
        size={size}
        loading={busy}
        loadingLabel={busyLabel ?? label}
        reserveLabels={reserveLabels}
        leadingIcon={leadingIcon}
        data-stable-action-button="true"
        data-busy={busy ? "true" : undefined}
      >
        {label}
      </Button>
    );
  },
);
