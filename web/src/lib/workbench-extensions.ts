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
}

const EMPTY_EXTENSIONS: readonly WorkbenchExtension[] = Object.freeze([]);
const entries = new Map<string, ExtensionEntry>();
const listeners = new Set<() => void>();
let snapshot: readonly WorkbenchExtension[] = EMPTY_EXTENSIONS;

function emitChange(): void {
  snapshot =
    entries.size === 0
      ? EMPTY_EXTENSIONS
      : Object.freeze(Array.from(entries.values(), (entry) => entry.extension));
  for (const listener of listeners) {
    listener();
  }
}

const PATH_CONTROL_CHARS = /[\x00-\x1f\x7f\u2028\u2029]/;

function assertValidPath(value: string, label: string, rejectWildcard = false): void {
  if (typeof value !== "string" || value.trim() !== value || PATH_CONTROL_CHARS.test(value)) {
    throw new Error(`Invalid workbench extension ${label}: path must not contain control characters or surrounding whitespace`);
  }
  if (!value.startsWith("/") || value.startsWith("//")) {
    throw new Error(`Invalid workbench extension ${label} "${value}": path must start with a single "/"`);
  }
  if (rejectWildcard && (value === "*" || value === "/*")) {
    throw new Error(`Invalid workbench extension ${label} "${value}": wildcard catch-all route is not allowed`);
  }
}

function assertValidRoutePath(value: string): void {
  if (typeof value === "string" && (value.trim() === "*" || value.trim() === "/*")) {
    throw new Error(`Invalid workbench extension route path "${value}": wildcard catch-all route is not allowed`);
  }
  assertValidPath(value, "route path", true);
}

function assertUniqueSlotIds(items: readonly { readonly id: string }[] | undefined, label: string): void {
  if (!items) return;
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item.id !== "string" || item.id.trim().length === 0) {
      throw new Error(`Invalid workbench extension ${label} id: id must be a non-empty string`);
    }
    if (seen.has(item.id)) {
      throw new Error(`Duplicate workbench extension ${label} id "${item.id}"`);
    }
    seen.add(item.id);
  }
}

function validateExtension(extension: WorkbenchExtension): void {
  if (typeof extension.id !== "string" || extension.id.trim().length === 0) {
    throw new Error("Invalid workbench extension id: id must be a non-empty string");
  }
  const knowledge = extension.railSlots?.knowledge;
  if (knowledge) {
    assertValidPath(knowledge.path, "knowledge rail slot path");
    if (knowledge.matchPaths) {
      for (const matchPath of knowledge.matchPaths) {
        assertValidPath(matchPath, "knowledge rail slot matchPath");
      }
    }
  }
  if (extension.routes) {
    const seenRoutes = new Set<string>();
    for (const route of extension.routes) {
      assertValidRoutePath(route.path);
      if (seenRoutes.has(route.path)) {
        throw new Error(`Duplicate workbench extension route path "${route.path}"`);
      }
      seenRoutes.add(route.path);
    }
  }
  assertUniqueSlotIds(extension.sidebarPanes, "sidebarPane");
  assertUniqueSlotIds(extension.startupGates, "startupGate");
  assertUniqueSlotIds(extension.bannerSlots, "bannerSlot");
  assertUniqueSlotIds(extension.accountSlots, "accountSlot");
}

function normalizePath(value: string): string {
  if (value.length > 1 && value.endsWith("/")) {
    return value.replace(/\/+$/, "") || "/";
  }
  return value;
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
  validateExtension(extension);
  const record: ExtensionEntry = { extension };
  entries.set(extension.id, record);
  emitChange();

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    // Ignore stale disposers if the same extension id has since been re-registered.
    if (entries.get(extension.id) !== record) return;
    entries.delete(extension.id);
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
