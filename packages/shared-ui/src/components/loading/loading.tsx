import { type ReactNode } from "react";
import { CtrlSpinnerIcon } from "@hermes/icons";
import { cn } from "../../utils/cn";
import s from "./loading.module.css";

export type LoadingIndicatorSize = "xs" | "sm" | "md" | "lg";
export type LoadingStateVariant = "inline" | "block" | "page";

export interface LoadingIndicatorProps {
  size?: LoadingIndicatorSize;
  className?: string;
}

export function LoadingIndicator({ size = "sm", className }: LoadingIndicatorProps) {
  return (
    <CtrlSpinnerIcon
      className={cn(s.indicator, className)}
      data-size={size}
      data-loading-indicator="true"
      focusable="false"
    />
  );
}

export interface LoadingStateProps {
  label?: ReactNode;
  description?: ReactNode;
  variant?: LoadingStateVariant;
  size?: LoadingIndicatorSize;
  className?: string;
}

const DEFAULT_SIZE: Record<LoadingStateVariant, LoadingIndicatorSize> = {
  inline: "xs",
  block: "sm",
  page: "md",
};

export function LoadingState({
  label = "加载中…",
  description,
  variant = "block",
  size,
  className,
}: LoadingStateProps) {
  return (
    <div
      className={cn(s.state, className)}
      data-variant={variant}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <LoadingIndicator size={size ?? DEFAULT_SIZE[variant]} />
      <div className={s.copy}>
        <span className={s.label}>{label}</span>
        {description ? <span className={s.description}>{description}</span> : null}
      </div>
    </div>
  );
}
