import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"m14.2 4.2 5.6 5.6-1.4 1.4-2.1-.7-3.4 3.4.5 2.4-1.3 1.3-5.7-5.7 1.3-1.3 2.4.5 3.4-3.4-.7-2.1 1.4-1.4Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"m14.2 4.2 5.6 5.6-1.4 1.4-2.1-.7-3.4 3.4.5 2.4-1.3 1.3-5.7-5.7 1.3-1.3 2.4.5 3.4-3.4-.7-2.1 1.4-1.4Z"}],["path",{"d":"M9.2 14.8 4.2 19.8"}]];

export const ChatPinIcon = /* @__PURE__ */ createHermesIcon(
  "chat-pin",
  "ChatPinIcon",
  TONE,
  STROKES,
);
