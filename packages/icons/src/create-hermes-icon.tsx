import { createElement, forwardRef } from "react";
import type {
  HermesIconComponent,
  HermesIconProps,
  IconNodeElement,
} from "./types";

const BASE_STROKE_WIDTH = 1.5;

const TONE_LAYER_STYLE = {
  fillOpacity: "var(--h-icon-duotone-opacity, 0.11)",
} as const;

function scaleDetailStrokeWidth(detailWidth: number, primaryWidth: number): number {
  if (primaryWidth === BASE_STROKE_WIDTH) return detailWidth;
  return Number(((primaryWidth * detailWidth) / BASE_STROKE_WIDTH).toFixed(2));
}

export function createHermesIcon(
  id: string,
  displayName: string,
  tone: readonly IconNodeElement[],
  strokes: readonly IconNodeElement[],
): HermesIconComponent {
  const Component = forwardRef<SVGSVGElement, HermesIconProps>(function HermesIconSvg(
    {
      size = 16,
      strokeWidth = BASE_STROKE_WIDTH,
      duotone = true,
      color,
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
    const hasAccessibleLabel = Boolean(
      rest["aria-label"] || rest["aria-labelledby"],
    );
    const resolvedAriaHidden =
      ariaHidden !== undefined ? ariaHidden : hasAccessibleLabel ? undefined : true;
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
        data-hermes-icon={id}
        {...rest}
      >
        {duotone && tone.length > 0 ? (
          <g
            className="h-icon-tone"
            fill="currentColor"
            fillOpacity={0.11}
            style={TONE_LAYER_STYLE}
            stroke="none"
          >
            {tone.map(([tag, attrs], index) =>
              createElement(tag, { ...attrs, key: index }),
            )}
          </g>
        ) : null}
        <g
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {strokes.map(([tag, attrs], index) => {
            if (typeof attrs.strokeWidth === "number" && strokeWidth !== BASE_STROKE_WIDTH) {
              return createElement(tag, {
                ...attrs,
                strokeWidth: scaleDetailStrokeWidth(attrs.strokeWidth, strokeWidth),
                key: index,
              });
            }
            return createElement(tag, { ...attrs, key: index });
          })}
        </g>
      </svg>
    );
  });

  Component.displayName = displayName;
  return Component;
}
