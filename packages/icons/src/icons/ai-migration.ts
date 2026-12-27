import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"5","width":"7.2","height":"9","rx":"1.8"}],["rect",{"x":"13.3","y":"10","width":"7.2","height":"9","rx":"1.8"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"5","width":"7.2","height":"9","rx":"1.8"}],["rect",{"x":"13.3","y":"10","width":"7.2","height":"9","rx":"1.8"}],["path",{"d":"M13 6.5h4.2l-1.5-1.5M17.2 6.5 15.7 8","strokeWidth":1.35}],["path",{"d":"M11 17.5H6.8l1.5 1.5M6.8 17.5 8.3 16","strokeWidth":1.35}]];

export const AiMigrationIcon = /* @__PURE__ */ createHermesIcon(
  "ai-migration",
  "AiMigrationIcon",
  TONE,
  STROKES,
);
