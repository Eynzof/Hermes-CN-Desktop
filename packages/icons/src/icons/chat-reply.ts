import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"m9 14-5-5 5-5"}],["path",{"d":"M20 19v-5a5 5 0 0 0-5-5H4"}]];

export const ChatReplyIcon = /* @__PURE__ */ createHermesIcon(
  "chat-reply",
  "ChatReplyIcon",
  TONE,
  STROKES,
);
