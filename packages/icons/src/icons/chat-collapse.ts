import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M14.2 4.2V9.2H19.2M19.8 3.6l-5.6 5.6"}],["path",{"d":"M9.8 19.8V14.8H4.8M4.2 20.4l5.6-5.6"}]];

export const ChatCollapseIcon = /* @__PURE__ */ createHermesIcon(
  "chat-collapse",
  "ChatCollapseIcon",
  TONE,
  STROKES,
);
