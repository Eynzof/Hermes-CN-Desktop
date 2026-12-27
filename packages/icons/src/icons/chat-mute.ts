import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M4 9.6h3.2l4.8-3.8v12.4l-4.8-3.8H4a1 1 0 0 1-1-1v-2.8a1 1 0 0 1 1-1Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4 9.6h3.2l4.8-3.8v12.4l-4.8-3.8H4a1 1 0 0 1-1-1v-2.8a1 1 0 0 1 1-1Z"}],["path",{"d":"m16 9.6 4.6 4.8M20.6 9.6 16 14.4","strokeWidth":1.4}]];

export const ChatMuteIcon = /* @__PURE__ */ createHermesIcon(
  "chat-mute",
  "ChatMuteIcon",
  TONE,
  STROKES,
);
