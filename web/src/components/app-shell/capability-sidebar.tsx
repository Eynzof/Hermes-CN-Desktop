import { useContext, useEffect, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import {
  AiBackupIcon,
  AiCodingAgentIcon,
  AiContextIcon,
  AiCronIcon,
  AiDatabaseIcon,
  AiMcpIcon,
  AiMemoryExtIcon,
  AiMemoryIcon,
  AiMigrationIcon,
  AiModelIcon,
  AiProfilesIcon,
  AiSkillsIcon,
  AiSoulIcon,
  AiVoiceIcon,
  ChatImageAddIcon,
  CtrlChevronDownIcon,
  CtrlChevronRightIcon,
  DocBundleIcon,
  DocImageIcon,
  DocTreeIcon,
  ImChatMultiIcon,
  ImConnectIcon,
  ImDesktopIcon,
  ImNetworkIcon,
  NavUserIcon,
  UiSlidersIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { useSupportedMemoryProviders } from "@/hooks/use-memory-provider-support";
import { useRoutePrefetchHandlers } from "@/hooks/use-route-prefetch";
import type { RailShortcutId } from "@/lib/rail-nav-order";
import { isModelsHubRoute } from "./config-hub-tabs";
import {
  SidebarPinButton,
  SidebarPinContextMenu,
  usePinnedRailShortcutSet,
  useSidebarPinContextMenu,
} from "./sidebar-pin-controls";
import { isImRoute, isMemorySystemRoute } from "./use-active-top-tab";
import s from "./debug-sidebar.module.css";

const isRoute = (path: string, route: string) =>
  path === route || path.startsWith(`${route}/`);

export interface CapabilitySubItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
  title?: string;
  provider?: "openviking" | "hindsight";
  matches?: (pathname: string) => boolean;
}

export interface CapabilityItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
  shortcutId: RailShortcutId;
  shortcut?: string;
  title?: string;
  /** Optional custom route matcher for expandable groups or channel families. */
  matches?: (pathname: string) => boolean;
  /** Optional auto-expanding sidebar subtree children. */
  children?: readonly CapabilitySubItem[];
}

export const MODEL_SUB_ITEMS: readonly CapabilitySubItem[] = [
  {
    label: "主模型",
    path: "/models",
    icon: AiModelIcon,
    title: "配置默认对话模型与服务商",
    matches: (p) => p === "/models",
  },
  {
    label: "账号订阅",
    path: "/subscriptions",
    icon: NavUserIcon,
    title: "管理 OAuth 与账号订阅登录",
    matches: (p) => isRoute(p, "/subscriptions"),
  },
  {
    label: "辅助模型",
    path: "/models/auxiliary",
    icon: UiSlidersIcon,
    title: "配置后台辅助任务所用模型",
    matches: (p) => isRoute(p, "/models/auxiliary"),
  },
  {
    label: "上下文",
    path: "/models/context",
    icon: AiContextIcon,
    title: "上下文窗口与自动压缩策略",
    matches: (p) => isRoute(p, "/models/context"),
  },
  {
    label: "多模型协作",
    path: "/models/moa",
    icon: DocTreeIcon,
    title: "MoA 多模型协作编排",
    matches: (p) => isRoute(p, "/models/moa"),
  },
];

export const MEMORY_SUB_ITEMS: readonly CapabilitySubItem[] = [
  {
    label: "内置记忆",
    path: "/memory",
    icon: AiMemoryIcon,
    title: "管理 MEMORY.md 与 USER.md 长期记忆",
    matches: (p) => p === "/memory",
  },
  {
    label: "跨工具记忆",
    path: "/memory/bridge",
    icon: ImConnectIcon,
    title: "桥接本机 Claude Code / Codex / Gemini 等工具记忆",
    matches: (p) => isRoute(p, "/memory/bridge"),
  },
  {
    label: "外置记忆",
    path: "/memconfig",
    icon: UiSlidersIcon,
    title: "配置外置记忆后端与连接状态",
    matches: (p) => isRoute(p, "/memconfig"),
  },
  {
    label: "OpenViking",
    path: "/openviking",
    icon: AiDatabaseIcon,
    provider: "openviking",
    title: "OpenViking 外置记忆连接与监控",
    matches: (p) => isRoute(p, "/openviking"),
  },
  {
    label: "Hindsight",
    path: "/hindsight",
    icon: AiMemoryExtIcon,
    provider: "hindsight",
    title: "Hindsight 外置记忆连接与监控",
    matches: (p) => isRoute(p, "/hindsight"),
  },
];

