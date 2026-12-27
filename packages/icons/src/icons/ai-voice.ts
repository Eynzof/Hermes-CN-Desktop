import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"9","y":"3.5","width":"6","height":"10","rx":"3"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"9","y":"3.5","width":"6","height":"10","rx":"3"}],["path",{"d":"M6 11.2a6 6 0 0 0 12 0"}],["path",{"d":"M12 17.2v3.3M9 20.5h6"}]];

export const AiVoiceIcon = /* @__PURE__ */ createHermesIcon(
  "ai-voice",
  "AiVoiceIcon",
  TONE,
  STROKES,
);
