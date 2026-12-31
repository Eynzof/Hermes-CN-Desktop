import type { ReactNode } from "react";
import { onWindowDragMouseDown } from "@/lib/window-drag";
import s from "./top-bar.module.css";

export interface TopBarProps {
  title?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
}

export function TopBar({ title, sub, actions }: TopBarProps) {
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
        {actions ? <div className={s.actions}>{actions}</div> : null}
      </div>
    </div>
  );
}
