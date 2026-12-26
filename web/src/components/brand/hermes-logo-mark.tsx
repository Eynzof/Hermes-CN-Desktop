import type { CSSProperties } from "react";
import clsx from "clsx";
import {
  HERMES_PYRAMID_OUTLINE,
  HERMES_PYRAMID_RIDGES,
  HERMES_PYRAMID_SPINE,
  HERMES_PYRAMID_TRANSFORM,
  HERMES_PYRAMID_VIEWBOX,
} from "./hermes-pyramid-vector";
import s from "./hermes-logo-mark.module.css";

export interface HermesLogoMarkProps {
  size?: number;
  className?: string;
  title?: string;
  /**
   * 线条色调（可选）：
   * - 省略（默认）：透明底，自动跟随当前主题前景色（浅色界面为深墨色，深色主题为纯白/亮色）。
   * - `"light"`：显式用于浅色背景，输出深墨色线条（`#111111`）。
   * - `"dark"`：显式用于深色背景，输出纯白色线条（`#FFFFFF`）。
   */
  tone?: "light" | "dark";
}

const TONE_STROKE_COLOR: Record<"light" | "dark", string> = {
  light: "#111111",
  dark: "#FFFFFF",
};

/** Hermes Agent 中文社区桌面版应用内透明底透视金字塔品牌标（随主题自适应黑白线条）。 */
export function HermesLogoMark({ size = 24, className, title, tone }: HermesLogoMarkProps) {
  const style: CSSProperties = {
    display: "block",
    background: "transparent",
    ...(tone ? { color: TONE_STROKE_COLOR[tone] } : undefined),
  };

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={HERMES_PYRAMID_VIEWBOX}
      width={size}
      height={size}
      fill="none"
      className={clsx(s.mark, className)}
      data-tone={tone}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
      style={style}
    >
      <g
        transform={HERMES_PYRAMID_TRANSFORM}
        fill="none"
        stroke="currentColor"
        strokeLinecap="butt"
        strokeLinejoin="round"
      >
        <g strokeWidth={4}>
          {HERMES_PYRAMID_RIDGES.map((points) => (
            <polyline key={points} points={points} />
          ))}
        </g>
        <line
          x1={HERMES_PYRAMID_SPINE.x1}
          y1={HERMES_PYRAMID_SPINE.y1}
          x2={HERMES_PYRAMID_SPINE.x2}
          y2={HERMES_PYRAMID_SPINE.y2}
          strokeWidth={HERMES_PYRAMID_SPINE.strokeWidth}
        />
        <polygon
          points={HERMES_PYRAMID_OUTLINE.points}
          strokeWidth={HERMES_PYRAMID_OUTLINE.strokeWidth}
        />
      </g>
    </svg>
  );
}
