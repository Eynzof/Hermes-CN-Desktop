import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M14.8 4.2H19.8V9.2M19.8 4.2l-5.6 5.6"}],["path",{"d":"M9.2 19.8H4.2V14.8M4.2 19.8l5.6-5.6"}]];

export const ChatExpandIcon = /* @__PURE__ */ createHermesIcon(
  "chat-expand",
  "ChatExpandIcon",
  TONE,
  STROKES,
);
