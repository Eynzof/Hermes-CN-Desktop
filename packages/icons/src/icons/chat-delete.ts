import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M6 7h12l-.9 11.5a2 2 0 0 1-2 1.8H8.9a2 2 0 0 1-2-1.8L6 7Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M4 7h16M9.2 7V5.2A1.2 1.2 0 0 1 10.4 4h3.2a1.2 1.2 0 0 1 1.2 1.2V7"}],["path",{"d":"M6.2 7 7 18.4a2 2 0 0 0 2 1.8h6a2 2 0 0 0 2-1.8L17.8 7"}],["path",{"d":"M10.2 10.8v5.5M13.8 10.8v5.5","strokeWidth":1.35}]];

export const ChatDeleteIcon = /* @__PURE__ */ createHermesIcon(
  "chat-delete",
  "ChatDeleteIcon",
  TONE,
  STROKES,
);
