import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"9","width":"17","height":"7.5","rx":"2"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M7 9V4.8a.8.8 0 0 1 .8-.8h8.4a.8.8 0 0 1 .8.8V9"}],["path",{"d":"M7 16.5H5.5a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v3.5a2 2 0 0 1-2 2H17"}],["rect",{"x":"7","y":"13.8","width":"10","height":"6.2","rx":"1"}],["circle",{"cx":"17.2","cy":"11.8","r":"0.7","fill":"currentColor","stroke":"none"}]];

export const ChatPrintIcon = /* @__PURE__ */ createHermesIcon(
  "chat-print",
  "ChatPrintIcon",
  TONE,
  STROKES,
);
