import { useLocation } from "react-router-dom";
import {
  AiMemoryIcon,
  ImChatMultiIcon,
  NavWorkbenchIcon,
  UiSettingsIcon,
  UiSlidersIcon,
  type HermesIconComponent,
} from "@hermes/icons";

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
  icon: HermesIconComponent;
  matches: (path: string) => boolean;
}

const isRoute = (path: string, route: string) => path === route || path.startsWith(`${route}/`);

const ADVANCED_ROUTES = [
  "/common",
  "/notifications",
  "/config",
  "/connection",
  "/kernel",
  "/background",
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
    icon: ImChatMultiIcon,
    matches: (path) => path.startsWith("/im"),
  },
  {
    id: "hermesMemory",
    num: "04",
    label: "记忆系统",
    href: "/memory",
    icon: AiMemoryIcon,
    matches: (path) => ["/memory", "/memconfig", "/openviking", "/hindsight"].some((route) => isRoute(path, route)),
  },
  {
    id: "advanced",
    num: "05",
    label: "高级",
    href: "/health",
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

// #162: switching to another top tab and back used to land on the tab's home
// (e.g. 工作台 → "/") and drop the task the user had open. Remember the last
// path seen under each tab, per profile so a task from another profile is
// never reopened (that path would 404 as "session not found").
const lastPathByTab = new Map<string, string>();

function tabMemoryKey(profile: string | null | undefined, tab: TopTab): string {
  return `${profile || "default"}:${tab}`;
}

export function rememberTopTabPath(profile: string | null | undefined, path: string): void {
  const tab = TOP_TABS.find((def) => def.matches(path.split(/[?#]/, 1)[0]));
  if (tab) lastPathByTab.set(tabMemoryKey(profile, tab.id), path);
}

/** Where a click on ``tab`` should go: its home when already on it, else the last page seen there. */
export function topTabDestination(
  profile: string | null | undefined,
  tab: TopTabDef,
  currentPath: string,
): string {
  if (tab.matches(currentPath)) return tab.href;
  return lastPathByTab.get(tabMemoryKey(profile, tab.id)) ?? tab.href;
}

export function resetTopTabMemoryForTests(): void {
  lastPathByTab.clear();
}
