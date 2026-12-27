import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M4 9.6h3.2l4.8-3.8v12.4l-4.8-3.8H4a1 1 0 0 1-1-1v-2.8a1 1 0 0 1 1-1Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4 9.6h3.2l4.8-3.8v12.4l-4.8-3.8H4a1 1 0 0 1-1-1v-2.8a1 1 0 0 1 1-1Z"}],["path",{"d":"M15.6 9.3a4 4 0 0 1 0 5.4M18.2 6.8a7.4 7.4 0 0 1 0 10.4","strokeWidth":1.35}]];

export const ChatSpeakerIcon = /* @__PURE__ */ createHermesIcon(
  "chat-speaker",
  "ChatSpeakerIcon",
  TONE,
  STROKES,
);
