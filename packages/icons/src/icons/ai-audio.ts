import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"13","width":"3.5","height":"6","rx":"1.4"}],["rect",{"x":"17","y":"13","width":"3.5","height":"6","rx":"1.4"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4.5 14v-2a7.5 7.5 0 0 1 15 0v2"}],["rect",{"x":"3.5","y":"13","width":"3.5","height":"6","rx":"1.4"}],["rect",{"x":"17","y":"13","width":"3.5","height":"6","rx":"1.4"}]];

export const AiAudioIcon = /* @__PURE__ */ createHermesIcon(
  "ai-audio",
  "AiAudioIcon",
  TONE,
  STROKES,
);
