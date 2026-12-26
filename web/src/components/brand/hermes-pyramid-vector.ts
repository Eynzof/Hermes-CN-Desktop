export const HERMES_PYRAMID_VIEWBOX = "0 0 600 600";
export const HERMES_PYRAMID_TRANSFORM = "translate(48 118.56) scale(0.84)";

/**
 * 11 条由顶脊向底边展开的层叠透视折线，几何与 `web/src/assets/hermes-brand-mark.svg`
 * 保持严格一致，但不包含白色背景矩形，线条使用 `currentColor` 随容器/主题自适应。
 */
export const HERMES_PYRAMID_RIDGES: readonly string[] = Array.from(
  { length: 11 },
  (_, index) => `24,408 ${288 - index * 12},${56 + index * 32} 576,408`,
);

export const HERMES_PYRAMID_SPINE = {
  x1: 300,
  y1: 24,
  x2: 156,
  y2: 408,
  strokeWidth: 4,
} as const;

export const HERMES_PYRAMID_OUTLINE = {
  points: "24,408 300,24 576,408",
  strokeWidth: 6,
} as const;

const SVG_NS = "http://www.w3.org/2000/svg";

export interface CreateHermesPyramidSvgOptions {
  size?: number;
  title?: string;
}

/**
 * 为非 React 启动阶段（如 `tauri-bridge.ts` 的预加载启动页）构建透明底、
 * `stroke="currentColor"` 的内联透视金字塔 SVG 元素。
 */
export function createHermesPyramidSvgElement(
  options: CreateHermesPyramidSvgOptions = {},
): SVGSVGElement {
  const { size = 104, title } = options;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("xmlns", SVG_NS);
  svg.setAttribute("viewBox", HERMES_PYRAMID_VIEWBOX);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("focusable", "false");
  if (title) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", title);
  } else {
    svg.setAttribute("aria-hidden", "true");
  }

  const rootGroup = document.createElementNS(SVG_NS, "g");
  rootGroup.setAttribute("transform", HERMES_PYRAMID_TRANSFORM);
  rootGroup.setAttribute("fill", "none");
  rootGroup.setAttribute("stroke", "currentColor");
  rootGroup.setAttribute("stroke-linecap", "butt");
  rootGroup.setAttribute("stroke-linejoin", "round");

  const ridgesGroup = document.createElementNS(SVG_NS, "g");
  ridgesGroup.setAttribute("stroke-width", "4");
  for (const points of HERMES_PYRAMID_RIDGES) {
    const polyline = document.createElementNS(SVG_NS, "polyline");
    polyline.setAttribute("points", points);
    ridgesGroup.appendChild(polyline);
  }
  rootGroup.appendChild(ridgesGroup);

  const spine = document.createElementNS(SVG_NS, "line");
  spine.setAttribute("x1", String(HERMES_PYRAMID_SPINE.x1));
  spine.setAttribute("y1", String(HERMES_PYRAMID_SPINE.y1));
  spine.setAttribute("x2", String(HERMES_PYRAMID_SPINE.x2));
  spine.setAttribute("y2", String(HERMES_PYRAMID_SPINE.y2));
  spine.setAttribute("stroke-width", String(HERMES_PYRAMID_SPINE.strokeWidth));
  rootGroup.appendChild(spine);

  const outline = document.createElementNS(SVG_NS, "polygon");
  outline.setAttribute("points", HERMES_PYRAMID_OUTLINE.points);
  outline.setAttribute("stroke-width", String(HERMES_PYRAMID_OUTLINE.strokeWidth));
  rootGroup.appendChild(outline);

  svg.appendChild(rootGroup);
  return svg;
}
