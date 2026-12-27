export const RAIL_NAV_ORDER_STORAGE_KEY = "hermes.shell.rail-nav-order.v1";

export type RailNavItemId =
  | "chats"
  | "agents"
  | "groups"
  | "projects"
  | "kanban"
  | "artifacts"
  | "config"
  | "advanced";

export const RAIL_NAV_WORKBENCH_IDS: readonly RailNavItemId[] = [
  "chats",
  "agents",
  "groups",
  "projects",
  "kanban",
  "artifacts",
];

export const RAIL_NAV_SYSTEM_IDS: readonly RailNavItemId[] = [
  "config",
  "advanced",
];

export const RAIL_NAV_DEFAULT_ORDER: readonly RailNavItemId[] = [
  ...RAIL_NAV_WORKBENCH_IDS,
  ...RAIL_NAV_SYSTEM_IDS,
];

const VALID_IDS = new Set<string>(RAIL_NAV_DEFAULT_ORDER);

function isRailNavItemId(value: unknown): value is RailNavItemId {
  return typeof value === "string" && VALID_IDS.has(value);
}

/**
 * Normalize a persisted rail order so unknown/stale IDs are dropped and any
 * newly introduced items are appended in default order without duplicates.
 */
export function normalizeRailNavOrder(raw: unknown): RailNavItemId[] {
  if (!Array.isArray(raw)) return [...RAIL_NAV_DEFAULT_ORDER];
  const seen = new Set<RailNavItemId>();
  const out: RailNavItemId[] = [];
  for (const item of raw) {
    if (isRailNavItemId(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  for (const fallback of RAIL_NAV_DEFAULT_ORDER) {
    if (!seen.has(fallback)) {
      seen.add(fallback);
      out.push(fallback);
    }
  }
  return out;
}

export function isDefaultRailNavOrder(order: readonly RailNavItemId[]): boolean {
  if (order.length !== RAIL_NAV_DEFAULT_ORDER.length) return false;
  return RAIL_NAV_DEFAULT_ORDER.every((id, index) => order[index] === id);
}

export function readRailNavOrder(): RailNavItemId[] {
  if (typeof window === "undefined") return [...RAIL_NAV_DEFAULT_ORDER];
  try {
    const raw = window.localStorage.getItem(RAIL_NAV_ORDER_STORAGE_KEY);
    if (!raw) return [...RAIL_NAV_DEFAULT_ORDER];
    return normalizeRailNavOrder(JSON.parse(raw));
  } catch {
    return [...RAIL_NAV_DEFAULT_ORDER];
  }
}

export function writeRailNavOrder(order: readonly RailNavItemId[]): RailNavItemId[] {
  const normalized = normalizeRailNavOrder(order);
  if (typeof window === "undefined") return normalized;
  try {
    if (isDefaultRailNavOrder(normalized)) {
      window.localStorage.removeItem(RAIL_NAV_ORDER_STORAGE_KEY);
    } else {
      window.localStorage.setItem(RAIL_NAV_ORDER_STORAGE_KEY, JSON.stringify(normalized));
    }
  } catch {
    // Ignore quota / private mode storage errors.
  }
  return normalized;
}

export function reorderRailNavIds(
  current: readonly RailNavItemId[],
  activeId: RailNavItemId,
  overId: RailNavItemId,
): RailNavItemId[] | null {
  if (activeId === overId) return null;
  const from = current.indexOf(activeId);
  const to = current.indexOf(overId);
  if (from < 0 || to < 0 || from === to) return null;
  const next = [...current];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function resetRailNavOrder(): RailNavItemId[] {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(RAIL_NAV_ORDER_STORAGE_KEY);
    } catch {}
  }
  return [...RAIL_NAV_DEFAULT_ORDER];
}

/**
 * Determine whether a visual section divider should be drawn immediately before
 * `itemId` at `index`: only when all workbench items sit above all system items
 * (the default split boundary) so custom mixed orders stay visually clean.
 */
export function shouldShowRailGroupDividerBefore(
  order: readonly RailNavItemId[],
  index: number,
): boolean {
  if (index <= 0 || index >= order.length) return false;
  const prev = order[index - 1];
  const curr = order[index];
  const isSystem = (id: RailNavItemId) => id === "config" || id === "advanced";
  if (isSystem(prev) || !isSystem(curr)) return false;
  // Ensure every item before `index` is workbench and every item from `index` onward is system.
  for (let i = 0; i < index; i += 1) {
    if (isSystem(order[i])) return false;
  }
  for (let i = index; i < order.length; i += 1) {
    if (!isSystem(order[i])) return false;
  }
  return true;
}

export function __resetRailNavOrderForTests(): void {
  resetRailNavOrder();
}
