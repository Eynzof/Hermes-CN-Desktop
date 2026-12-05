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

// ── 面板宽度（左侧栏、右侧面板都可拖动） ───────────────────────────────

export interface PanelWidthLimits {
  min: number;
  max: number;
  /** 双击复位、存储里的值不可用时的宽度。 */
  fallback: number;
  /** 键盘方向键每次调整的幅度。 */
  step: number;
}

export const SIDEBAR_WIDTH: PanelWidthLimits = { min: 200, max: 400, fallback: 248, step: 16 };
export const RIGHT_PANEL_WIDTH: PanelWidthLimits = { min: 320, max: 560, fallback: 360, step: 16 };

// 旧名字，测试和其他调用方在用。
export const SIDEBAR_WIDTH_MIN = SIDEBAR_WIDTH.min;
export const SIDEBAR_WIDTH_MAX = SIDEBAR_WIDTH.max;
export const SIDEBAR_WIDTH_DEFAULT = SIDEBAR_WIDTH.fallback;
export const SIDEBAR_WIDTH_STEP = SIDEBAR_WIDTH.step;

/** 夹在允许范围内，并对齐 4px 网格。非数字一律回到默认宽度。 */
export function clampPanelWidth(px: unknown, limits: PanelWidthLimits): number {
  if (typeof px !== "number" || !Number.isFinite(px)) return limits.fallback;
  const snapped = Math.round(px / 4) * 4;
  return Math.min(limits.max, Math.max(limits.min, snapped));
}

export function clampSidebarWidth(px: unknown): number {
  return clampPanelWidth(px, SIDEBAR_WIDTH);
}

function persistedWidthAtom(key: string, limits: PanelWidthLimits) {
  const baseAtom = persistedAtom<number>(() => clampPanelWidth(readUiValue<unknown>(key, limits.fallback), limits));
  return atom(
    (get) => get(baseAtom),
    (_get, set, next: number) => {
      const width = clampPanelWidth(next, limits);
      set(baseAtom, width);
      writeUiValue(key, width);
    },
  );
}

export const sidebarWidthAtom = persistedWidthAtom("hermes-cn-ui.sidebarWidth", SIDEBAR_WIDTH);
export const rightPanelWidthAtom = persistedWidthAtom("hermes-cn-ui.rightPanelWidth", RIGHT_PANEL_WIDTH);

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
