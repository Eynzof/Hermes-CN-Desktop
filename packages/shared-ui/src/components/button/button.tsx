import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { CtrlCloseIcon } from "@hermes/icons";
import { cn } from "../../utils/cn";
import { LoadingIndicator, type LoadingIndicatorSize } from "../loading";
import s from "./button.module.css";

export type ButtonVariant = "solid" | "soft" | "outline" | "ghost" | "link" | "plain";
export type ButtonTone = "neutral" | "accent" | "success" | "warning" | "danger";
export type ButtonHoverTone = "danger";
export type ButtonSize = "xs" | "sm" | "md" | "lg";

const LOADING_SIZE: Record<ButtonSize, LoadingIndicatorSize> = {
  xs: "xs",
  sm: "xs",
  md: "sm",
  lg: "sm",
};

const ICON_SIZE: Record<ButtonSize, number> = {
  xs: 12,
  sm: 12,
  md: 16,
  lg: 16,
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  tone?: ButtonTone;
  hoverTone?: ButtonHoverTone;
  size?: ButtonSize;
  active?: boolean;
  fullWidth?: boolean;
  loading?: boolean;
  /** Label shown beside the spinner while `loading` is true; locks button width via CSS Grid. */
  loadingLabel?: string;
  /** Additional labels whose widths are reserved in the grid cell to prevent horizontal jitter. */
  reserveLabels?: readonly string[];
  iconOnly?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    className,
    type = "button",
    variant = "outline",
    tone = "neutral",
    hoverTone,
    size = "md",
    active,
    fullWidth = false,
    loading = false,
    loadingLabel,
    reserveLabels,
    iconOnly = false,
    leadingIcon,
    trailingIcon,
    disabled,
    children,
    ...props
  },
  ref,
) {
  const useWidthLock = !iconOnly && (loadingLabel !== undefined || Boolean(reserveLabels?.length));
  const idleText = typeof children === "string" ? children : undefined;
  const activeBusyContent = loadingLabel ?? children;
  const activeBusyText = typeof activeBusyContent === "string" ? activeBusyContent : undefined;
  const extraGhosts = useWidthLock
    ? (reserveLabels ?? []).filter(
        (candidate, index, list) =>
          Boolean(candidate) &&
          candidate !== idleText &&
          candidate !== activeBusyText &&
          list.indexOf(candidate) === index,
      )
    : [];

  return (
    <button
      {...props}
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-variant={variant}
      data-tone={tone}
      data-hover-tone={hoverTone}
      data-size={size}
      data-active={active ? "true" : undefined}
      data-full-width={fullWidth ? "true" : undefined}
      data-icon-only={iconOnly ? "true" : undefined}
      data-loading={loading ? "true" : undefined}
      className={cn(s.button, className)}
    >
      {useWidthLock ? (
        <span className={s.labelGrid}>
          <span className={s.labelGhost} aria-hidden="true" data-ghost-layer="idle">
            {leadingIcon}
            <span>{children}</span>
            {trailingIcon}
          </span>
          <span className={s.labelGhost} aria-hidden="true" data-ghost-layer="busy">
            <span className={s.spinnerGhost} aria-hidden="true" />
            <span>{activeBusyContent}</span>
          </span>
          {extraGhosts.map((ghostLabel) => (
            <span key={ghostLabel} className={s.labelGhost} aria-hidden="true" data-ghost-layer="reserve">
              {leadingIcon}
              <span>{ghostLabel}</span>
            </span>
          ))}
          <span className={s.labelLayer} data-active-layer={loading ? "busy" : "idle"}>
            {loading ? (
              <>
                <LoadingIndicator size={LOADING_SIZE[size]} />
                <span>{activeBusyContent}</span>
              </>
            ) : (
              <>
                {leadingIcon}
                <span>{children}</span>
                {trailingIcon}
              </>
            )}
          </span>
        </span>
      ) : (
        <>
          {loading ? <LoadingIndicator size={LOADING_SIZE[size]} /> : leadingIcon}
          {children}
          {trailingIcon}
        </>
      )}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonProps, "iconOnly"> {
  "aria-label": string;
  /** Render a compact 20×20 visual box while keeping a >= 24×24 hit target via `::after`. */
  micro?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { children, size = "sm", variant = "ghost", micro = false, ...props },
  ref,
) {
  return (
    <Button
      {...props}
      ref={ref}
      size={size}
      variant={variant}
      iconOnly
      data-micro={micro ? "true" : undefined}
    >
      {children}
    </Button>
  );
});

export interface CloseButtonProps extends Omit<IconButtonProps, "aria-label" | "children"> {
  "aria-label"?: string;
  iconSize?: number;
}

export const CloseButton = forwardRef<HTMLButtonElement, CloseButtonProps>(function CloseButton(
  {
    "aria-label": ariaLabel = "关闭",
    size = "sm",
    variant = "ghost",
    iconSize,
    ...props
  },
  ref,
) {
  return (
    <IconButton {...props} ref={ref} size={size} variant={variant} aria-label={ariaLabel}>
      <CtrlCloseIcon
        size={iconSize ?? ICON_SIZE[size]}
        style={iconSize !== undefined ? { width: iconSize, height: iconSize } : undefined}
        aria-hidden="true"
      />
    </IconButton>
  );
});
