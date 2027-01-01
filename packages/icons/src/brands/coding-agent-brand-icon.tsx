import { forwardRef, useId } from "react";
import { AiTerminalIcon } from "../icons/ai-terminal";
import {
  renderCodingAgentBrandGlyph,
  resolveCodingAgentBrand,
} from "./coding-agent-glyphs";
import type { CodingAgentBrandIconProps } from "./types";

export const CodingAgentBrandIcon = forwardRef<
  SVGSVGElement,
  CodingAgentBrandIconProps
>(function CodingAgentBrandIcon(
  {
    brand,
    size = 20,
    variant = "color",
    color,
    strokeWidth,
    width,
    height,
    className,
    style,
    role,
    "aria-hidden": ariaHidden,
    ...rest
  },
  ref,
) {
  const uid = useId();
  const resolved = resolveCodingAgentBrand(brand);

  if (!resolved) {
    return (
      <AiTerminalIcon
        ref={ref}
        size={size}
        color={color}
        strokeWidth={strokeWidth}
        width={width}
        height={height}
        className={className}
        style={style}
        role={role}
        aria-hidden={ariaHidden}
        data-coding-agent-brand="unknown"
        {...rest}
      />
    );
  }

  const hasAccessibleLabel = Boolean(
    rest["aria-label"] || rest["aria-labelledby"],
  );
  const resolvedAriaHidden =
    ariaHidden !== undefined
      ? ariaHidden
      : hasAccessibleLabel
        ? undefined
        : true;
  const resolvedRole = role ?? (hasAccessibleLabel ? "img" : undefined);

  return (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      width={width ?? size}
      height={height ?? size}
      viewBox="0 0 24 24"
      fill="none"
      color={color}
      className={className}
      style={style}
      role={resolvedRole}
      aria-hidden={resolvedAriaHidden}
      data-coding-agent-brand={resolved}
      data-brand-variant={variant}
      {...rest}
    >
      {renderCodingAgentBrandGlyph(resolved, variant, uid)}
    </svg>
  );
});

CodingAgentBrandIcon.displayName = "CodingAgentBrandIcon";
