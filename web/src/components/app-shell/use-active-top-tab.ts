import { useEffect, useRef, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import {
  NavWorkbenchIcon,
  UiSettingsIcon,
  UiSlidersIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import {
  chatRailDestination,
  forgetRememberedChatSessions,
  getRememberedChatPath,
  getRememberedTabPath,
  isChatRoutePath,
  rememberChatPath,
  rememberTabPath,
  resetAllNavMemoryForTests,
  resetRememberedChatPaths,
} from "@/lib/chat-route-memory";
import {
  forgetRememberedGroupRooms,
  groupRailDestination,
  isGroupRoutePath,
  nextActiveGroupDestination,
  rememberGroupPath,
  resetAllGroupNavMemoryForTests,
  resetRememberedGroupPaths,
} from "@/lib/group-route-memory";
import { sessionStorageKey } from "@/lib/connection-scope";

export {
  chatRailDestination,
  forgetRememberedChatSessions,
  forgetRememberedGroupRooms,
  getRememberedChatPath,
  groupRailDestination,
  isChatRoutePath,
  isGroupRoutePath,
  nextActiveGroupDestination,
  rememberChatPath,
  rememberGroupPath,
  resetRememberedChatPaths,
  resetRememberedGroupPaths,
};

export type TopTab = "workbench" | "skills" | "advanced";

export interface TopTabDef {
  id: TopTab;
  num: string;
  label: string;
  href: string;
  icon: HermesIconComponent;
  matches: (path: string) => boolean;
}

const isRoute = (path: string, route: string) => path === route || path.startsWith(`${route}/`);

export const MEMORY_SYSTEM_ROUTES = [
  "/memory",
  "/memconfig",
  "/openviking",
  "/hindsight",
] as const;

export function isImRoute(path: string): boolean {
  return isRoute(path, "/im");
}

export function isMemorySystemRoute(path: string): boolean {
  return MEMORY_SYSTEM_ROUTES.some((route) => isRoute(path, route));
}

const ADVANCED_ROUTES = [
  "/common",
  "/notifications",
  "/security",
  "/config",
  "/connection",
  "/webapp-access",
  "/background",
  "/kernel",
  "/env",
  "/env-vars",
  "/console",
  "/about",
  "/updates",
  "/advanced",
  "/settings",
] as const;

export const TOP_TABS: readonly TopTabDef[] = [
  {
    id: "workbench",
    num: "01",
    label: "工作台",
    href: "/",
    icon: NavWorkbenchIcon,
    matches: (path) =>
      path === "/" ||
      path.startsWith("/new") ||
      path.startsWith("/tasks/") ||
      path.startsWith("/history") ||
      path.startsWith("/projects") ||
      path.startsWith("/kanban") ||
      isRoute(path, "/artifacts") ||
      isRoute(path, "/groups") ||
      isRoute(path, "/agents"),
  },
  {
    id: "skills",
    num: "02",
    label: "配置",
    href: "/models",
    icon: UiSlidersIcon,
    matches: (path) =>
      isRoute(path, "/capabilities") ||
      isRoute(path, "/web") ||
      isRoute(path, "/browser") ||
      isRoute(path, "/vision") ||
      isRoute(path, "/image-gen") ||
      path.startsWith("/skills") ||
      path.startsWith("/backup") ||
      path.startsWith("/mcp") ||
      path.startsWith("/profiles") ||
      path.startsWith("/models") ||
      path.startsWith("/subscriptions") ||
      path.startsWith("/voice") ||
      path.startsWith("/config-migration") ||
      path.startsWith("/soul") ||
      path.startsWith("/cron") ||
      path.startsWith("/coding-agents") ||
      isImRoute(path) ||
      isMemorySystemRoute(path),
  },
  {
    id: "advanced",
    num: "03",
    label: "高级",
    href: "/common",
    icon: UiSettingsIcon,
    matches: (path) =>
      path.startsWith("/health") ||
      path.startsWith("/analytics") ||
      path.startsWith("/logs") ||
      path.startsWith("/debug") ||
      path.startsWith("/theme") ||
      ADVANCED_ROUTES.some((route) => isRoute(path, route)),
  },
];

export function useActiveTopTab(): TopTab | null {
  const { pathname } = useLocation();
  const match = TOP_TABS.find((tab) => tab.matches(pathname));
  return match?.id ?? null;
}

// #162 / H149: switching to another top tab or rail view and back used to land
// on the tab's home (e.g. 对话 → "/") and drop the task the user had open.
// Remember the last path seen under each tab AND the last `对话` route (`/` or
// `/tasks/:id?...`), scoped per profile and backend connection.

export function rememberTopTabPath(profile: string | null | undefined, path: string): void {
  const tab = TOP_TABS.find((def) => def.matches(path.split(/[?#]/, 1)[0]));
  if (tab) rememberTabPath(profile, tab.id, path);
  rememberChatPath(profile, path);
  rememberGroupPath(profile, path);
}

/** Where a click on ``tab`` should go: its home when already on it, else the last page seen there. */
export function topTabDestination(
  profile: string | null | undefined,
  tab: TopTabDef,
  currentPath: string,
): string {
  if (tab.matches(currentPath)) return tab.href;
  return getRememberedTabPath(profile, tab.id) ?? tab.href;
}

export function resetTopTabMemoryForTests(): void {
  resetAllNavMemoryForTests();
  resetAllGroupNavMemoryForTests();
}

function subscribeRuntimeChanged(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("hermes-runtime-changed", listener);
  return () => window.removeEventListener("hermes-runtime-changed", listener);
}

function getConnectionScopeSnapshot(): string {
  return sessionStorageKey("nav");
}

function useNavScopeGuard(activeProfile: string | null | undefined) {
  const connectionScope = useSyncExternalStore(
    subscribeRuntimeChanged,
    getConnectionScopeSnapshot,
    getConnectionScopeSnapshot,
  );
  const normalizedProfile = activeProfile?.trim() || "default";
  const prevScopeRef = useRef({ profile: normalizedProfile, connectionScope });
  return { connectionScope, normalizedProfile, prevScopeRef };
}

/**
 * Syncs top-tab and `对话` rail route memory for the current location, resetting
 * remembered chat routes whenever the active profile or backend connection changes.
 */
export function useRememberTopTabPath(activeProfile: string | null | undefined): void {
  const location = useLocation();
  const { connectionScope, normalizedProfile, prevScopeRef } = useNavScopeGuard(activeProfile);

  useEffect(() => {
    const scopeChanged =
      prevScopeRef.current.profile !== normalizedProfile ||
      prevScopeRef.current.connectionScope !== connectionScope;
    if (scopeChanged) {
      prevScopeRef.current = { profile: normalizedProfile, connectionScope };
      resetRememberedChatPaths();
      resetRememberedGroupPaths();
      // Do not re-record a chat/group route that belonged to the previous profile/backend.
      if (isChatRoutePath(location.pathname) || isGroupRoutePath(location.pathname)) {
        return;
      }
    }
    rememberTopTabPath(normalizedProfile, `${location.pathname}${location.search}`);
  }, [connectionScope, location.pathname, location.search, normalizedProfile, prevScopeRef]);
}

/**
 * Syncs only the `对话` rail route memory (`/` or `/tasks/:id?...`) so `WorkbenchRailNav`
 * tracks the last visited chat cleanly even when mounted outside `AppShell`.
 */
export function useRememberChatRoute(activeProfile: string | null | undefined): void {
  const location = useLocation();
  const { connectionScope, normalizedProfile, prevScopeRef } = useNavScopeGuard(activeProfile);

  useEffect(() => {
    const scopeChanged =
      prevScopeRef.current.profile !== normalizedProfile ||
      prevScopeRef.current.connectionScope !== connectionScope;
    if (scopeChanged) {
      prevScopeRef.current = { profile: normalizedProfile, connectionScope };
      resetRememberedChatPaths();
      if (isChatRoutePath(location.pathname)) {
        return;
      }
    }
    rememberChatPath(normalizedProfile, `${location.pathname}${location.search}`);
  }, [connectionScope, location.pathname, location.search, normalizedProfile, prevScopeRef]);
}

/**
 * Syncs only the `群聊` rail route memory (`/groups/:roomId`) so `WorkbenchRailNav`
 * tracks the last visited group room cleanly even when mounted outside `AppShell`.
 */
export function useRememberGroupRoute(activeProfile: string | null | undefined): void {
  const location = useLocation();
  const { connectionScope, normalizedProfile, prevScopeRef } = useNavScopeGuard(activeProfile);

  useEffect(() => {
    const scopeChanged =
      prevScopeRef.current.profile !== normalizedProfile ||
      prevScopeRef.current.connectionScope !== connectionScope;
    if (scopeChanged) {
      prevScopeRef.current = { profile: normalizedProfile, connectionScope };
      resetRememberedGroupPaths();
      if (isGroupRoutePath(location.pathname)) {
        return;
      }
    }
    rememberGroupPath(normalizedProfile, `${location.pathname}${location.search}`);
  }, [connectionScope, location.pathname, location.search, normalizedProfile, prevScopeRef]);
}
