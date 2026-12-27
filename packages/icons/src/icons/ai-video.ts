import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3","y":"6.5","width":"12.5","height":"11","rx":"2.2"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3","y":"6.5","width":"12.5","height":"11","rx":"2.2"}],["path",{"d":"m15.5 10.4 4.8-2.6a.7.7 0 0 1 1 .6v7.2a.7.7 0 0 1-1 .6l-4.8-2.6"}]];

export const AiVideoIcon = /* @__PURE__ */ createHermesIcon(
  "ai-video",
  "AiVideoIcon",
  TONE,
  STROKES,
);
