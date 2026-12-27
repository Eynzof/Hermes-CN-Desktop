import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"9","y":"9","width":"6","height":"6","rx":"1"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"6","y":"6","width":"12","height":"12","rx":"2.4"}],["rect",{"x":"9","y":"9","width":"6","height":"6","rx":"1","strokeWidth":1.35}],["path",{"d":"M9.5 3.2V6M14.5 3.2V6M9.5 18v2.8M14.5 18v2.8M3.2 9.5H6M3.2 14.5H6M18 9.5h2.8M18 14.5h2.8","strokeWidth":1.35}]];

export const AiModelIcon = /* @__PURE__ */ createHermesIcon(
  "ai-model",
  "AiModelIcon",
  TONE,
  STROKES,
);
