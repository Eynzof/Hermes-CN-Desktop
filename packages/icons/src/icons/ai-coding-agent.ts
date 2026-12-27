import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.5","width":"17","height":"15","rx":"2.5"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.5","width":"17","height":"15","rx":"2.5"}],["path",{"d":"m9.2 9.5-2.5 2.5 2.5 2.5M14.8 9.5l2.5 2.5-2.5 2.5","strokeWidth":1.4}],["path",{"d":"m13 8.8-2 6.4","strokeWidth":1.3}]];

export const AiCodingAgentIcon = /* @__PURE__ */ createHermesIcon(
  "ai-coding-agent",
  "AiCodingAgentIcon",
  TONE,
  STROKES,
);
