import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M6 17.5C6 10.5 10.5 6 17.5 6v11.5H6Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M6.8 17.2C7.2 11 11 7.2 17.2 6.8"}],["path",{"d":"M6.8 6.8h8.8M6.8 6.8v8.8","strokeWidth":1.25,"opacity":0.55}],["rect",{"x":"4.5","y":"15.2","width":"4","height":"4","rx":"1"}],["rect",{"x":"15.5","y":"4.8","width":"4","height":"4","rx":"1"}],["circle",{"cx":"6.8","cy":"6.8","r":"1.4","strokeWidth":1.35}]];

export const DocSvgIcon = /* @__PURE__ */ createHermesIcon(
  "doc-svg",
  "DocSvgIcon",
  TONE,
  STROKES,
);
