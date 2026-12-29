import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { CtrlSpinnerIcon } from "@hermes/icons";
import s from "./stable-action-button.module.css";

export type StableActionButtonVariant =
  | "unstyled"
  | "primary"
  | "secondary"
  | "ghost"
  | "danger";

export interface StableActionButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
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

const VARIANT_CLASS: Record<StableActionButtonVariant, string> = {
  unstyled: "",
  primary: s.variantPrimary,
  secondary: s.variantSecondary,
  ghost: s.variantGhost,
  danger: s.variantDanger,
};

/**
 * Width-locked action button (`H247` / Monoid `in_turn` pattern).
 *
 * Uses a CSS Grid single-cell stack of invisible ghost labels for every state
 * (`label`, `busyLabel`, `reserveLabels`) so toggling between idle, busy, and
 * settled text NEVER causes sibling buttons to jump horizontally, and always
 * shows an inline spinner while `busy` is true.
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
      className,
      disabled,
      type = "button",
      ...rest
    },
    ref,
  ) {
    const activeBusyLabel = busyLabel ?? label;
    const extraGhosts = (reserveLabels ?? []).filter(
      (candidate, index, list) =>
        Boolean(candidate) &&
        candidate !== label &&
        candidate !== activeBusyLabel &&
        list.indexOf(candidate) === index,
    );

    const classes = [s.button, VARIANT_CLASS[variant], className].filter(Boolean).join(" ");

    return (
      <button
        ref={ref}
        type={type}
        className={classes}
        disabled={Boolean(disabled || busy)}
        aria-busy={busy ? "true" : undefined}
        data-stable-action-button="true"
        data-busy={busy ? "true" : undefined}
        {...rest}
      >
        <span className={s.grid}>
          {/* Ghost sizing layers occupy grid cell 1/1 with visibility:hidden so max width is locked. */}
          <span className={s.ghost} aria-hidden="true" data-ghost-layer="idle">
            {leadingIcon ? leadingIcon : null}
            <span>{label}</span>
          </span>
          <span className={s.ghost} aria-hidden="true" data-ghost-layer="busy">
            <CtrlSpinnerIcon size={12} aria-hidden="true" />
            <span>{activeBusyLabel}</span>
          </span>
          {extraGhosts.map((ghostLabel) => (
            <span key={ghostLabel} className={s.ghost} aria-hidden="true" data-ghost-layer="reserve">
              {leadingIcon ? leadingIcon : null}
              <span>{ghostLabel}</span>
            </span>
          ))}

          {/* Active visible layer */}
          <span className={s.layer} data-active-layer={busy ? "busy" : "idle"}>
            {busy ? (
              <>
                <CtrlSpinnerIcon
                  size={12}
                  className={s.spinner}
                  aria-hidden="true"
                  data-testid="stable-action-spinner"
                />
                <span>{activeBusyLabel}</span>
              </>
            ) : (
              <>
                {leadingIcon ? leadingIcon : null}
                <span>{label}</span>
              </>
            )}
          </span>
        </span>
      </button>
    );
  },
);
