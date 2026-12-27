import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M12 3.5a6.2 6.2 0 0 0-3.8 11.1c.6.5 1 1.2 1.1 2h5.4c.1-.8.5-1.5 1.1-2A6.2 6.2 0 0 0 12 3.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M9.4 16.8c-.1-.9-.5-1.6-1.2-2.2a6.2 6.2 0 1 1 7.6 0c-.7.6-1.1 1.3-1.2 2.2"}],["path",{"d":"M9.5 16.8h5M10 19.6h4"}],["path",{"d":"M12 8.2v3.8M10.2 10l1.8-1.8 1.8 1.8","strokeWidth":1.35}]];

export const AiReasoningIcon = /* @__PURE__ */ createHermesIcon(
  "ai-reasoning",
  "AiReasoningIcon",
  TONE,
  STROKES,
);
