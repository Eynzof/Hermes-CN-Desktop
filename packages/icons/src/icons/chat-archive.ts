import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M4.5 8.5h15v9.2a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V8.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3","y":"4.2","width":"18","height":"4.3","rx":"1.4"}],["path",{"d":"M4.8 8.5v9.2a2 2 0 0 0 2 2h10.4a2 2 0 0 0 2-2V8.5"}],["path",{"d":"M9.8 12.6h4.4","strokeWidth":1.4}]];

export const ChatArchiveIcon = /* @__PURE__ */ createHermesIcon(
  "chat-archive",
  "ChatArchiveIcon",
  TONE,
  STROKES,
);
