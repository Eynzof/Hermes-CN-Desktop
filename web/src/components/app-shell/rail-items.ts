import {
  Brain,
  Clock,
  FolderOpen,
  MessageSquare,
  MessagesSquare,
  Settings,
  SlidersHorizontal,
  SquareKanban,
  type LucideIcon,
} from "lucide-react";
import { TOP_TABS, type NavDestination, type TopTab } from "./use-active-top-tab";

export type RailId = "chat" | "projects" | "kanban" | "config" | "cron" | "gateway" | "memory" | "settings";

export interface RailItem extends NavDestination {
  id: RailId;
  /** 图标旁不显示文字；label 用作无障碍名称和悬停提示。 */
  label: string;
  hint: string;
  icon: LucideIcon;
  /** 决定左侧栏显示哪一套内容（沿用顶部分区）。 */
  tab: TopTab;
  placement: "main" | "footer";
}

const isUnder = (path: string, route: string) => path === route || path.startsWith(`${route}/`);

function tabMatches(id: TopTab): (path: string) => boolean {
  const def = TOP_TABS.find((tab) => tab.id === id);
  return def ? def.matches : () => false;
}

const inWorkbench = tabMatches("workbench");
const inConfig = tabMatches("skills");

/**
 * 左侧图标栏。顺序即显示顺序；项目、看板、定时任务比所在分区更具体，所在分区的项会让开。
 * 「设置」放在底部，对应原来的「高级」分区（常规设置、日志、诊断都在它的侧栏里）。
 */
export const RAIL_ITEMS: readonly RailItem[] = [
  {
    id: "chat",
    label: "对话",
    hint: "对话",
    icon: MessageSquare,
    tab: "workbench",
    href: "/",
    placement: "main",
    matches: (path) => inWorkbench(path) && !isUnder(path, "/projects") && !isUnder(path, "/kanban"),
  },
  {
    id: "projects",
    label: "项目",
    hint: "项目",
    icon: FolderOpen,
    tab: "workbench",
    href: "/projects",
    placement: "main",
    matches: (path) => isUnder(path, "/projects"),
  },
  {
    id: "kanban",
    label: "看板",
    hint: "看板",
    icon: SquareKanban,
    tab: "workbench",
    href: "/kanban",
    placement: "main",
    matches: (path) => isUnder(path, "/kanban"),
  },
  {
    id: "config",
    label: "配置",
    hint: "配置：模型、技能、MCP、人格",
    icon: SlidersHorizontal,
    tab: "skills",
    href: "/models",
    placement: "main",
    matches: (path) => inConfig(path) && !isUnder(path, "/cron"),
  },
  {
    id: "cron",
    label: "定时任务",
    hint: "定时任务",
    icon: Clock,
    tab: "skills",
    href: "/cron",
    placement: "main",
    matches: (path) => isUnder(path, "/cron"),
  },
  {
    id: "gateway",
    label: "消息接入",
    hint: "消息接入：飞书、微信",
    icon: MessagesSquare,
    tab: "gateway",
    href: "/im/feishu",
    placement: "main",
    matches: tabMatches("gateway"),
  },
  {
    id: "memory",
    label: "记忆系统",
    hint: "记忆系统",
    icon: Brain,
    tab: "hermesMemory",
    href: "/memory",
    placement: "main",
    matches: tabMatches("hermesMemory"),
  },
  {
    id: "settings",
    label: "设置",
    hint: "设置、日志与诊断",
    icon: Settings,
    tab: "advanced",
    href: "/common",
    placement: "footer",
    matches: tabMatches("advanced"),
  },
];

/** 当前路径对应的图标栏项；Wander 等隐藏页面没有对应项。 */
export function railItemFor(path: string): RailItem | undefined {
  return RAIL_ITEMS.find((item) => item.matches(path));
}
