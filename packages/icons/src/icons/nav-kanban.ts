import { createHermesIcon } from "../create-hermes-icon";
import type { IconNodeElement } from "../types";

const TONE: readonly IconNodeElement[] = [["rect",{"x":"5.75","y":"7","width":"3","height":"9.5","rx":"0.9"}],["rect",{"x":"10.5","y":"7","width":"3","height":"6","rx":"0.9"}],["rect",{"x":"15.25","y":"7","width":"3","height":"8","rx":"0.9"}]];
const STROKES: readonly IconNodeElement[] = [["rect",{"x":"3","y":"4","width":"18","height":"16","rx":"2.5"}],["rect",{"x":"5.75","y":"7","width":"3","height":"9.5","rx":"0.9","strokeWidth":1.35}],["rect",{"x":"10.5","y":"7","width":"3","height":"6","rx":"0.9","strokeWidth":1.35}],["rect",{"x":"15.25","y":"7","width":"3","height":"8","rx":"0.9","strokeWidth":1.35}]];

export const NavKanbanIcon = /* @__PURE__ */ createHermesIcon(
  "nav-kanban",
  "NavKanbanIcon",
  TONE,
  STROKES,
);
