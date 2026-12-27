import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["path",{"d":"M3.5 5.5h5.2A3.3 3.3 0 0 1 12 8.8v10.7a2.6 2.6 0 0 0-2.6-2.2H3.5V5.5Z"}]];
const STROKES: readonly IconNodeElement[] = [["path",{"d":"M12 8.2A3.5 3.5 0 0 0 8.5 5H3.5v12.5h5.2a3.3 3.3 0 0 1 3.3 2"}],["path",{"d":"M12 8.2A3.5 3.5 0 0 1 15.5 5h5v12.5h-5.2a3.3 3.3 0 0 0-3.3 2"}],["path",{"d":"M12 8.2v11.3","strokeWidth":1.35}]];

export const NavDocsIcon = /* @__PURE__ */ createHermesIcon(
  "nav-docs",
  "NavDocsIcon",
  TONE,
  STROKES,
);
