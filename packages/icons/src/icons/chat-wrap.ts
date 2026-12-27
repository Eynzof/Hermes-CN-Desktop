import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4 6.2h16M4 11.8h12.8a2.8 2.8 0 0 1 0 5.6H12.5"}],["path",{"d":"m14.8 15-2.4 2.4 2.4 2.4","strokeWidth":1.35}],["path",{"d":"M4 17.4h5","strokeWidth":1.35}]];

export const ChatWrapIcon = /* @__PURE__ */ createHermesIcon(
  "chat-wrap",
  "ChatWrapIcon",
  TONE,
  STROKES,
);