export const CORE_MODEL_ITEMS: readonly CapabilityItem[] = [
  {
    label: "能力总览",
    path: "/capabilities",
    icon: DocTreeIcon,
    shortcutId: "capabilities",
    title: "查看当前档案的核心能力就绪状态，点击直达对应配置页",
  },
  {
    label: "模型",
    path: "/models",
    icon: AiModelIcon,
    shortcutId: "models",
    title: "管理主模型、账号订阅、辅助模型、上下文压缩与多模型协作",
    matches: isModelsHubRoute,
    children: MODEL_SUB_ITEMS,
  },
  {
    label: "记忆系统",
    path: "/memory",
    icon: AiMemoryIcon,
    shortcutId: "memory",
    title: "管理内置记忆、跨工具记忆与外置记忆后端",
    matches: isMemorySystemRoute,
    children: MEMORY_SUB_ITEMS,
  },
];

export const WEB_MULTIMODAL_ITEMS: readonly CapabilityItem[] = [
  {
    label: "联网检索",
    path: "/web",
    icon: ImNetworkIcon,
    shortcutId: "web",
    title: "配置网页搜索与正文提取通道",
  },
  {
    label: "浏览器自动化",
    path: "/browser",
    icon: ImDesktopIcon,
    shortcutId: "browser",
    title: "配置本地浏览器或云端浏览器自动化引擎",
  },
  {
    label: "图片理解",
    path: "/vision",
    icon: DocImageIcon,
    shortcutId: "vision",
    title: "配置视觉分析模型与图片输入模式",
  },
  {
    label: "图片生成",
    path: "/image-gen",
    icon: ChatImageAddIcon,
    shortcutId: "image-gen",
    title: "配置图片生成服务通道与默认模型",
  },
  {
    label: "语音",
    path: "/voice",
    icon: AiVoiceIcon,
    shortcutId: "voice",
    title: "配置语音识别与回复朗读",
  },
];

export const EXTENSION_ITEMS: readonly CapabilityItem[] = [
  { label: "技能", path: "/skills", icon: AiSkillsIcon, shortcutId: "skills" },
  { label: "MCP", path: "/mcp", icon: AiMcpIcon, shortcutId: "mcp" },
  {
    label: "插件",
    path: "/plugins",
    icon: DocBundleIcon,
    shortcutId: "plugins",
    title: "管理已安装插件与浏览官方插件目录",
  },
  {
    label: "编程 Agent",
    path: "/coding-agents",
    icon: AiCodingAgentIcon,
    shortcutId: "coding-agents",
    title: "检测本机的 Claude Code、Codex CLI，设置委派任务",
  },
  {
    label: "消息接入",
    path: "/im/feishu",
    icon: ImChatMultiIcon,
    shortcutId: "im",
    title: "接入飞书、微信、钉钉、企业微信或 QQ，在聊天工具里和 Hermes 对话",
    matches: isImRoute,
  },
  { label: "定时任务", path: "/cron", icon: AiCronIcon, shortcutId: "cron" },
];

export const BACKUP_ITEMS: readonly CapabilityItem[] = [
  {
    label: "档案管理",
    path: "/profiles",
    icon: AiProfilesIcon,
    shortcutId: "profiles",
    title: "管理多档案隔离配置与切换",
  },
  {
    label: "人格与 SOUL",
    path: "/soul",
    icon: AiSoulIcon,
    shortcutId: "soul",
    title: "从人格市场挑选或编辑 SOUL.md",
  },
  {
    label: "备份恢复",
    path: "/backup",
    icon: AiBackupIcon,
    shortcutId: "backup",
    title: "导出或恢复当前档案完整备份",
  },
  {
    label: "配置迁移",
    path: "/config-migration",
    icon: AiMigrationIcon,
    shortcutId: "config-migration",
    title: "从其他 Hermes 环境或 CLI 迁移配置",
  },
];

