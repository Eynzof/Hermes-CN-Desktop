import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M14.7 4.2h3.8a2 2 0 0 1 2 2v11.6a2 2 0 0 1-2 2h-3.8V4.2Z"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.2","width":"17","height":"15.6","rx":"2.4"}],["path",{"d":"M14.7 4.2v15.6","strokeWidth":1.35}]];

export const ChatPreviewRailIcon = /* @__PURE__ */ createHermesIcon(
  "chat-preview-rail",
  "ChatPreviewRailIcon",
  TONE,
  STROKES,
);
