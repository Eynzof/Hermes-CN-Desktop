import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"m8.2 5.2-4.4 4.3 4.4 4.3"}],["path",{"d":"M4.2 9.5h10.5a5 5 0 1 1 0 10H10"}]];

export const ChatUndoIcon = /* @__PURE__ */ createHermesIcon(
  "chat-undo",
  "ChatUndoIcon",
  TONE,
  STROKES,
);
