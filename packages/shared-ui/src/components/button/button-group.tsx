import { forwardRef, type HTMLAttributes } from "react";
import { cn } from "../../utils/cn";
import s from "./button-group.module.css";

export interface ButtonGroupProps extends HTMLAttributes<HTMLDivElement> {
  /** 主轴对齐：行尾操作区用 end（默认），表单底部操作用 start。 */
  align?: "start" | "end";
}

/**
 * 一组并排的操作按钮（以及可选的状态 Badge）。
 * 统一间距、垂直居中，并给文字按钮统一最小宽度，
 * 这样多行操作区（例如 OAuth 列表）的按钮和状态标签能逐列对齐。
 */
export const ButtonGroup = forwardRef<HTMLDivElement, ButtonGroupProps>(function ButtonGroup(
  { className, align = "end", ...props },
  ref,
) {
  return <div {...props} ref={ref} role={props.role ?? "group"} data-align={align} className={cn(s.group, className)} />;
});
