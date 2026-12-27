import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"3.5","width":"7.2","height":"9.2","rx":"1.8"}],["rect",{"x":"13.3","y":"11.3","width":"7.2","height":"9.2","rx":"1.8"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3.5","y":"3.5","width":"7.2","height":"9.2","rx":"1.8"}],["rect",{"x":"13.3","y":"3.5","width":"7.2","height":"5.2","rx":"1.8"}],["rect",{"x":"13.3","y":"11.3","width":"7.2","height":"9.2","rx":"1.8"}],["rect",{"x":"3.5","y":"15.3","width":"7.2","height":"5.2","rx":"1.8"}]];

export const NavWorkbenchIcon = /* @__PURE__ */ createHermesIcon(
  "nav-workbench",
  "NavWorkbenchIcon",
  TONE,
  STROKES,
);
