import { useSyncExternalStore, type ReactNode } from "react";

export interface WorkbenchRailSlotOverride {
  readonly label?: string;
  readonly title?: string;
  readonly ariaLabel?: string;
  readonly path: string;
  readonly matchPaths?: readonly string[];
  readonly badgeCount?: () => number;
  readonly hidden?: () => boolean;
  readonly disabled?: () => boolean;
  readonly onSelect?: (navigate: (path: string) => void) => void;
}

export interface WorkbenchRouteExtension {
  readonly path: string;
  readonly element: ReactNode;
}

export interface WorkbenchSidebarPaneExtension {
  readonly id: string;
  readonly matchPath: (pathname: string) => boolean;
  readonly render: () => ReactNode;
}

export interface WorkbenchRenderSlot {
  readonly id: string;
  readonly render: () => ReactNode;
}

export interface WorkbenchStartupGate {
  readonly id: string;
  readonly render: (children: ReactNode) => ReactNode;
}

export interface WorkbenchExtension {
  readonly id: string;
  readonly railSlots?: {
    readonly knowledge?: WorkbenchRailSlotOverride;
  };
  readonly routes?: readonly WorkbenchRouteExtension[];
  readonly sidebarPanes?: readonly WorkbenchSidebarPaneExtension[];
  readonly startupGates?: readonly WorkbenchStartupGate[];
  readonly bannerSlots?: readonly WorkbenchRenderSlot[];
  readonly accountSlots?: readonly WorkbenchRenderSlot[];
}

interface ExtensionEntry {
  readonly extension: WorkbenchExtension;
  readonly normalizedRouteKeys: ReadonlySet<string>;
}

/**
 * Built-in Community first path segments mirrored from `web/src/app.tsx`
 * (including `/guide`). Extension routes must not claim `/` or any route under
 * these prefixes so React Router v7 static specificity cannot hijack built-in
 * dynamic/splat routes (`/tasks/:taskId`, `/projects/:workspacePath`,
 * `/groups/:roomId`, `/im/*`, `/advanced/*`, `/wander-memory/*`) or exact
 * Community pages.
 */
export const RESERVED_COMMUNITY_ROUTE_PREFIXES: ReadonlySet<string> = new Set([
  "new",
  "tasks",
  "history",
  "projects",
  "kanban",
  "artifacts",
  "groups",
  "agents",
  "capabilities",
  "skills",
  "plugins",
  "models",
  "subscriptions",
  "web",
  "browser",
  "computer-use",
  "vision",
  "image-gen",
  "voice",
  "backup",
  "config-migration",
  "mcp",
  "profiles",
  "memory",
  "memconfig",
  "openviking",
  "hindsight",
  "wiki",
  "wander-memory",
  "soul",
  "cron",
  "im",
  "console",
  "health",
  "analytics",
  "logs",
  "debug",
  "theme",
  "common",
  "notifications",
  "security",
  "config",
  "connection",
  "webapp-access",
  "external-access",
  "mobile-access",
  "kernel",
  "background",
  "env",
  "env-vars",
  "coding-agents",
  "updates",
  "about",
  "advanced",
  "settings",
  "guide",
]);

const EMPTY_EXTENSIONS: readonly WorkbenchExtension[] = Object.freeze([]);
const entries = new Map<string, ExtensionEntry>();
const listeners = new Set<() => void>();
let snapshot: readonly WorkbenchExtension[] = EMPTY_EXTENSIONS;

const CONTROL_CHARS = /[\x00-\x1f\x7f\u2028\u2029]/;
const ENCODED_FORBIDDEN = /%(?:0[0-9a-f]|1[0-9a-f]|7f|2f|5c)/i;
const VALID_PARAM_SEGMENT = /^:[A-Za-z_][A-Za-z0-9_]*$/;

export function workbenchExtensionItemKey(extensionId: string, itemId: string): string {
  return JSON.stringify([extensionId, itemId]);
}

