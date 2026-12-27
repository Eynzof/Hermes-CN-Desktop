import {
  forwardRef,
  type InputHTMLAttributes,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { cn } from "../../utils/cn";
import s from "./input.module.css";

export type ControlSize = "sm" | "md" | "lg";

interface ControlProps {
  controlSize?: ControlSize;
  invalid?: boolean;
  mono?: boolean;
  fullWidth?: boolean;
}

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size">, ControlProps {}

function hasDataMono(props: object): boolean {
  const dataMono = (props as Record<string, unknown>)["data-mono"];
  return dataMono === true || dataMono === "true";
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    className,
    controlSize = "md",
    invalid = false,
    mono = false,
    fullWidth = true,
    ...props
  },
  ref,
) {
  return (
    <input
      {...props}
      ref={ref}
      className={cn(s.control, className)}
      data-size={controlSize}
      data-invalid={invalid ? "true" : undefined}
      data-mono={mono || hasDataMono(props) ? "true" : undefined}
      data-full-width={fullWidth ? undefined : "false"}
    />
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement>, ControlProps {}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  {
    className,
    controlSize = "md",
    invalid = false,
    mono = false,
    fullWidth = true,
    ...props
  },
  ref,
) {
  return (
    <textarea
      {...props}
      ref={ref}
      className={cn(s.control, s.textarea, className)}
      data-size={controlSize}
      data-invalid={invalid ? "true" : undefined}
      data-mono={mono || hasDataMono(props) ? "true" : undefined}
      data-full-width={fullWidth ? undefined : "false"}
    />
  );
});

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement>, ControlProps {}

/**
 * 下拉单选框：仍是原生 <select>（键盘、读屏、选项弹层都交给系统），
 * 只去掉系统外观，盒子与 Input 共用 .control（同高、同边框、同内边距、直角），
 * 右侧画一个和界面其他图标同款的 chevron（lucide chevron-down 的路径）。
 * className 仍落在 <select> 上；外层 span 只负责叠放箭头。
 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  {
    className,
    controlSize = "md",
    invalid = false,
    mono = false,
    fullWidth = true,
    children,
    ...props
  },
  ref,
) {
  return (
    <span
      className={s.selectWrap}
      data-size={controlSize}
      data-full-width={fullWidth ? undefined : "false"}
      data-disabled={props.disabled ? "true" : undefined}
    >
      <select
        {...props}
        ref={ref}
        aria-invalid={invalid || undefined}
        className={cn(s.control, s.select, className)}
        data-size={controlSize}
        data-invalid={invalid ? "true" : undefined}
        data-mono={mono || hasDataMono(props) ? "true" : undefined}
        data-full-width={fullWidth ? undefined : "false"}
      >
        {children}
      </select>
      <svg
        className={s.selectIcon}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </span>
  );
});
