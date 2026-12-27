import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M12 3.2 19.6 7.6 12 12 4.4 7.6 12 3.2Z","opacity":0.58}],["path",{"d":"M12 12 19.6 7.6v8.8L12 20.8V12Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 3.2 19.6 7.6v8.8L12 20.8 4.4 16.4V7.6L12 3.2Z"}],["path",{"d":"M4.4 7.6 12 12l7.6-4.4M12 12v8.8","strokeWidth":1.35}],["path",{"d":"M8.2 5.4 15.8 9.8","strokeWidth":1.25,"opacity":0.5}]];

export const NavArtifactsIcon = /* @__PURE__ */ createHermesIcon(
  "nav-artifacts",
  "NavArtifactsIcon",
  TONE,
  STROKES,
);
