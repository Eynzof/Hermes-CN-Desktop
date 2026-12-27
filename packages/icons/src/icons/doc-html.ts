import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"8.5"}],["ellipse",{"cx":"12","cy":"12","rx":"3.8","ry":"8.5","strokeWidth":1.35}],["path",{"d":"M3.8 9.2h16.4M3.8 14.8h16.4","strokeWidth":1.3}]];

export const DocHtmlIcon = /* @__PURE__ */ createHermesIcon(
  "doc-html",
  "DocHtmlIcon",
  TONE,
  STROKES,
);