// Preserved legacy alias combining core & web/multimodal config items.
export const CONFIG_ITEMS: readonly CapabilityItem[] = [
  ...CORE_MODEL_ITEMS,
  ...WEB_MULTIMODAL_ITEMS,
];

export const CAPABILITY_SECTIONS: readonly {
  label: string;
  items: readonly CapabilityItem[];
}[] = [
  { label: "核心与模型", items: CORE_MODEL_ITEMS },
  { label: "联网与多模态", items: WEB_MULTIMODAL_ITEMS },
  { label: "扩展与自动化", items: EXTENSION_ITEMS },
  { label: "档案与数据", items: BACKUP_ITEMS },
];

function SupportedMemorySubtree({
  items,
  pathname,
  pendingMemoryCount,
  getPrefetchHandlers,
}: {
  items: readonly CapabilitySubItem[];
  pathname: string;
  pendingMemoryCount: number;
  getPrefetchHandlers: ReturnType<typeof useRoutePrefetchHandlers>;
}) {
  const supported = useSupportedMemoryProviders();
  const visible = items.filter(
    (sub) => !sub.provider || supported.includes(sub.provider),
  );
  return (
    <div className={s.subList} data-testid="sidebar-subtree-memory">
      {visible.map((sub) => {
        const active = sub.matches
          ? sub.matches(pathname)
          : isRoute(pathname, sub.path);
        return (
          <Link
            key={sub.path}
            to={sub.path}
            className={s.subItem}
            data-active={active ? "true" : undefined}
            aria-current={active ? "page" : undefined}
            title={sub.title ?? sub.label}
            {...getPrefetchHandlers(sub.path)}
          >
            <span className={s.subItemLabel}>{sub.label}</span>
            {sub.path === "/memory" && pendingMemoryCount > 0 ? (
              <span
                className={s.itemBadge}
                data-testid="sidebar-memory-sub-pending-badge"
                aria-label={`${pendingMemoryCount} 条待审记忆`}
              >
                {pendingMemoryCount > 99 ? "99+" : pendingMemoryCount}
              </span>
            ) : null}
          </Link>
        );
      })}
    </div>
  );
}

