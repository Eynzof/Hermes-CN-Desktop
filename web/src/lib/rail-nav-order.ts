export const RAIL_NAV_ORDER_STORAGE_KEY = "hermes.shell.rail-nav-order.v1";
export const RAIL_NAV_CONFIG_STORAGE_KEY = "hermes.shell.rail-nav-config.v2";

export type RailWorkbenchItemId = "chats" | "agents" | "groups" | "artifacts" | "kanban";
export type RailSystemItemId = "config" | "advanced";
export type RailCoreItemId = RailWorkbenchItemId | RailSystemItemId;

export const PINNABLE_RAIL_SHORTCUT_IDS = [
  // 配置 (Config)
  "capabilities",
  "models",
  "memory",
  "web",
  "browser",
  "computer-use",
  "vision",
  "image-gen",
  "voice",
  "skills",
  "mcp",
  "plugins",
  "coding-agents",
  "im",
  "mobile-access",
  "cron",
  "profiles",
  "soul",
  "backup",
  "config-migration",
  // 高级 (Advanced)
  "common",
  "theme",
  "notifications",
  "security",
  "connection",
  "background",
  "kernel",
  "config-params",
  "env-vars",
  "analytics",
  "health",
  "env",
  "logs",
  "debug",
  "console",
  "updates",
  "about",
] as const;

export type RailShortcutId = (typeof PINNABLE_RAIL_SHORTCUT_IDS)[number];
export type RailShortcutItemId = `shortcut:${RailShortcutId}`;
export type RailNavItemId = RailCoreItemId | RailShortcutItemId;

export const RAIL_NAV_WORKBENCH_IDS: readonly RailWorkbenchItemId[] = [
  "chats",
  "agents",
  "groups",
  "artifacts",
  "kanban",
];

export const RAIL_NAV_DEFAULT_PINNED_SHORTCUT_IDS: readonly RailShortcutId[] = [
  "models",
  "skills",
  "im",
  "profiles",
  "mcp",
];

export const RAIL_NAV_SYSTEM_IDS: readonly RailSystemItemId[] = [
  "config",
  "advanced",
];

export const RAIL_NAV_CORE_DEFAULT_ORDER: readonly RailCoreItemId[] = [
  ...RAIL_NAV_WORKBENCH_IDS,
  ...RAIL_NAV_SYSTEM_IDS,
];

export function toRailShortcutItemId(id: RailShortcutId): RailShortcutItemId {
  return `shortcut:${id}`;
}

export const RAIL_NAV_DEFAULT_ORDER: readonly RailNavItemId[] = [
  ...RAIL_NAV_WORKBENCH_IDS,
  ...RAIL_NAV_DEFAULT_PINNED_SHORTCUT_IDS.map(toRailShortcutItemId),
  ...RAIL_NAV_SYSTEM_IDS,
];

export interface RailNavConfigV2 {
  version: 2;
  order: RailNavItemId[];
  pinned: RailShortcutId[];
}

