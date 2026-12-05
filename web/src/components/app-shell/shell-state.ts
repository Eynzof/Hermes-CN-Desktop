import { atom } from "jotai";
import { readUiValue, subscribeUiStore, writeUiValue } from "@/lib/ui-store";

/** 和 stores/ui.ts 同一个做法：挂载时从 UI 存储读一次，之后跟着存储变化同步。 */
function persistedAtom<T>(read: () => T) {
  const baseAtom = atom<T>(read());
  baseAtom.onMount = (setValue) => {
    const sync = () => setValue(read());
    sync();
    return subscribeUiStore(sync);
  };
  return baseAtom;
}

// ── 侧栏宽度（可拖动） ─────────────────────────────────────────────────────

export const SIDEBAR_WIDTH_MIN = 200;
export const SIDEBAR_WIDTH_MAX = 400;
export const SIDEBAR_WIDTH_DEFAULT = 248;
/** 键盘方向键每次调整的幅度。 */
export const SIDEBAR_WIDTH_STEP = 16;

const SIDEBAR_WIDTH_KEY = "hermes-cn-ui.sidebarWidth";

/** 夹在允许范围内，并对齐 4px 网格。非数字一律回到默认宽度。 */
export function clampSidebarWidth(px: unknown): number {
  if (typeof px !== "number" || !Number.isFinite(px)) return SIDEBAR_WIDTH_DEFAULT;
  const snapped = Math.round(px / 4) * 4;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, snapped));
}

const sidebarWidthBaseAtom = persistedAtom<number>(() =>
  clampSidebarWidth(readUiValue<unknown>(SIDEBAR_WIDTH_KEY, SIDEBAR_WIDTH_DEFAULT)),
);

export const sidebarWidthAtom = atom(
  (get) => get(sidebarWidthBaseAtom),
  (_get, set, next: number) => {
    const width = clampSidebarWidth(next);
    set(sidebarWidthBaseAtom, width);
    writeUiValue(SIDEBAR_WIDTH_KEY, width);
  },
);

// ── 右侧面板插槽 ───────────────────────────────────────────────────────────

const RIGHT_PANEL_OPEN_KEY = "hermes-cn-ui.rightPanelOpen";

const rightPanelOpenBaseAtom = persistedAtom<boolean>(
  () => readUiValue<unknown>(RIGHT_PANEL_OPEN_KEY, true) !== false,
);

/** 右侧面板是否展开。只在有页面挂了 <RightPanel> 时才有意义。 */
export const rightPanelOpenAtom = atom(
  (get) => get(rightPanelOpenBaseAtom),
  (_get, set, next: boolean) => {
    set(rightPanelOpenBaseAtom, next);
    writeUiValue(RIGHT_PANEL_OPEN_KEY, next);
  },
);

/** 壳层提供的挂载点（AppShell 的右栏元素）。 */
export const rightPanelHostAtom = atom<HTMLElement | null>(null);

/** 当前挂上来的面板名称，例如「执行历史」；没有面板时为 null，右栏不占宽度。 */
export const rightPanelLabelAtom = atom<string | null>(null);
