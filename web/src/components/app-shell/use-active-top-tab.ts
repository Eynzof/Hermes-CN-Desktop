import { useLocation } from "react-router-dom";

export type TopTab =
  | "workbench"
  | "skills"
  | "gateway"
  | "wanderMemory"
  | "hermesMemory"
  | "advanced";

export interface TopTabDef {
  id: TopTab;
  num: string;
  label: string;
  href: string;
  matches: (path: string) => boolean;
}

const isRoute = (path: string, route: string) => path === route || path.startsWith(`${route}/`);

const ADVANCED_ROUTES = [
  "/common",
  "/notifications",
  "/config",
  "/connection",
  "/kernel",
  "/env",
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
    matches: (path) =>
      path === "/" ||
      path.startsWith("/new") ||
      path.startsWith("/tasks/") ||
      path.startsWith("/history") ||
      path.startsWith("/projects") ||
      path.startsWith("/kanban"),
  },
  {
    id: "skills",
    num: "02",
    label: "配置",
    href: "/models",
    matches: (path) =>
      path.startsWith("/skills") ||
      path.startsWith("/backup") ||
      path.startsWith("/mcp") ||
      path.startsWith("/profiles") ||
      path.startsWith("/models") ||
      path.startsWith("/voice") ||
      path.startsWith("/config-migration") ||
      path.startsWith("/soul") ||
      path.startsWith("/cron") ||
      path.startsWith("/console") ||
      path.startsWith("/coding-agents"),
  },
  {
    id: "gateway",
    num: "03",
    label: "消息接入",
    href: "/im/feishu",
    matches: (path) => path.startsWith("/im"),
  },
  {
    id: "hermesMemory",
    num: "04",
    label: "记忆系统",
    href: "/memory",
    matches: (path) => ["/memory", "/memconfig", "/openviking", "/hindsight"].some((route) => isRoute(path, route)),
  },
  {
    id: "advanced",
    num: "05",
    label: "高级",
    href: "/health",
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

// #162: switching to another section and back used to land on the section's
// home (e.g. 对话 → "/") and drop the task the user had open. Remember the
// last path seen under each destination, per profile so a task from another
// profile is never reopened (that path would 404 as "session not found").
// The left icon rail (rail-items.ts) uses the same memory with its own ids.

/** Anything the shell can navigate to: a top tab or an icon-rail item. */
export interface NavDestination {
  id: string;
  href: string;
  matches: (path: string) => boolean;
}

const lastPathByDestination = new Map<string, string>();

function destinationMemoryKey(profile: string | null | undefined, id: string): string {
  return `${profile || "default"}:${id}`;
}

/** Record ``path`` under the first destination in ``defs`` that owns it. */
export function rememberNavPath(
  profile: string | null | undefined,
  path: string,
  defs: readonly NavDestination[],
): void {
  const pathname = path.split(/[?#]/, 1)[0];
  const def = defs.find((candidate) => candidate.matches(pathname));
  if (def) lastPathByDestination.set(destinationMemoryKey(profile, def.id), path);
}

/** Where a click on ``def`` should go: its home when already on it, else the last page seen there. */
export function navDestination(
  profile: string | null | undefined,
  def: NavDestination,
  currentPath: string,
): string {
  if (def.matches(currentPath)) return def.href;
  return lastPathByDestination.get(destinationMemoryKey(profile, def.id)) ?? def.href;
}

export function rememberTopTabPath(profile: string | null | undefined, path: string): void {
  rememberNavPath(profile, path, TOP_TABS);
}

export function topTabDestination(
  profile: string | null | undefined,
  tab: TopTabDef,
  currentPath: string,
): string {
  return navDestination(profile, tab, currentPath);
}

export function resetTopTabMemoryForTests(): void {
  lastPathByDestination.clear();
}
