import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M7.5 5.4a1.2 1.2 0 0 1 1.8-1l10.2 6.6a1.2 1.2 0 0 1 0 2L9.3 19.6a1.2 1.2 0 0 1-1.8-1V5.4Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M7.5 5.4a1.2 1.2 0 0 1 1.8-1l10.2 6.6a1.2 1.2 0 0 1 0 2L9.3 19.6a1.2 1.2 0 0 1-1.8-1V5.4Z"}]];

export const ChatPlayIcon = /* @__PURE__ */ createHermesIcon(
  "chat-play",
  "ChatPlayIcon",
  TONE,
  STROKES,
);
