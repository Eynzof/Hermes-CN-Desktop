import type { ReactNode } from "react";
import { cn } from "@hermes/shared-ui";
import s from "./content-action-strip.module.css";

export interface ContentActionStripProps {
  /** 左侧页面说明、状态摘要或分段控件 */
  lead?: ReactNode;
  /** 右侧页面级操作按钮组（主按钮固定置于最右，最多 1 个 solid accent） */
  actions?: ReactNode;
  /** 垂直对齐：默认 center，多行说明可传 start */
  align?: "center" | "start";
  className?: string;
}

export function ContentActionStrip({
  lead,
  actions,
  align = "center",
  className,
}: ContentActionStripProps) {
  if (!lead && !actions) return null;
  return (
    <div
      className={cn(s.strip, className)}
      data-align={align}
      data-testid="content-action-strip"
    >
      {lead ? (
        <div className={s.lead}>{lead}</div>
      ) : (
        <span className={s.leadSpacer} aria-hidden="true" />
      )}
      {actions ? <div className={s.actions}>{actions}</div> : null}
    </div>
  );
}
