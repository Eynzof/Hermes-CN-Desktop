import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"m4 17.5 4.4-4.4a1.5 1.5 0 0 1 2.1 0l2.2 2.2 1.8-1.8a1.5 1.5 0 0 1 2.1 0L19.5 16.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12.5 4.5H6a2.2 2.2 0 0 0-2.2 2.2v11.1A2.2 2.2 0 0 0 6 20h11.3a2.2 2.2 0 0 0 2.2-2.2v-6.3"}],["path",{"d":"m4 17.2 4.3-4.2a1.4 1.4 0 0 1 2 0l2.4 2.4 1.8-1.7a1.4 1.4 0 0 1 2 0L19.3 16.5","strokeWidth":1.35}],["circle",{"cx":"8.2","cy":"8.8","r":"1.1","fill":"currentColor","stroke":"none"}],["path",{"d":"M17.8 3.5v5.4M15.1 6.2h5.4"}]];

export const ChatImageAddIcon = /* @__PURE__ */ createHermesIcon(
  "chat-image-add",
  "ChatImageAddIcon",
  TONE,
  STROKES,
);
