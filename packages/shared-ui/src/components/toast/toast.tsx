import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../utils/cn";
import s from "./toast.module.css";

export type ToastTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface ToastViewportProps extends HTMLAttributes<HTMLDivElement> {
  position?: "bottom-right" | "bottom-center";
}

export function ToastViewport({
  position = "bottom-right",
  className,
  ...rest
}: ToastViewportProps) {
  return (
    <div
      className={cn(s.viewport, className)}
      data-position={position}
      aria-live="polite"
      aria-relevant="additions text"
      {...rest}
    />
  );
}

export interface ToastItemProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  tone?: ToastTone;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
}

export function ToastItem({
  tone = "neutral",
  title,
  description,
  action,
  onDismiss,
  dismissLabel = "关闭提示",
  className,
  ...rest
}: ToastItemProps) {
  const isUrgent = tone === "danger" || tone === "warning";
  return (
    <div
      role={isUrgent ? "alert" : "status"}
      data-tone={tone}
      className={cn(s.item, className)}
      {...rest}
    >
      <div className={s.body}>
        <div className={s.title}>{title}</div>
        {description ? <div className={s.description}>{description}</div> : null}
      </div>
      {action ? <div className={s.action}>{action}</div> : null}
      {onDismiss ? (
        <button
          type="button"
          className={s.dismiss}
          aria-label={dismissLabel}
          onClick={onDismiss}
        >
          ×
        </button>
      ) : null}
    </div>
  );
}
