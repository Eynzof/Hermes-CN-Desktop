import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M6 5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v15.5l-6-3.6-6 3.6V5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M6 5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v15.5l-6-3.6-6 3.6V5Z"}],["path",{"d":"M12 7.8v4.8M9.6 10.2h4.8","strokeWidth":1.35}]];

export const ChatBookmarkIcon = /* @__PURE__ */ createHermesIcon(
  "chat-bookmark",
  "ChatBookmarkIcon",
  TONE,
  STROKES,
);
