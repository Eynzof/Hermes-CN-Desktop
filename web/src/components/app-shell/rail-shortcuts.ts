import {
  AiBackupIcon,
  AiCodingAgentIcon,
  AiCronIcon,
  AiMcpIcon,
  AiMemoryIcon,
  AiMigrationIcon,
  AiModelIcon,
  AiProfilesIcon,
  AiSkillsIcon,
  AiSoulIcon,
  AiTerminalIcon,
  AiVoiceIcon,
  ChatImageAddIcon,
  DocBundleIcon,
  DocFileConfigIcon,
  DocImageIcon,
  DocTreeIcon,
  ImChatMultiIcon,
  ImConnectIcon,
  ImDesktopIcon,
  ImDriveIcon,
  ImGatewayIcon,
  ImMobileIcon,
  ImNetworkIcon,
  NavDocsIcon,
  NavWorkbenchIcon,
  SysAnalyticsIcon,
  SysDebugIcon,
  SysEnvIcon,
  SysHealthIcon,
  SysInfoIcon,
  SysKeyIcon,
  SysLogsIcon,
  SysShieldOkIcon,
  UiBellIcon,
  UiPaletteIcon,
  UiSlidersIcon,
  UiUpdateIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { sessionStorageKey } from "@/lib/connection-scope";
import {
  readPinnedRailShortcuts,
  type RailShortcutId,
} from "@/lib/rail-nav-order";

const isRoute = (path: string, route: string) =>
  path === route || path.startsWith(`${route}/`);

export interface RailShortcutDef {
  id: RailShortcutId;
  /** Compact 1-4 char label for the 72px Level-1 rail. */
  label: string;
  /** Full sidebar label for tooltips and context menus. */
  fullLabel: string;
  path: string;
  icon: HermesIconComponent;
  section: "config" | "advanced";
  matches: (pathname: string) => boolean;
}

export const CONNECTION_ACCESS_ROUTES = [
  "/connection",
  "/webapp-access",
  "/external-access",
] as const;

export function isConnectionAccessRoute(pathname: string): boolean {
  return CONNECTION_ACCESS_ROUTES.some((route) => isRoute(pathname, route));
}

export const RAIL_SHORTCUT_DEFS: Record<RailShortcutId, RailShortcutDef> = {
  // ── 配置 (Config) ──
  capabilities: {
    id: "capabilities",
    label: "能力",
    fullLabel: "能力总览",
    path: "/capabilities",
    icon: DocTreeIcon,
    section: "config",
    matches: (p) => isRoute(p, "/capabilities"),
  },
  models: {
    id: "models",
    label: "模型",
    fullLabel: "模型",
    path: "/models",
    icon: AiModelIcon,
    section: "config",
    matches: (p) => isRoute(p, "/models") || isRoute(p, "/subscriptions"),
  },
  memory: {
    id: "memory",
    label: "记忆",
    fullLabel: "记忆系统",
    path: "/memory",
    icon: AiMemoryIcon,
    section: "config",
    matches: (p) =>
      isRoute(p, "/memory") ||
      isRoute(p, "/memconfig") ||
      isRoute(p, "/openviking") ||
      isRoute(p, "/hindsight"),
  },
  wiki: {
    id: "wiki",
    label: "星图",
    fullLabel: "记忆星图",
    path: "/wiki",
    icon: NavDocsIcon,
    section: "config",
    matches: (p) => isRoute(p, "/wiki"),
  },
  web: {
    id: "web",
    label: "联网",
    fullLabel: "联网检索",
    path: "/web",
    icon: ImNetworkIcon,
    section: "config",
    matches: (p) => isRoute(p, "/web"),
  },
  browser: {
    id: "browser",
    label: "浏览器",
    fullLabel: "浏览器自动化",
    path: "/browser",
    icon: ImDesktopIcon,
    section: "config",
    matches: (p) => isRoute(p, "/browser"),
  },
  "computer-use": {
    id: "computer-use",
    label: "操控",
    fullLabel: "电脑操控",
    path: "/computer-use",
    icon: NavWorkbenchIcon,
    section: "config",
    matches: (p) => isRoute(p, "/computer-use"),
  },
  vision: {
    id: "vision",
    label: "视觉",
    fullLabel: "图片理解",
    path: "/vision",
    icon: DocImageIcon,
    section: "config",
    matches: (p) => isRoute(p, "/vision"),
  },
  "image-gen": {
    id: "image-gen",
    label: "生图",
    fullLabel: "图片生成",
    path: "/image-gen",
    icon: ChatImageAddIcon,
    section: "config",
    matches: (p) => isRoute(p, "/image-gen"),
  },
  voice: {
    id: "voice",
    label: "语音",
    fullLabel: "语音",
    path: "/voice",
    icon: AiVoiceIcon,
    section: "config",
    matches: (p) => isRoute(p, "/voice"),
  },
  skills: {
    id: "skills",
    label: "技能",
    fullLabel: "技能",
    path: "/skills",
    icon: AiSkillsIcon,
    section: "config",
    matches: (p) => isRoute(p, "/skills"),
  },
  mcp: {
    id: "mcp",
    label: "MCP",
    fullLabel: "MCP",
    path: "/mcp",
    icon: AiMcpIcon,
    section: "config",
    matches: (p) => isRoute(p, "/mcp"),
  },
  plugins: {
    id: "plugins",
    label: "插件",
    fullLabel: "插件",
    path: "/plugins",
    icon: DocBundleIcon,
    section: "config",
    matches: (p) => isRoute(p, "/plugins"),
  },
  "coding-agents": {
    id: "coding-agents",
    label: "编程",
    fullLabel: "编程 Agent",
    path: "/coding-agents",
    icon: AiCodingAgentIcon,
    section: "config",
    matches: (p) => isRoute(p, "/coding-agents"),
  },
  im: {
    id: "im",
    label: "消息",
    fullLabel: "消息接入",
    path: "/im/feishu",
    icon: ImChatMultiIcon,
    section: "config",
    matches: (p) => isRoute(p, "/im"),
  },
  "mobile-access": {
    id: "mobile-access",
    label: "手机",
    fullLabel: "手机访问",
    path: "/mobile-access",
    icon: ImMobileIcon,
    section: "config",
    matches: (p) => isRoute(p, "/mobile-access"),
  },
  cron: {
    id: "cron",
    label: "定时",
    fullLabel: "定时任务",
    path: "/cron",
    icon: AiCronIcon,
    section: "config",
    matches: (p) => isRoute(p, "/cron"),
  },
  profiles: {
    id: "profiles",
    label: "档案",
    fullLabel: "档案管理",
    path: "/profiles",
    icon: AiProfilesIcon,
    section: "config",
    matches: (p) => isRoute(p, "/profiles"),
  },
  soul: {
    id: "soul",
    label: "人格",
    fullLabel: "人格与 SOUL",
    path: "/soul",
    icon: AiSoulIcon,
    section: "config",
    matches: (p) => isRoute(p, "/soul"),
  },
  backup: {
    id: "backup",
    label: "备份",
    fullLabel: "备份恢复",
    path: "/backup",
    icon: AiBackupIcon,
    section: "config",
    matches: (p) => isRoute(p, "/backup"),
  },
  "config-migration": {
    id: "config-migration",
    label: "迁移",
    fullLabel: "配置迁移",
    path: "/config-migration",
    icon: AiMigrationIcon,
    section: "config",
    matches: (p) => isRoute(p, "/config-migration"),
  },

  // ── 高级 (Advanced) ──
  common: {
    id: "common",
    label: "常规",
    fullLabel: "常规",
    path: "/common",
    icon: UiSlidersIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/common"),
  },
  theme: {
    id: "theme",
    label: "外观",
    fullLabel: "外观",
    path: "/theme",
    icon: UiPaletteIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/theme"),
  },
  notifications: {
    id: "notifications",
    label: "通知",
    fullLabel: "通知",
    path: "/notifications",
    icon: UiBellIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/notifications"),
  },
  security: {
    id: "security",
    label: "安全",
    fullLabel: "安全与隐私",
    path: "/security",
    icon: SysShieldOkIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/security"),
  },
  connection: {
    id: "connection",
    label: "连接",
    fullLabel: "连接与访问",
    path: "/connection",
    icon: ImConnectIcon,
    section: "advanced",
    matches: isConnectionAccessRoute,
  },
  background: {
    id: "background",
    label: "后台",
    fullLabel: "后台服务",
    path: "/background",
    icon: ImGatewayIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/background"),
  },
  kernel: {
    id: "kernel",
    label: "内核",
    fullLabel: "内核管理",
    path: "/kernel",
    icon: ImDriveIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/kernel"),
  },
  "config-params": {
    id: "config-params",
    label: "参数",
    fullLabel: "高级参数",
    path: "/config",
    icon: DocFileConfigIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/config"),
  },
  "env-vars": {
    id: "env-vars",
    label: "环境变量",
    fullLabel: "密钥与环境变量",
    path: "/env-vars",
    icon: SysKeyIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/env-vars"),
  },
  analytics: {
    id: "analytics",
    label: "数据",
    fullLabel: "数据分析",
    path: "/analytics",
    icon: SysAnalyticsIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/analytics"),
  },
  health: {
    id: "health",
    label: "健康",
    fullLabel: "健康检查",
    path: "/health",
    icon: SysHealthIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/health"),
  },
  env: {
    id: "env",
    label: "环境",
    fullLabel: "本机环境",
    path: "/env",
    icon: SysEnvIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/env"),
  },
  logs: {
    id: "logs",
    label: "日志",
    fullLabel: "运行日志",
    path: "/logs",
    icon: SysLogsIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/logs"),
  },
  debug: {
    id: "debug",
    label: "调试",
    fullLabel: "调试与排障",
    path: "/debug",
    icon: SysDebugIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/debug"),
  },
  console: {
    id: "console",
    label: "命令行",
    fullLabel: "命令行",
    path: "/console",
    icon: AiTerminalIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/console"),
  },
  updates: {
    id: "updates",
    label: "更新",
    fullLabel: "软件更新",
    path: "/updates",
    icon: UiUpdateIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/updates"),
  },
  about: {
    id: "about",
    label: "关于",
    fullLabel: "关于",
    path: "/about",
    icon: SysInfoIcon,
    section: "advanced",
    matches: (p) => isRoute(p, "/about"),
  },
};

export function findMatchingPinnedShortcut(
  rawPath: string,
  pinnedIds: readonly RailShortcutId[] = readPinnedRailShortcuts(),
): RailShortcutId | null {
  const pathname = rawPath.split(/[?#]/, 1)[0] || "/";
  for (const id of pinnedIds) {
    const def = RAIL_SHORTCUT_DEFS[id];
    if (def?.matches(pathname)) return id;
  }
  return null;
}

export function isPinnedShortcutPath(
  rawPath: string,
  pinnedIds: readonly RailShortcutId[] = readPinnedRailShortcuts(),
): boolean {
  return findMatchingPinnedShortcut(rawPath, pinnedIds) !== null;
}

export function firstUnpinnedSectionPath(
  section: "config" | "advanced",
  defaultHref: string,
  pinnedIds: readonly RailShortcutId[] = readPinnedRailShortcuts(),
): string {
  if (!isPinnedShortcutPath(defaultHref, pinnedIds)) return defaultHref;
  const pinnedSet = new Set(pinnedIds);
  for (const def of Object.values(RAIL_SHORTCUT_DEFS)) {
    if (def.section === section && !pinnedSet.has(def.id)) {
      return def.path;
    }
  }
  return defaultHref;
}

// ── Per-shortcut sub-route memory (e.g. remember `/subscriptions` under `models`) ──

const lastShortcutPathByScope = new Map<string, string>();

function normalizeProfile(profile: string | null | undefined): string {
  const trimmed = typeof profile === "string" ? profile.trim() : "";
  return trimmed || "default";
}

function shortcutMemoryKey(
  profile: string | null | undefined,
  shortcutId: RailShortcutId,
): string {
  return sessionStorageKey(`${normalizeProfile(profile)}:shortcut:${shortcutId}`);
}

export function rememberShortcutPath(
  profile: string | null | undefined,
  rawPath: string,
  pinnedIds: readonly RailShortcutId[] = readPinnedRailShortcuts(),
): void {
  const matched = findMatchingPinnedShortcut(rawPath, pinnedIds);
  if (!matched) return;
  lastShortcutPathByScope.set(shortcutMemoryKey(profile, matched), rawPath);
}

export function shortcutRailDestination(
  profile: string | null | undefined,
  shortcutId: RailShortcutId,
  currentPath: string,
): string {
  const def = RAIL_SHORTCUT_DEFS[shortcutId];
  const currentPathname = currentPath.split(/[?#]/, 1)[0] || "/";
  // Re-clicking an already active shortcut returns to its home entry.
  if (def.matches(currentPathname)) {
    return def.path;
  }
  return lastShortcutPathByScope.get(shortcutMemoryKey(profile, shortcutId)) ?? def.path;
}

export function resetAllShortcutMemoryForTests(): void {
  lastShortcutPathByScope.clear();
}
