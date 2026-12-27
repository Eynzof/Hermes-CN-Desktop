import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M14.6 6.2a4.4 4.4 0 0 0-5.2 5.6L4.5 16.7a1.8 1.8 0 1 0 2.6 2.6l4.9-4.9a4.4 4.4 0 0 0 5.6-5.2l-2.3 2.3-2.2-.8-.8-2.2 2.3-2.3Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M14.8 5.8a4.4 4.4 0 0 0-5.4 5.8l-4.8 4.8a1.9 1.9 0 1 0 2.7 2.7l4.8-4.8a4.4 4.4 0 0 0 5.8-5.4l-2.5 2.5-2.1-.7-.7-2.1 2.2-2.8Z"}]];

export const AiToolsIcon = /* @__PURE__ */ createHermesIcon(
  "ai-tools",
  "AiToolsIcon",
  TONE,
  STROKES,
);
