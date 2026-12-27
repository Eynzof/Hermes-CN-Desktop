import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M20.2 3.8 14.5 20.2 10.6 13.4 3.8 9.5 20.2 3.8Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M20.2 3.8 14.5 20.2 10.6 13.4 3.8 9.5 20.2 3.8Z"}],["path",{"d":"m20.2 3.8-9.6 9.6","strokeWidth":1.35}]];

export const ChatSendIcon = /* @__PURE__ */ createHermesIcon(
  "chat-send",
  "ChatSendIcon",
  TONE,
  STROKES,
);
