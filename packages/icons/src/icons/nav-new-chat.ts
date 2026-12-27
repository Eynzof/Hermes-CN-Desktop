import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M6 4.5h6.5v4.8a2 2 0 0 0 2 2h4.8v4.2a2.5 2.5 0 0 1-2.5 2.5h-5.6L7.6 20.2V18H6a2.5 2.5 0 0 1-2.5-2.5V7A2.5 2.5 0 0 1 6 4.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12.5 4.5H6A2.5 2.5 0 0 0 3.5 7v8.5A2.5 2.5 0 0 0 6 18h1.6v2.2L11.2 18h5.6a2.5 2.5 0 0 0 2.5-2.5v-4.2"}],["path",{"d":"M17.5 3.5v5.6M14.7 6.3h5.6"}]];

export const NavNewChatIcon = /* @__PURE__ */ createHermesIcon(
  "nav-new-chat",
  "NavNewChatIcon",
  TONE,
  STROKES,
);
