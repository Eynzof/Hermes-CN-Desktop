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

// ── 右侧面板标签页 ─────────────────────────────────────────────────────────
// 所有「放在聊天旁边」的内容共用右栏，做成标签页（规格 §1）。页面用
// <RightPanel tab="…"> 挂内容；只有挂上来的标签才显示，顺序固定按下表。

export type RightPanelTabId = "activity" | "terminal" | "files" | "preview";

/** 标签页的固定顺序。终端、文件、网页预览先留位置，等页面挂上内容才出现。 */
export const RIGHT_PANEL_TAB_ORDER: readonly RightPanelTabId[] = ["activity", "terminal", "files", "preview"];

export interface RightPanelTabEntry {
  label: string;
}

/** 当前挂上来的标签页（页面卸载时自动移除）。 */
export const rightPanelTabsAtom = atom<Partial<Record<RightPanelTabId, RightPanelTabEntry>>>({});

/** 已挂标签页，按固定顺序。 */
export const rightPanelTabListAtom = atom((get) => {
  const tabs = get(rightPanelTabsAtom);
  return RIGHT_PANEL_TAB_ORDER.flatMap((id) => {
    const entry = tabs[id];
    return entry ? [{ id, label: entry.label }] : [];
  });
});

const RIGHT_PANEL_TAB_KEY = "hermes-cn-ui.rightPanelTab";

function isRightPanelTabId(value: unknown): value is RightPanelTabId {
  return typeof value === "string" && (RIGHT_PANEL_TAB_ORDER as readonly string[]).includes(value);
}

const rightPanelTabChoiceBaseAtom = persistedAtom<RightPanelTabId>(() => {
  const stored = readUiValue<unknown>(RIGHT_PANEL_TAB_KEY, "activity");
  return isRightPanelTabId(stored) ? stored : "activity";
});

/**
 * 当前标签页。用户上次选的标签如果这一页没挂，就落到第一个已挂的标签；
 * 写入时记住用户的选择。
 */
export const rightPanelActiveTabAtom = atom(
  (get): RightPanelTabId | null => {
    const list = get(rightPanelTabListAtom);
    if (list.length === 0) return null;
    const choice = get(rightPanelTabChoiceBaseAtom);
    return list.some((tab) => tab.id === choice) ? choice : list[0].id;
  },
  (_get, set, next: RightPanelTabId) => {
    set(rightPanelTabChoiceBaseAtom, next);
    writeUiValue(RIGHT_PANEL_TAB_KEY, next);
  },
);

/** 壳层为每个已挂标签页提供的挂载点。 */
export const rightPanelHostsAtom = atom<Partial<Record<RightPanelTabId, HTMLElement>>>({});

/** 当前标签页的名称，例如「执行历史」；没有标签页时为 null，右栏不占宽度。 */
export const rightPanelLabelAtom = atom((get) => {
  const active = get(rightPanelActiveTabAtom);
  return active ? (get(rightPanelTabsAtom)[active]?.label ?? null) : null;
});

/**
 * 放大：右栏盖住聊天列，Esc 或「还原」回来。不持久化：
 * 换页、收起面板、页面卸掉所有标签时都回到普通状态。
 */
export const rightPanelMaximizedAtom = atom(false);
