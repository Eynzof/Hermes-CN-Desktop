import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"m12 3.6 2.5 5.1 5.6.8-4.1 4 1 5.6-5-2.6-5 2.6 1-5.6-4.1-4 5.6-.8L12 3.6Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"m12 3.6 2.5 5.1 5.6.8-4.1 4 1 5.6-5-2.6-5 2.6 1-5.6-4.1-4 5.6-.8L12 3.6Z"}]];

export const ChatStarIcon = /* @__PURE__ */ createHermesIcon(
  "chat-star",
  "ChatStarIcon",
  TONE,
  STROKES,
);
