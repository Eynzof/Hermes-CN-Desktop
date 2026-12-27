import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M5.5 4.2h3.8v15.6H5.5a2 2 0 0 1-2-2V6.2a2 2 0 0 1 2-2Z"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"4.2","width":"17","height":"15.6","rx":"2.4"}],["path",{"d":"M9.3 4.2v15.6","strokeWidth":1.35}],["path",{"d":"m15.4 9.5-2.5 2.5 2.5 2.5","strokeWidth":1.4}]];

export const ChatSidebarCloseIcon = /* @__PURE__ */ createHermesIcon(
  "chat-sidebar-close",
  "ChatSidebarCloseIcon",
  TONE,
  STROKES,
);
