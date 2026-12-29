import {
  forwardRef,
  type CSSProperties,
  type InputHTMLAttributes,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { CtrlChevronDownIcon } from "@hermes/icons";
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

const SELECT_WRAPPER_STYLE_KEYS = new Set<string>([
  "width",
  "minWidth",
  "maxWidth",
  "flex",
  "flexBasis",
  "flexGrow",
  "flexShrink",
  "alignSelf",
  "justifySelf",
  "margin",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "marginBlock",
  "marginBlockStart",
  "marginBlockEnd",
  "marginInline",
  "marginInlineStart",
  "marginInlineEnd",
]);

function splitSelectStyle(style: CSSProperties | undefined): {
  wrapperStyle: CSSProperties | undefined;
  selectStyle: CSSProperties | undefined;
  hasExplicitWrapperWidth: boolean;
} {
  if (!style) {
    return {
      wrapperStyle: undefined,
      selectStyle: undefined,
      hasExplicitWrapperWidth: false,
    };
  }
  const wrapper: Record<string, unknown> = {};
  const inner: Record<string, unknown> = {};
  let hasWrapper = false;
  let hasInner = false;
  for (const [key, value] of Object.entries(style)) {
    if (value === undefined) continue;
    if (SELECT_WRAPPER_STYLE_KEYS.has(key)) {
      wrapper[key] = value;
      hasWrapper = true;
    } else {
      inner[key] = value;
      hasInner = true;
    }
  }
  const hasExplicitWrapperWidth =
    (wrapper.width !== undefined && String(wrapper.width).trim() !== "100%") ||
    wrapper.flex !== undefined ||
    wrapper.flexBasis !== undefined ||
    wrapper.flexGrow !== undefined;
  return {
    wrapperStyle: hasWrapper ? (wrapper as CSSProperties) : undefined,
    selectStyle: hasInner ? (inner as CSSProperties) : undefined,
    hasExplicitWrapperWidth,
  };
}

/**
 * 下拉单选框：仍是原生 <select>（键盘、读屏、选项弹层都交给系统），
 * 只去掉系统外观，盒子与 Input 共用 .control（同高、同边框、同内边距、直角），
 * 右侧画一个和界面其他图标同款的 chevron（@hermes/icons ctrl-chevron-down）。
 * className 仍落在 <select> 上；style 中的外框尺寸/布局属性拆到外层 span，
 * 确保 <select> 始终填满外框、箭头紧贴右缘不脱离。
 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  {
    className,
    style,
    controlSize = "md",
    invalid = false,
    mono = false,
    fullWidth = true,
    children,
    ...props
  },
  ref,
) {
  const { wrapperStyle, selectStyle, hasExplicitWrapperWidth } = splitSelectStyle(style);
  const wrapFullWidth = fullWidth && !hasExplicitWrapperWidth;
  return (
    <span
      className={s.selectWrap}
      style={wrapperStyle}
      data-size={controlSize}
      data-full-width={wrapFullWidth ? undefined : "false"}
      data-disabled={props.disabled ? "true" : undefined}
    >
      <select
        {...props}
        ref={ref}
        style={selectStyle}
        aria-invalid={invalid || undefined}
        className={cn(s.control, s.select, className)}
        data-size={controlSize}
        data-invalid={invalid ? "true" : undefined}
        data-mono={mono || hasDataMono(props) ? "true" : undefined}
        data-full-width={fullWidth ? undefined : "false"}
      >
        {children}
      </select>
      <CtrlChevronDownIcon className={s.selectIcon} focusable="false" />
    </span>
  );
});
