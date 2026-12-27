import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"m14.2 4.2 5.6 5.6-1.4 1.4-2.1-.7-2.6 2.6-3.5-3.5 2.6-2.6-.7-2.1 2.1-.7Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"m3.5 3.5 17 17"}],["path",{"d":"m12.8 5.6 1.4-1.4 5.6 5.6-1.4 1.4-2.1-.7-1.6 1.6"}],["path",{"d":"m9.4 10.8-1.7-.4-1.3 1.3 5.7 5.7 1.3-1.3-.4-1.7M9.2 14.8 4.2 19.8"}]];

export const ChatPinOffIcon = /* @__PURE__ */ createHermesIcon(
  "chat-pin-off",
  "ChatPinOffIcon",
  TONE,
  STROKES,
);