export function isReservedCommunityPath(pathname: string): boolean {
  if (!pathname.startsWith("/")) return false;
  const normalized = normalizePath(pathname);
  if (normalized === "/") return true;
  const firstSegment = normalized.slice(1).split("/")[0];
  const decoded = decodeSegmentSafe(firstSegment).toLowerCase();
  return RESERVED_COMMUNITY_ROUTE_PREFIXES.has(firstSegment.toLowerCase()) ||
    RESERVED_COMMUNITY_ROUTE_PREFIXES.has(decoded);
}

function canonicalRouteKey(normalizedPath: string): string {
  return normalizedPath
    .toLowerCase()
    .split("/")
    .map((seg) => (seg.startsWith(":") ? ":" : seg))
    .join("/");
}

function emitChange(): void {
  snapshot =
    entries.size === 0
      ? EMPTY_EXTENSIONS
      : Object.freeze(Array.from(entries.values(), (entry) => entry.extension));
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // Isolate failing subscribers so other store consumers still receive updates.
    }
  }
}

function assertValidId(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.trim() !== value ||
    CONTROL_CHARS.test(value)
  ) {
    throw new Error(
      `Invalid workbench extension ${label}: id must be a non-empty string without control characters or surrounding whitespace`,
    );
  }
  return value;
}

function normalizePath(value: string): string {
  if (value.length > 1 && value.endsWith("/")) {
    return value.replace(/\/+$/, "") || "/";
  }
  return value;
}

