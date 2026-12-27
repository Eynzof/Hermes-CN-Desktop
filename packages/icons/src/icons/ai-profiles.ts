import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"4","y":"9.5","width":"12.5","height":"10","rx":"2"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"4","y":"9.5","width":"12.5","height":"10","rx":"2"}],["path",{"d":"M7.5 9.5V7a2 2 0 0 1 2-2H18a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-1.5"}],["path",{"d":"M7.2 13.5h6M7.2 16.2h3.8","strokeWidth":1.35}]];

export const AiProfilesIcon = /* @__PURE__ */ createHermesIcon(
  "ai-profiles",
  "AiProfilesIcon",
  TONE,
  STROKES,
);
