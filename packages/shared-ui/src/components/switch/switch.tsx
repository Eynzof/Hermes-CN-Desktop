import { forwardRef, useState, type ButtonHTMLAttributes } from "react";
import { cn } from "../../utils/cn";
import s from "./switch.module.css";

export type SwitchSize = "sm" | "md";

export interface SwitchProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange" | "role"> {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  size?: SwitchSize;
}

export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  {
    checked,
    defaultChecked = false,
    onCheckedChange,
    disabled = false,
    size = "md",
    className,
    onClick,
    type = "button",
    ...rest
  },
  ref,
) {
  const isControlled = checked !== undefined;
  const [internalChecked, setInternalChecked] = useState(defaultChecked);
  const current = isControlled ? checked : internalChecked;

  const toggle = (event: React.MouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || disabled) return;
    const next = !current;
    if (!isControlled) setInternalChecked(next);
    onCheckedChange?.(next);
  };

  return (
    <button
      ref={ref}
      type={type}
      role="switch"
      aria-checked={current}
      disabled={disabled}
      data-state={current ? "checked" : "unchecked"}
      data-size={size}
      className={cn(s.root, className)}
      onClick={toggle}
      {...rest}
    >
      <span className={s.thumb} aria-hidden="true" />
    </button>
  );
});