const VALID_CORE_IDS = new Set<string>(RAIL_NAV_CORE_DEFAULT_ORDER);
const VALID_SHORTCUT_IDS = new Set<string>(PINNABLE_RAIL_SHORTCUT_IDS);
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeRailNavConfigChanges(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isRailShortcutId(value: unknown): value is RailShortcutId {
  return typeof value === "string" && VALID_SHORTCUT_IDS.has(value);
}

export function parseRailShortcutItemId(value: unknown): RailShortcutId | null {
  if (typeof value !== "string" || !value.startsWith("shortcut:")) return null;
  const raw = value.slice("shortcut:".length);
  return isRailShortcutId(raw) ? raw : null;
}

export function isRailShortcutItemId(value: unknown): value is RailShortcutItemId {
  return parseRailShortcutItemId(value) !== null;
}

function isRailCoreItemId(value: unknown): value is RailCoreItemId {
  return typeof value === "string" && VALID_CORE_IDS.has(value);
}

function isRailNavItemId(value: unknown): value is RailNavItemId {
  return isRailCoreItemId(value) || isRailShortcutItemId(value);
}

function extractPinnedFromOrder(order: readonly RailNavItemId[]): RailShortcutId[] {
  const seen = new Set<RailShortcutId>();
  const pinned: RailShortcutId[] = [];
  for (const item of order) {
    const shortcutId = parseRailShortcutItemId(item);
    if (shortcutId && !seen.has(shortcutId)) {
      seen.add(shortcutId);
      pinned.push(shortcutId);
    }
  }
  return pinned;
}

function insertBeforeFirstSystem(
  order: RailNavItemId[],
  items: readonly RailNavItemId[],
): RailNavItemId[] {
  if (items.length === 0) return order;
  const next = [...order];
  const systemIndex = next.findIndex((id) => id === "config" || id === "advanced");
  if (systemIndex >= 0) {
    next.splice(systemIndex, 0, ...items);
  } else {
    next.push(...items);
  }
  return next;
}

/**
 * Normalize a persisted rail order into the strict 3-zone layout:
 *   Zone 0 (locked workbench) -> Zone 1 (user pinned shortcuts) -> Zone 2 (locked system).
 * Drops unknown/stale IDs (such as retired `projects` or promoted `shortcut:wiki`),
 * removes duplicates, preserves the user's relative shortcut order, and auto-heals
 * any legacy cross-zone mixing.
 */
export function normalizeRailNavOrder(
  raw: unknown,
  allowedShortcuts?: readonly RailShortcutId[],
): RailNavItemId[] {
  if (!Array.isArray(raw)) {
    if (!allowedShortcuts) return [...RAIL_NAV_DEFAULT_ORDER];
    const seenFallback = new Set<RailShortcutId>();
    const fallbackShortcuts: RailShortcutItemId[] = [];
    for (const shortcutId of allowedShortcuts) {
      if (isRailShortcutId(shortcutId) && !seenFallback.has(shortcutId)) {
        seenFallback.add(shortcutId);
        fallbackShortcuts.push(toRailShortcutItemId(shortcutId));
      }
    }
    return [
      ...RAIL_NAV_WORKBENCH_IDS,
      ...fallbackShortcuts,
      ...RAIL_NAV_SYSTEM_IDS,
    ];
  }

  const allowedShortcutSet = allowedShortcuts ? new Set<RailShortcutId>(allowedShortcuts) : null;
  const seenShortcuts = new Set<RailShortcutId>();
  const shortcuts: RailShortcutItemId[] = [];

  for (const item of raw) {
    const shortcutId = parseRailShortcutItemId(item);
    if (!shortcutId || seenShortcuts.has(shortcutId)) continue;
    if (allowedShortcutSet && !allowedShortcutSet.has(shortcutId)) continue;
    seenShortcuts.add(shortcutId);
    shortcuts.push(toRailShortcutItemId(shortcutId));
  }

  if (allowedShortcuts) {
    for (const shortcutId of allowedShortcuts) {
      if (!isRailShortcutId(shortcutId) || seenShortcuts.has(shortcutId)) continue;
      seenShortcuts.add(shortcutId);
      shortcuts.push(toRailShortcutItemId(shortcutId));
    }
  }

  return [
    ...RAIL_NAV_WORKBENCH_IDS,
    ...shortcuts,
    ...RAIL_NAV_SYSTEM_IDS,
  ];
}

/**
 * Migrate a legacy v1 core-only order array to strict 3-zone v2 config with
 * default pinned shortcuts (`models`, `skills`, `im`, `profiles`, `mcp`) in Zone 1.
 */
export function migrateV1RailNavOrder(rawV1: unknown): RailNavConfigV2 {
  const defaultPinned = [...RAIL_NAV_DEFAULT_PINNED_SHORTCUT_IDS];
  const order = normalizeRailNavOrder(rawV1, defaultPinned);
  return {
    version: 2,
    order,
    pinned: defaultPinned,
  };
}

export function isDefaultRailNavOrder(order: readonly RailNavItemId[]): boolean {
  if (order.length !== RAIL_NAV_DEFAULT_ORDER.length) return false;
  return RAIL_NAV_DEFAULT_ORDER.every((id, index) => order[index] === id);
}

function normalizeRailNavConfig(raw: unknown): RailNavConfigV2 | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.version !== 2) return null;
  const rawPinned = Array.isArray(record.pinned)
    ? Array.from(new Set(record.pinned.filter(isRailShortcutId)))
    : Array.isArray(record.order)
      ? extractPinnedFromOrder(record.order.filter(isRailNavItemId))
      : [...RAIL_NAV_DEFAULT_PINNED_SHORTCUT_IDS];
  const order = normalizeRailNavOrder(record.order, rawPinned);
  return {
    version: 2,
    order,
    pinned: extractPinnedFromOrder(order),
  };
}

export function readRailNavConfig(): RailNavConfigV2 {
  const fallback: RailNavConfigV2 = {
    version: 2,
    order: [...RAIL_NAV_DEFAULT_ORDER],
    pinned: [...RAIL_NAV_DEFAULT_PINNED_SHORTCUT_IDS],
  };
  if (typeof window === "undefined") return fallback;

  try {
    const rawV2 = window.localStorage.getItem(RAIL_NAV_CONFIG_STORAGE_KEY);
    if (rawV2) {
      const parsed = normalizeRailNavConfig(JSON.parse(rawV2));
      if (parsed) return parsed;
    }
  } catch {
    // Fall through to legacy v1 migration or defaults.
  }

  try {
    const rawV1 = window.localStorage.getItem(RAIL_NAV_ORDER_STORAGE_KEY);
    if (rawV1) {
      const parsedV1 = JSON.parse(rawV1);
      if (Array.isArray(parsedV1)) {
        const migrated = migrateV1RailNavOrder(parsedV1);
        try {
          if (!isDefaultRailNavOrder(migrated.order)) {
            window.localStorage.setItem(RAIL_NAV_CONFIG_STORAGE_KEY, JSON.stringify(migrated));
          }
          window.localStorage.removeItem(RAIL_NAV_ORDER_STORAGE_KEY);
        } catch {
          // Ignore quota / private mode errors.
        }
        return migrated;
      }
    }
  } catch {
    // Ignore corrupted v1 data.
  }

  return fallback;
}

