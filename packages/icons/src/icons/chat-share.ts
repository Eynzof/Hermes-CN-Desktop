import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M4.5 12v6.2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V12H4.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 14.5V4m0 0L8.2 7.8M12 4l3.8 3.8"}],["path",{"d":"M4.5 13v5a2.2 2.2 0 0 0 2.2 2.2h10.6a2.2 2.2 0 0 0 2.2-2.2v-5"}]];

export const ChatShareIcon = /* @__PURE__ */ createHermesIcon(
  "chat-share",
  "ChatShareIcon",
  TONE,
  STROKES,
);
