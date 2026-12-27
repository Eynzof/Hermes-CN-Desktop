import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M4.5 8.5h15v9.2a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V8.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3","y":"4.2","width":"18","height":"4.3","rx":"1.4"}],["path",{"d":"M4.8 8.5v9.2a2 2 0 0 0 2 2h2.2M19.2 8.5v9.2a2 2 0 0 1-2 2H15"}],["path",{"d":"M12 19.8v-7.2m0 0-2.6 2.6M12 12.6l2.6 2.6","strokeWidth":1.4}]];

export const ChatUnarchiveIcon = /* @__PURE__ */ createHermesIcon(
  "chat-unarchive",
  "ChatUnarchiveIcon",
  TONE,
  STROKES,
);
