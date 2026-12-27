import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../utils/cn";
import s from "./setting-row.module.css";

export interface SettingRowProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  title: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  control?: ReactNode;
  footer?: ReactNode;
  stacked?: boolean;
  divider?: boolean;
}

export function SettingRow({
  title,
  description,
  badge,
  control,
  footer,
  stacked = false,
  divider = true,
  className,
  ...rest
}: SettingRowProps) {
  return (
    <div
      className={cn(s.row, className)}
      data-stacked={stacked ? "true" : undefined}
      data-divider={divider ? "true" : "false"}
      {...rest}
    >
      <div className={s.main}>
        <div className={s.copy}>
          <div className={s.titleLine}>
            <span className={s.title}>{title}</span>
            {badge ? <span className={s.badge}>{badge}</span> : null}
          </div>
          {description ? <div className={s.description}>{description}</div> : null}
        </div>
        {control ? <div className={s.control}>{control}</div> : null}
      </div>
      {footer ? <div className={s.footer}>{footer}</div> : null}
    </div>
  );
}
