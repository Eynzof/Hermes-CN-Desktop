import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3","y":"8.5","width":"18","height":"7","rx":"3.5"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"7.2","cy":"12","r":"1.2","fill":"currentColor","stroke":"none"}],["circle",{"cx":"12","cy":"12","r":"1.2","fill":"currentColor","stroke":"none"}],["circle",{"cx":"16.8","cy":"12","r":"1.2","fill":"currentColor","stroke":"none"}]];

export const ChatMoreIcon = /* @__PURE__ */ createHermesIcon(
  "chat-more",
  "ChatMoreIcon",
  TONE,
  STROKES,
);
