import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"10.8","cy":"10.8","r":"6.8"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"10.8","cy":"10.8","r":"6.8"}],["path",{"d":"m15.8 15.8 4.4 4.4"}]];

export const ChatSearchIcon = /* @__PURE__ */ createHermesIcon(
  "chat-search",
  "ChatSearchIcon",
  TONE,
  STROKES,
);