function decodeSegmentSafe(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function assertCleanPathBase(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid workbench extension ${label}: path must be a non-empty string`);
  }
  if (value.trim() !== value || CONTROL_CHARS.test(value)) {
    throw new Error(
      `Invalid workbench extension ${label}: path must not contain control characters or surrounding whitespace`,
    );
  }
  if (value.includes("?") || value.includes("#") || value.includes("\\")) {
    throw new Error(
      `Invalid workbench extension ${label} "${value}": path must not contain "?", "#" or "\\\\"`,
    );
  }
  if (ENCODED_FORBIDDEN.test(value)) {
    throw new Error(
      `Invalid workbench extension ${label} "${value}": path must not contain encoded slashes or control characters`,
    );
  }
  if (!value.startsWith("/") || value.includes("//")) {
    throw new Error(
      `Invalid workbench extension ${label} "${value}": path must start with a single "/" and must not contain "//"`,
    );
  }
  const normalized = normalizePath(value);
  if (normalized !== "/") {
    const segments = normalized.slice(1).split("/");
    for (const seg of segments) {
      const decoded = decodeSegmentSafe(seg);
      if (seg === "." || seg === ".." || decoded === "." || decoded === "..") {
        throw new Error(
          `Invalid workbench extension ${label} "${value}": dot path segments are not allowed`,
        );
      }
    }
  }
  return normalized;
}

function assertValidRailPath(value: unknown, label: string): string {
  const normalized = assertCleanPathBase(value, label);
  if (normalized.includes("*")) {
    throw new Error(
      `Invalid workbench extension ${label} "${normalized}": wildcards are not allowed in rail paths`,
    );
  }
  if (normalized !== "/") {
    for (const seg of normalized.slice(1).split("/")) {
      if (seg.startsWith(":")) {
        throw new Error(
          `Invalid workbench extension ${label} "${normalized}": dynamic parameters are not allowed in rail paths`,
        );
      }
    }
  }
  return normalized;
}

function assertValidRoutePath(value: unknown): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "*" || trimmed === "/*" || trimmed.startsWith("/*/")) {
      throw new Error(
        `Invalid workbench extension route path "${value}": wildcard catch-all route is not allowed`,
      );
    }
  }
  const normalized = assertCleanPathBase(value, "route path");
  if (normalized === "/") {
    throw new Error('Invalid workbench extension route path "/": root route is reserved');
  }
  const segments = normalized.slice(1).split("/");
  const firstSegment = segments[0];
  const decodedFirst = decodeSegmentSafe(firstSegment);
  if (!firstSegment || firstSegment.includes("*") || decodedFirst.includes("*")) {
    throw new Error(
      `Invalid workbench extension route path "${normalized}": root-level wildcard route is not allowed`,
    );
  }
  if (firstSegment.startsWith(":") || decodedFirst.startsWith(":")) {
    throw new Error(
      `Invalid workbench extension route path "${normalized}": root-level parameter route is not allowed`,
    );
  }
  if (
    RESERVED_COMMUNITY_ROUTE_PREFIXES.has(firstSegment.toLowerCase()) ||
    RESERVED_COMMUNITY_ROUTE_PREFIXES.has(decodedFirst.toLowerCase())
  ) {
    throw new Error(
      `Invalid workbench extension route path "${normalized}": conflicts with reserved built-in route prefix "/${decodedFirst.toLowerCase()}"`,
    );
  }
  for (let i = 1; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg.includes("*")) {
      if (seg !== "*" || i !== segments.length - 1) {
        throw new Error(
          `Invalid workbench extension route path "${normalized}": wildcard is only allowed as a trailing "/*" segment`,
        );
      }
      continue;
    }
    if (seg.startsWith(":") && !VALID_PARAM_SEGMENT.test(seg)) {
      throw new Error(
        `Invalid workbench extension route path "${normalized}": invalid dynamic route segment "${seg}"`,
      );
    }
  }
  return normalized;
}

function cloneAndFreezeSlots<T extends { readonly id: string }>(
  items: readonly T[] | undefined,
  label: string,
  cloneItem: (item: T, id: string) => T,
): readonly T[] | undefined {
  if (items === undefined) return undefined;
  const seen = new Set<string>();
  const cloned: T[] = [];
  for (const item of items) {
    const id = assertValidId(item.id, `${label} id`);
    if (seen.has(id)) {
      throw new Error(`Duplicate workbench extension ${label} id "${id}"`);
    }
    seen.add(id);
    cloned.push(Object.freeze(cloneItem(item, id)));
  }
  return Object.freeze(cloned);
}

function cloneAndValidateExtension(raw: WorkbenchExtension): ExtensionEntry {
  const id = assertValidId(raw.id, "id");

  const rawKnowledge = raw.railSlots?.knowledge;
  let railSlots: WorkbenchExtension["railSlots"];
  if (rawKnowledge !== undefined) {
    const path = assertValidRailPath(rawKnowledge.path, "knowledge rail slot path");
    const rawMatchPaths = rawKnowledge.matchPaths;
    const matchPaths =
      rawMatchPaths === undefined
        ? undefined
        : Object.freeze(
            Array.from(rawMatchPaths, (mp) =>
              assertValidRailPath(mp, "knowledge rail slot matchPath"),
            ),
          );
    const clonedKnowledge: WorkbenchRailSlotOverride = Object.freeze({
      label: rawKnowledge.label,
      title: rawKnowledge.title,
      ariaLabel: rawKnowledge.ariaLabel,
      path,
      matchPaths,
      badgeCount: rawKnowledge.badgeCount,
      hidden: rawKnowledge.hidden,
      disabled: rawKnowledge.disabled,
      onSelect: rawKnowledge.onSelect,
    });
    railSlots = Object.freeze({ knowledge: clonedKnowledge });
  }

  const normalizedRouteKeys = new Set<string>();
  const rawRoutes = raw.routes;
  let routes: readonly WorkbenchRouteExtension[] | undefined;
  if (rawRoutes !== undefined) {
    const clonedRoutes: WorkbenchRouteExtension[] = [];
    for (const route of rawRoutes) {
      const normalizedPath = assertValidRoutePath(route.path);
      const routeKey = canonicalRouteKey(normalizedPath);
      if (normalizedRouteKeys.has(routeKey)) {
        throw new Error(`Duplicate workbench extension route path "${normalizedPath}"`);
      }
      for (const [existingId, existingEntry] of entries.entries()) {
        if (existingId === id) continue;
        if (existingEntry.normalizedRouteKeys.has(routeKey)) {
          throw new Error(
            `Duplicate workbench extension route path "${normalizedPath}" already registered by extension "${existingId}"`,
          );
        }
      }
      normalizedRouteKeys.add(routeKey);
      clonedRoutes.push(
        Object.freeze({
          path: normalizedPath,
          element: route.element,
        }),
      );
    }
    routes = Object.freeze(clonedRoutes);
  }

  const sidebarPanes = cloneAndFreezeSlots(raw.sidebarPanes, "sidebarPane", (item, slotId) => {
    const { matchPath, render } = item;
    if (typeof matchPath !== "function" || typeof render !== "function") {
      throw new Error(`Invalid workbench extension sidebarPane "${slotId}": matchPath and render must be functions`);
    }
    return { id: slotId, matchPath, render };
  });

  const startupGates = cloneAndFreezeSlots(raw.startupGates, "startupGate", (item, slotId) => {
    const { render } = item;
    if (typeof render !== "function") {
      throw new Error(`Invalid workbench extension startupGate "${slotId}": render must be a function`);
    }
    return { id: slotId, render };
  });

  const bannerSlots = cloneAndFreezeSlots(raw.bannerSlots, "bannerSlot", (item, slotId) => {
    const { render } = item;
    if (typeof render !== "function") {
      throw new Error(`Invalid workbench extension bannerSlot "${slotId}": render must be a function`);
    }
    return { id: slotId, render };
  });

  const accountSlots = cloneAndFreezeSlots(raw.accountSlots, "accountSlot", (item, slotId) => {
    const { render } = item;
    if (typeof render !== "function") {
      throw new Error(`Invalid workbench extension accountSlot "${slotId}": render must be a function`);
    }
    return { id: slotId, render };
  });

  const extension: WorkbenchExtension = Object.freeze({
    id,
    railSlots,
    routes,
    sidebarPanes,
    startupGates,
    bannerSlots,
    accountSlots,
  });

  return { extension, normalizedRouteKeys };
}

function matchesSinglePath(pathname: string, targetPath: string): boolean {
  if (!pathname.startsWith("/") || !targetPath.startsWith("/")) {
    return false;
  }
  const current = normalizePath(pathname);
  const target = normalizePath(targetPath);
  if (target === "/") {
    return current === "/";
  }
  return current === target || current.startsWith(`${target}/`);
}

export function matchesExtensionPath(
  pathname: string,
  path: string,
  matchPaths?: readonly string[],
): boolean {
  if (matchesSinglePath(pathname, path)) {
    return true;
  }
  if (!matchPaths) {
    return false;
  }
  for (const candidate of matchPaths) {
    if (matchesSinglePath(pathname, candidate)) {
      return true;
    }
  }
  return false;
}

export function registerWorkbenchExtension(extension: WorkbenchExtension): () => void {
  const record = cloneAndValidateExtension(extension);
  const id = record.extension.id;
  entries.set(id, record);
  emitChange();

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    // Ignore stale disposers if the same extension id has since been re-registered.
    if (entries.get(id) !== record) return;
    entries.delete(id);
    emitChange();
  };
}

export function getWorkbenchExtensions(): readonly WorkbenchExtension[] {
  return snapshot;
}

export function subscribeWorkbenchExtensions(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWorkbenchExtensions(): readonly WorkbenchExtension[] {
  return useSyncExternalStore(
    subscribeWorkbenchExtensions,
    getWorkbenchExtensions,
    getWorkbenchExtensions,
  );
}

export function __resetWorkbenchExtensionsForTests(): void {
  if (entries.size === 0) {
    return;
  }
  entries.clear();
  emitChange();
}
