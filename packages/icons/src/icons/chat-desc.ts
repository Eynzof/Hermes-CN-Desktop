import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.5","width":"17","height":"15","rx":"2.2"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.5","width":"17","height":"15","rx":"2.2"}],["path",{"d":"M7.2 9h9.6M7.2 12.2h7.6M7.2 15.4h5.2","strokeWidth":1.35}]];

export const ChatDescIcon = /* @__PURE__ */ createHermesIcon(
  "chat-desc",
  "ChatDescIcon",
  TONE,
  STROKES,
);