export function CapabilitySidebar() {
  const location = useLocation();
  const queryClient = useContext(QueryClientContext);
  const getPrefetchHandlers = useRoutePrefetchHandlers();
  const pendingMemorySummary = useMemoryPendingSummary();
  const pendingMemoryCount = pendingMemorySummary.data?.pendingCount ?? 0;
  const pinnedSet = usePinnedRailShortcutSet();
  const pinMenu = useSidebarPinContextMenu();

  const [manualExpanded, setManualExpanded] = useState<Partial<Record<string, boolean>>>({});
  const modelsBranchActive = isModelsHubRoute(location.pathname);
  const memoryBranchActive = isMemorySystemRoute(location.pathname);
  const prevBranchesRef = useRef({
    models: modelsBranchActive,
    memory: memoryBranchActive,
  });

  // Auto-expand subtree whenever navigation enters Models or Memory System.
  useEffect(() => {
    const prev = prevBranchesRef.current;
    const enteringModels = modelsBranchActive && !prev.models;
    const enteringMemory = memoryBranchActive && !prev.memory;
    prevBranchesRef.current = {
      models: modelsBranchActive,
      memory: memoryBranchActive,
    };
    if (!enteringModels && !enteringMemory) return;
    setManualExpanded((current) => {
      const next = { ...current };
      if (enteringModels) delete next["/models"];
      if (enteringMemory) delete next["/memory"];
      return next;
    });
  }, [memoryBranchActive, modelsBranchActive]);

  const isActive = (item: CapabilityItem) =>
    item.matches
      ? item.matches(location.pathname)
      : isRoute(location.pathname, item.path);

  const isSubtreeExpanded = (item: CapabilityItem, branchActive: boolean) => {
    if (!item.children?.length) return false;
    return manualExpanded[item.path] ?? branchActive;
  };

  const toggleSubtree = (item: CapabilityItem, currentlyExpanded: boolean) => {
    setManualExpanded((prev) => ({
      ...prev,
      [item.path]: !currentlyExpanded,
    }));
  };

  return (
    <aside className={s.sidebar} aria-label="配置侧栏">
      <div className={s.scrollY}>
        {CAPABILITY_SECTIONS.map((section) => (
          <section key={section.label} className={s.section}>
            <div className={s.label}>
              <span>{section.label}</span>
            </div>
            {section.items.map((item) => {
              const Icon = item.icon;
              const active = isActive(item);
              const hasChildren = Boolean(item.children?.length);
              const expanded = isSubtreeExpanded(item, active);
              const pinned = pinnedSet.has(item.shortcutId);

              return (
                <div key={item.path}>
                  <div
                    className={s.itemRow}
                    data-active={active ? "true" : undefined}
                    data-branch-expanded={expanded ? "true" : undefined}
                    onContextMenu={(event) =>
                      pinMenu.openMenu(item.shortcutId, item.label, event)
                    }
                  >
                    <Link
                      to={item.path}
                      className={s.item}
                      data-sidebar-nav-item={item.path}
                      data-active={active ? "true" : undefined}
                      data-branch-expanded={expanded ? "true" : undefined}
                      title={item.title ?? item.label}
                      {...getPrefetchHandlers(item.path)}
                    >
                      <span className={s.itemIcon}>
                        <Icon size={16} />
                      </span>
                      <span className={s.itemLabel}>{item.label}</span>
                      {item.path === "/memory" && pendingMemoryCount > 0 && !expanded ? (
                        <span
                          className={s.itemBadge}
                          data-testid="sidebar-memory-pending-badge"
                          aria-label={`${pendingMemoryCount} 条待审记忆`}
                        >
                          {pendingMemoryCount > 99 ? "99+" : pendingMemoryCount}
                        </span>
                      ) : null}
                    </Link>

                    {hasChildren ? (
                      <button
                        type="button"
                        className={s.expandBtn}
                        data-testid={`sidebar-expand-${item.shortcutId}`}
                        aria-label={expanded ? `收起${item.label}子菜单` : `展开${item.label}子菜单`}
                        aria-expanded={expanded}
                        onClick={() => toggleSubtree(item, expanded)}
                      >
                        {expanded ? (
                          <CtrlChevronDownIcon size={12} aria-hidden="true" />
                        ) : (
                          <CtrlChevronRightIcon size={12} aria-hidden="true" />
                        )}
                      </button>
                    ) : null}

                    <SidebarPinButton
                      shortcutId={item.shortcutId}
                      label={item.label}
                      pinned={pinned}
                    />
                  </div>

                  {expanded && item.children ? (
                    item.path === "/memory" && queryClient ? (
                      <SupportedMemorySubtree
                        items={item.children}
                        pathname={location.pathname}
                        pendingMemoryCount={pendingMemoryCount}
                        getPrefetchHandlers={getPrefetchHandlers}
                      />
                    ) : (
                      <div
                        className={s.subList}
                        data-testid={`sidebar-subtree-${item.shortcutId}`}
                      >
                        {item.children
                          .filter((sub) => !sub.provider)
                          .map((sub) => {
                            const subActive = sub.matches
                              ? sub.matches(location.pathname)
                              : isRoute(location.pathname, sub.path);
                            return (
                              <Link
                                key={sub.path}
                                to={sub.path}
                                className={s.subItem}
                                data-active={subActive ? "true" : undefined}
                                aria-current={subActive ? "page" : undefined}
                                title={sub.title ?? sub.label}
                                {...getPrefetchHandlers(sub.path)}
                              >
                                <span className={s.subItemLabel}>{sub.label}</span>
                                {sub.path === "/memory" && pendingMemoryCount > 0 ? (
                                  <span
                                    className={s.itemBadge}
                                    data-testid="sidebar-memory-sub-pending-badge"
                                    aria-label={`${pendingMemoryCount} 条待审记忆`}
                                  >
                                    {pendingMemoryCount > 99 ? "99+" : pendingMemoryCount}
                                  </span>
                                ) : null}
                              </Link>
                            );
                          })}
                      </div>
                    )
                  ) : null}
                </div>
              );
            })}
          </section>
        ))}
      </div>
      <SidebarPinContextMenu
        menu={pinMenu.menu}
        pinnedSet={pinnedSet}
        onClose={pinMenu.closeMenu}
      />
    </aside>
  );
}
