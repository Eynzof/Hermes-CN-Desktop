import type { ForwardRefExoticComponent, RefAttributes, SVGProps } from "react";

export type IconFamily = "nav" | "ai" | "chat" | "doc" | "im" | "sys" | "ui" | "ctrl";

export type IconNodeTag = "path" | "rect" | "circle" | "ellipse";

export interface IconNodeAttrs {
  d?: string;
  x?: number | string;
  y?: number | string;
  width?: number | string;
  height?: number | string;
  rx?: number | string;
  ry?: number | string;
  cx?: number | string;
  cy?: number | string;
  r?: number | string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  opacity?: number;
}

export type IconNodeElement = readonly [tag: IconNodeTag, attrs: Readonly<IconNodeAttrs>];

export interface HermesIconProps extends Omit<SVGProps<SVGSVGElement>, "color"> {
  /** Icon width and height in pixels (or CSS length). Defaults to 16. */
  size?: number | string;
  /** Primary stroke width on the 24x24 optical grid. Defaults to 1.5. */
  strokeWidth?: number;
  /** Render the translucent currentColor duotone layer. Defaults to true. */
  duotone?: boolean;
  /** Optional explicit color override (applied to SVG currentColor). */
  color?: string;
}

export type HermesIconComponent = ForwardRefExoticComponent<
  HermesIconProps & RefAttributes<SVGSVGElement>
>;
