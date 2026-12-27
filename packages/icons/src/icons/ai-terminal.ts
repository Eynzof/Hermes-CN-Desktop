import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.5","width":"17","height":"15","rx":"2.5"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.5","width":"17","height":"15","rx":"2.5"}],["path",{"d":"m7.5 9.5 2.8 2.5-2.8 2.5"}],["path",{"d":"M12.2 14.5h4.3","strokeWidth":1.35}]];

export const AiTerminalIcon = /* @__PURE__ */ createHermesIcon(
  "ai-terminal",
  "AiTerminalIcon",
  TONE,
  STROKES,
);
