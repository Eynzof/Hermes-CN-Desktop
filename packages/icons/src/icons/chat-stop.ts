import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"5.5","y":"5.5","width":"13","height":"13","rx":"2.8"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"5.5","y":"5.5","width":"13","height":"13","rx":"2.8"}],["rect",{"x":"9.5","y":"9.5","width":"5","height":"5","rx":"1","fill":"currentColor","stroke":"none","opacity":0.72}]];

export const ChatStopIcon = /* @__PURE__ */ createHermesIcon(
  "chat-stop",
  "ChatStopIcon",
  TONE,
  STROKES,
);
