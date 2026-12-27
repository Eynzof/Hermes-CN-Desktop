import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"m19.5 11.2-7.8 7.8a4.5 4.5 0 0 1-6.4-6.4l8.3-8.3a3 3 0 0 1 4.2 4.2l-8 8a1.5 1.5 0 0 1-2.1-2.1l7.1-7.1"}]];

export const ChatAttachIcon = /* @__PURE__ */ createHermesIcon(
  "chat-attach",
  "ChatAttachIcon",
  TONE,
  STROKES,
);
