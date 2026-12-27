import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"3.6"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"12","cy":"12","r":"3.6"}],["path",{"d":"M15.6 8.4v4.2a2.4 2.4 0 0 0 4.8 0V12a8.4 8.4 0 1 0-3.2 6.6"}]];

export const ChatMentionIcon = /* @__PURE__ */ createHermesIcon(
  "chat-mention",
  "ChatMentionIcon",
  TONE,
  STROKES,
);
