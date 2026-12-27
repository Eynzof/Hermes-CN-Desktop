import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"6","y":"4.8","width":"4.2","height":"14.4","rx":"1.4"}],["rect",{"x":"13.8","y":"4.8","width":"4.2","height":"14.4","rx":"1.4"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"6","y":"4.8","width":"4.2","height":"14.4","rx":"1.4"}],["rect",{"x":"13.8","y":"4.8","width":"4.2","height":"14.4","rx":"1.4"}]];

export const ChatPauseIcon = /* @__PURE__ */ createHermesIcon(
  "chat-pause",
  "ChatPauseIcon",
  TONE,
  STROKES,
);
