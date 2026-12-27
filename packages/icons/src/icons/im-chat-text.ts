import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M5.8 4.8h12.4a2.4 2.4 0 0 1 2.4 2.4v7.8a2.4 2.4 0 0 1-2.4 2.4H9.4l-4.4 2.8v-2.8a2.2 2.2 0 0 1-1.6-2.1V7.2a2.4 2.4 0 0 1 2.4-2.4Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M5.8 4.8h12.4a2.4 2.4 0 0 1 2.4 2.4v7.8a2.4 2.4 0 0 1-2.4 2.4H9.4l-4.4 2.8v-2.8a2.2 2.2 0 0 1-1.6-2.1V7.2a2.4 2.4 0 0 1 2.4-2.4Z"}],["path",{"d":"M8 9.6h8M8 12.8h5.2","strokeWidth":1.35}]];

export const ImChatTextIcon = /* @__PURE__ */ createHermesIcon(
  "im-chat-text",
  "ImChatTextIcon",
  TONE,
  STROKES,
);
