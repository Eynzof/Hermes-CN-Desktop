import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M15.2 4.6a2.1 2.1 0 0 1 3 0l1.2 1.2a2.1 2.1 0 0 1 0 3L9.2 19l-4.7 1.1 1.1-4.7L15.2 4.6Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M15.2 4.6a2.1 2.1 0 0 1 3 0l1.2 1.2a2.1 2.1 0 0 1 0 3L9.2 19l-4.7 1.1 1.1-4.7L15.2 4.6Z"}],["path",{"d":"m13.6 6.2 4.2 4.2M13.5 20h6.5","strokeWidth":1.35}]];

export const ChatEditIcon = /* @__PURE__ */ createHermesIcon(
  "chat-edit",
  "ChatEditIcon",
  TONE,
  STROKES,
);
