import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M4 5.5a2 2 0 0 1 2-2h8.2a2 2 0 0 1 2 2v5.8a2 2 0 0 1-2 2H7.6L4 15.8V5.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M15.8 11.2V5.5a1.8 1.8 0 0 0-1.8-1.8H5.8A1.8 1.8 0 0 0 4 5.5v9.8l3.4-2.3h6.6a1.8 1.8 0 0 0 1.8-1.8Z"}],["path",{"d":"M18.2 8.8H19a1.8 1.8 0 0 1 1.8 1.8v9.4l-3.2-2.2H11a1.8 1.8 0 0 1-1.8-1.8v-.5","strokeWidth":1.35}]];

export const ImChatMultiIcon = /* @__PURE__ */ createHermesIcon(
  "im-chat-multi",
  "ImChatMultiIcon",
  TONE,
  STROKES,
);
