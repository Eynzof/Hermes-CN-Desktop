import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import { SysFailIcon, SysInfoIcon, SysSuccessIcon, SysWarnIcon } from "@hermes/icons";
import { cn } from "../../utils/cn";
import s from "./alert.module.css";

export type AlertTone = "neutral" | "info" | "accent" | "success" | "warning" | "danger" | "ok" | "warn" | "error" | "err";
export type AlertSize = "sm" | "md";
export type AlertLayout = "stack" | "inline";

export interface AlertProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  tone?: AlertTone;
  size?: AlertSize;
  layout?: AlertLayout;
  icon?: ReactNode;
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}

function defaultAlertIcon(tone: AlertTone): ReactNode {
  switch (tone) {
    case "warning":
    case "warn":
      return <SysWarnIcon size={16} aria-hidden="true" />;
    case "danger":
    case "error":
    case "err":
      return <SysFailIcon size={16} aria-hidden="true" />;
    case "success":
    case "ok":
      return <SysSuccessIcon size={16} aria-hidden="true" />;
    case "info":
    case "accent":
    case "neutral":
    default:
      return <SysInfoIcon size={16} aria-hidden="true" />;
  }
}

export const Alert = forwardRef<HTMLDivElement, AlertProps>(function Alert(
  {
    className,
    tone = "neutral",
    size = "md",
    layout = "stack",
    icon,
    title,
    actions,
    children,
    role,
    ...props
  },
  ref,
) {
  const resolvedRole = role ?? (tone === "danger" || tone === "error" || tone === "err" ? "alert" : "status");
  const resolvedIcon =
    icon === undefined
      ? defaultAlertIcon(tone)
      : icon === null || icon === false
        ? null
        : icon;
  const hasIcon = resolvedIcon !== null && resolvedIcon !== false;
  const hasTitle = title !== undefined && title !== null && title !== false && title !== "";

  return (
    <div
      {...props}
      ref={ref}
      role={resolvedRole}
      className={cn(s.alert, className)}
      data-tone={tone}
      data-size={size}
      data-layout={layout}
      data-has-icon={hasIcon ? "true" : undefined}
      data-has-title={hasTitle ? "true" : undefined}
    >
      <div className={s.main}>
        {hasIcon ? (
          <span className={s.icon} aria-hidden="true">
            {resolvedIcon}
          </span>
        ) : null}
        <div className={s.body}>
          {hasTitle ? <strong className={s.title}>{title}</strong> : null}
          <div className={s.content}>{children}</div>
        </div>
      </div>
      {actions ? <div className={s.actions}>{actions}</div> : null}
    </div>
  );
});
