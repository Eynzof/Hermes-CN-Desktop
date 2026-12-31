import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../../utils/cn";
import s from "./segmented-control.module.css";

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  count?: number;
  disabled?: boolean;
  title?: string;
}

export type SegmentedControlSize = "sm" | "md";
export type SegmentedControlSurface = "subtle" | "bordered";

export interface SegmentedControlProps<T extends string = string> {
  value: T;
  options: readonly SegmentedOption<T>[];
  onValueChange: (value: T) => void;
  ariaLabel?: string;
  size?: SegmentedControlSize;
  surface?: SegmentedControlSurface;
  fullWidth?: boolean;
  className?: string;
}

export function SegmentedControl<T extends string = string>({
  value,
  options,
  onValueChange,
  ariaLabel,
  size = "sm",
  surface = "bordered",
  fullWidth = false,
  className,
}: SegmentedControlProps<T>) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const enabledIndices = options
      .map((opt, idx) => (opt.disabled ? -1 : idx))
      .filter((idx) => idx >= 0);
    if (enabledIndices.length <= 1) return;

    const pos = enabledIndices.indexOf(index);
    if (pos < 0) return;

    let nextPos: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextPos = (pos + 1) % enabledIndices.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextPos = (pos - 1 + enabledIndices.length) % enabledIndices.length;
    } else if (event.key === "Home") {
      nextPos = 0;
    } else if (event.key === "End") {
      nextPos = enabledIndices.length - 1;
    }
    if (nextPos === null) return;

    event.preventDefault();
    const targetIdx = enabledIndices[nextPos]!;
    const target = options[targetIdx];
    if (!target) return;
    onValueChange(target.value);
    buttonRefs.current[targetIdx]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      data-size={size}
      data-surface={surface}
      data-full-width={fullWidth ? "true" : undefined}
      className={cn(s.root, className)}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            data-value={option.value}
            tabIndex={selected ? 0 : -1}
            disabled={option.disabled}
            title={option.title}
            data-active={selected ? "true" : undefined}
            className={s.option}
            onClick={() => {
              if (!option.disabled && option.value !== value) {
                onValueChange(option.value);
              }
            }}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {option.icon ? (
              <span className={s.icon} aria-hidden="true">
                {option.icon}
              </span>
            ) : null}
            <span>{option.label}</span>
            {option.count !== undefined ? <span className={s.count}>{option.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
