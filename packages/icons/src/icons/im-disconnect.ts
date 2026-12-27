import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M11.2 6.8 17.2 12.8l1-1a4.24 4.24 0 0 0-6-6l-1 1Z"}],["path",{"d":"M12.8 17.2 6.8 11.2l-1 1a4.24 4.24 0 0 0 6 6l1-1Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M18.2 5.8 20.2 3.8M3.8 20.2l2-2"}],["path",{"d":"M11.2 6.8 17.2 12.8l1-1a4.24 4.24 0 0 0-6-6l-1 1Z"}],["path",{"d":"M12.8 17.2 6.8 11.2l-1 1a4.24 4.24 0 0 0 6 6l1-1Z"}],["path",{"d":"m8.6 13 1.6-1.6M11 15.4l1.6-1.6","strokeWidth":1.35}]];

export const ImDisconnectIcon = /* @__PURE__ */ createHermesIcon(
  "im-disconnect",
  "ImDisconnectIcon",
  TONE,
  STROKES,
);