export function readRailNavOrder(): RailNavItemId[] {
  return readRailNavConfig().order;
}

export function readPinnedRailShortcuts(): RailShortcutId[] {
  return readRailNavConfig().pinned;
}

export function writeRailNavConfig(config: {
  order: readonly RailNavItemId[];
  pinned?: readonly RailShortcutId[];
}): RailNavConfigV2 {
  const normalizedOrder = config.pinned
    ? normalizeRailNavOrder(config.order, Array.from(new Set(config.pinned.filter(isRailShortcutId))))
    : normalizeRailNavOrder(config.order);
  const normalized: RailNavConfigV2 = {
    version: 2,
    order: normalizedOrder,
    pinned: extractPinnedFromOrder(normalizedOrder),
  };

  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(RAIL_NAV_ORDER_STORAGE_KEY);
      if (isDefaultRailNavOrder(normalized.order)) {
        window.localStorage.removeItem(RAIL_NAV_CONFIG_STORAGE_KEY);
      } else {
        window.localStorage.setItem(RAIL_NAV_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
      }
    } catch {
      // Ignore quota / private mode storage errors.
    }
  }
  notifyListeners();
  return normalized;
}

export function writeRailNavOrder(order: readonly RailNavItemId[]): RailNavItemId[] {
  return writeRailNavConfig({ order }).order;
}

export function pinRailShortcut(shortcutId: RailShortcutId): RailNavConfigV2 {
  const current = readRailNavConfig();
  if (current.pinned.includes(shortcutId)) return current;
  const itemId = toRailShortcutItemId(shortcutId);
  const nextOrder = [...current.order];
  const lastShortcutIdx = nextOrder.reduce(
    (last, item, index) => (isRailShortcutItemId(item) ? index : last),
    -1,
  );
  if (lastShortcutIdx >= 0) {
    nextOrder.splice(lastShortcutIdx + 1, 0, itemId);
  } else {
    return writeRailNavConfig({
      order: insertBeforeFirstSystem(nextOrder, [itemId]),
      pinned: [...current.pinned, shortcutId],
    });
  }
  return writeRailNavConfig({
    order: nextOrder,
    pinned: [...current.pinned, shortcutId],
  });
}

export function unpinRailShortcut(shortcutId: RailShortcutId): RailNavConfigV2 {
  const current = readRailNavConfig();
  if (!current.pinned.includes(shortcutId)) return current;
  const itemId = toRailShortcutItemId(shortcutId);
  return writeRailNavConfig({
    order: current.order.filter((id) => id !== itemId),
    pinned: current.pinned.filter((id) => id !== shortcutId),
  });
}

export function toggleRailShortcut(shortcutId: RailShortcutId): RailNavConfigV2 {
  const current = readRailNavConfig();
  return current.pinned.includes(shortcutId)
    ? unpinRailShortcut(shortcutId)
    : pinRailShortcut(shortcutId);
}

export function reorderRailNavIds(
  current: readonly RailNavItemId[],
  activeId: RailNavItemId,
  overId: RailNavItemId,
): RailNavItemId[] | null {
  if (activeId === overId) return null;
  if (!isRailShortcutItemId(activeId) || !isRailShortcutItemId(overId)) return null;
  const normalized = normalizeRailNavOrder(current);
  const from = normalized.indexOf(activeId);
  const to = normalized.indexOf(overId);
  if (from < 0 || to < 0 || from === to) return null;
  const next = [...normalized];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function resetRailNavOrder(): RailNavItemId[] {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(RAIL_NAV_CONFIG_STORAGE_KEY);
      window.localStorage.removeItem(RAIL_NAV_ORDER_STORAGE_KEY);
    } catch {}
  }
  notifyListeners();
  return [...RAIL_NAV_DEFAULT_ORDER];
}

function railItemZone(id: RailNavItemId): 0 | 1 | 2 {
  if (id === "config" || id === "advanced") return 2;
  if (isRailShortcutItemId(id)) return 1;
  return 0;
}

/**
 * Determine whether a visual section divider should be drawn immediately before
 * `order[index]`: only when workbench (0), shortcuts (1), and system (2) zones
 * remain monotonically partitioned without cross-zone mixing.
 */
export function shouldShowRailGroupDividerBefore(
  order: readonly RailNavItemId[],
  index: number,
): boolean {
  if (index <= 0 || index >= order.length) return false;
  for (let i = 1; i < order.length; i += 1) {
    if (railItemZone(order[i - 1]) > railItemZone(order[i])) {
      return false;
    }
  }
  return railItemZone(order[index - 1]) < railItemZone(order[index]);
}

export function __resetRailNavOrderForTests(): void {
  resetRailNavOrder();
}
