import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["ellipse",{"cx":"12","cy":"6.2","rx":"7.5","ry":"2.7"}],["path",{"d":"M4.5 6.2v11.6c0 1.5 3.4 2.7 7.5 2.7s7.5-1.2 7.5-2.7V6.2c0 1.5-3.4 2.7-7.5 2.7S4.5 7.7 4.5 6.2Z"}]];
const STROKES: readonly IconNodeElement[] = [["ellipse",{"cx":"12","cy":"6.2","rx":"7.5","ry":"2.7"}],["path",{"d":"M4.5 6.2v11.6c0 1.5 3.4 2.7 7.5 2.7s7.5-1.2 7.5-2.7V6.2"}],["path",{"d":"M4.5 12c0 1.5 3.4 2.7 7.5 2.7s7.5-1.2 7.5-2.7","strokeWidth":1.35}]];

export const AiDatabaseIcon = /* @__PURE__ */ createHermesIcon(
  "ai-database",
  "AiDatabaseIcon",
  TONE,
  STROKES,
);
