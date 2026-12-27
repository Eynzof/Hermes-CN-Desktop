import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["circle",{"cx":"6.5","cy":"6","r":"2.2"}],["circle",{"cx":"17.5","cy":"6","r":"2.2"}],["circle",{"cx":"12","cy":"18","r":"2.2"}]];
const STROKES: readonly IconNodeElement[] = [["circle",{"cx":"6.5","cy":"6","r":"2.2"}],["circle",{"cx":"17.5","cy":"6","r":"2.2"}],["circle",{"cx":"12","cy":"18","r":"2.2"}],["path",{"d":"M6.5 8.2v1.3a2.5 2.5 0 0 0 2.5 2.5h6a2.5 2.5 0 0 0 2.5-2.5V8.2M12 12v3.8"}]];

export const ChatForkIcon = /* @__PURE__ */ createHermesIcon(
  "chat-fork",
  "ChatForkIcon",
  TONE,
  STROKES,
);
