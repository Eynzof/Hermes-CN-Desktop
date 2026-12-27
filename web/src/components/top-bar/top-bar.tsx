import { forwardRef, type ReactNode } from "react";
import { Button, cn, type ButtonProps } from "@hermes/shared-ui";
import { onWindowDragMouseDown } from "@/lib/window-drag";
import s from "./top-bar.module.css";

interface TopBarProps {
  title?: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
}

type TopBarActionButtonProps = Omit<ButtonProps, "size">;

export function TopBar({ title, sub, right }: TopBarProps) {
  const titleTooltip = typeof title === "string" ? title : undefined;
  const subTooltip = typeof sub === "string" ? sub : undefined;
  return (
    <div className={s.topBar} data-window-drag onMouseDown={onWindowDragMouseDown}>
      <div className={s.inner}>
        <div className={s.titleGroup}>
          {title && (
            <h1 className={s.title} title={titleTooltip}>
              {title}
            </h1>
          )}
          {sub && (
            <span className={s.sub} title={subTooltip}>
              {sub}
            </span>
          )}
        </div>
        <span className={s.spacer} />
        {right && <div className={s.actions}>{right}</div>}
      </div>
    </div>
  );
}

export const TopBarActionButton = forwardRef<HTMLButtonElement, TopBarActionButtonProps>(
  function TopBarActionButton(
    { className, type = "button", variant = "plain", ...props },
    ref,
  ) {
    return (
      <Button
        {...props}
        ref={ref}
        type={type}
        variant={variant}
        size="sm"
        className={cn(s.chip, className)}
      />
    );
  },
);

export function TopBarActions() {
  return null;
}
