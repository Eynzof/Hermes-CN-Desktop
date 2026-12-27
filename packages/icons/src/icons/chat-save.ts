import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"7.2","y":"13.2","width":"9.6","height":"6.8","rx":"1"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M5.5 4h10.8l3.7 3.7V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5.5A1.5 1.5 0 0 1 5.5 4Z"}],["path",{"d":"M7.5 20v-5.8a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1V20M8 4v4.2a.8.8 0 0 0 .8.8h5.4a.8.8 0 0 0 .8-.8V4","strokeWidth":1.35}]];

export const ChatSaveIcon = /* @__PURE__ */ createHermesIcon(
  "chat-save",
  "ChatSaveIcon",
  TONE,
  STROKES,
);
