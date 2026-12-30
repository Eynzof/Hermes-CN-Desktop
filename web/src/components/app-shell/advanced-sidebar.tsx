import { useContext, useEffect, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  AiTerminalIcon,
  DocFileConfigIcon,
  ImConnectIcon,
  ImDriveIcon,
  ImGatewayIcon,
  ImMobileIcon,
  ImNetworkIcon,
  SysAnalyticsIcon,
  SysDebugIcon,
  SysEnvIcon,
  SysGaugeIcon,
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
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import { useRoutePrefetchHandlers } from "@/hooks/use-route-prefetch";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { useStatus } from "@/hooks/use-status";
import type { RailShortcutId } from "@/lib/rail-nav-order";
import { showsUpdateIndicator } from "@/lib/software-update";
import { isConnectionAccessRoute } from "./rail-shortcuts";
import {
  SidebarPinButton,
  SidebarPinContextMenu,
  usePinnedRailShortcutSet,
  useSidebarPinContextMenu,
} from "./sidebar-pin-controls";
import s from "./debug-sidebar.module.css";

const isRoute = (path: string, route: string) =>
  path === route || path.startsWith(`${route}/`);

function prefetchPathOf(path: string): string {
  const qIndex = path.indexOf("?");
  return qIndex >= 0 ? path.slice(0, qIndex) : path;
}

export interface AdvancedSubItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
  title?: string;
  matches?: (pathname: string, search: string) => boolean;
}

export interface AdvancedItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
  shortcutId: RailShortcutId;
  title?: string;
  matches?: (pathname: string) => boolean;
  children?: readonly AdvancedSubItem[];
}

export const CONNECTION_ACCESS_SUB_ITEMS: readonly AdvancedSubItem[] = [
  {
    label: "连接目标",
    path: "/connection",
    icon: ImConnectIcon,
    title: "配置内置内核、本机外接或远程服务器连接目标",
    matches: (p) => isRoute(p, "/connection"),
  },
  {
    label: "远程网页访问",
    path: "/webapp-access",
    icon: ImNetworkIcon,
    title: "配置局域网或 HTTPS 远程浏览器访问与账号密码",
    matches: (p) => isRoute(p, "/webapp-access"),
  },
  {
    label: "手机访问",
    path: "/mobile-access",
    icon: ImMobileIcon,
    title: "连接官方 Hermes Agent 手机 App 或手机浏览器中文版",
    matches: (p) => isRoute(p, "/mobile-access"),
  },
];

export const ANALYTICS_SUB_ITEMS: readonly AdvancedSubItem[] = [
  {
    label: "用量概览",
    path: "/analytics",
    icon: SysAnalyticsIcon,
    title: "查看 Token 总量、每日趋势、模型占比与高耗对话",
    matches: (p, search) =>
      isRoute(p, "/analytics") && new URLSearchParams(search).get("tab") !== "performance",
  },
  {
    label: "性能指标",
    path: "/analytics?tab=performance",
    icon: SysGaugeIcon,
    title: "查看缓存命中率、TTFT 与输出速度指标",
    matches: (p, search) =>
      isRoute(p, "/analytics") && new URLSearchParams(search).get("tab") === "performance",
  },
];

export const PREFERENCES_ITEMS: readonly AdvancedItem[] = [
  {
    label: "常规",
    path: "/common",
    icon: UiSlidersIcon,
    shortcutId: "common",
    title: "默认工作目录、对话偏好与常规选项",
  },
  {
    label: "外观",
    path: "/theme",
    icon: UiPaletteIcon,
    shortcutId: "theme",
    title: "界面主题、字号排版与助手形象",
  },
  {
    label: "通知",
    path: "/notifications",
    icon: UiBellIcon,
    shortcutId: "notifications",
    title: "系统通知与声音提醒",
  },
  {
    label: "安全与隐私",
    path: "/security",
    icon: SysShieldOkIcon,
    shortcutId: "security",
    title: "危险命令审批、产物沙箱与隐私边界",
  },
];

export const ENGINE_ITEMS: readonly AdvancedItem[] = [
  {
    label: "连接与访问",
    path: "/connection",
    icon: ImConnectIcon,
    shortcutId: "connection",
    title: "内核连接目标、远程网页访问与手机 App 接入",
    matches: isConnectionAccessRoute,
    children: CONNECTION_ACCESS_SUB_ITEMS,
  },
  {
    label: "后台服务",
    path: "/background",
    icon: ImGatewayIcon,
    shortcutId: "background",
    title: "常驻守护、消息网关保活、开机自启与防休眠",
  },
  {
    label: "内核管理",
    path: "/kernel",
    icon: ImDriveIcon,
    shortcutId: "kernel",
    title: "内置内核启停、版本切换、重装与路径诊断",
  },
  {
    label: "高级参数",
    path: "/config",
    icon: DocFileConfigIcon,
    shortcutId: "config-params",
    title: "查看和编辑底层 config.yaml 配置项",
  },
  {
    label: "密钥与环境变量",
    path: "/env-vars",
    icon: SysKeyIcon,
    shortcutId: "env-vars",
    title: "管理 API Key 与全量环境变量",
  },
];

export const DIAGNOSTICS_ITEMS: readonly AdvancedItem[] = [
  {
    label: "数据分析",
    path: "/analytics",
    icon: SysAnalyticsIcon,
    shortcutId: "analytics",
    title: "Token 用量、模型分布与性能指标",
    children: ANALYTICS_SUB_ITEMS,
  },
  {
    label: "健康检查",
    path: "/health",
    icon: SysHealthIcon,
    shortcutId: "health",
    title: "检查内核、网关、模型与工具运行状态",
  },
  {
    label: "本机环境",
    path: "/env",
    icon: SysEnvIcon,
    shortcutId: "env",
    title: "检测 Python、Node、Git 等本机依赖",
  },
  {
    label: "运行日志",
    path: "/logs",
    icon: SysLogsIcon,
    shortcutId: "logs",
    title: "查看 Agent、网关与错误日志并导出",
  },
  {
    label: "调试与排障",
    path: "/debug",
    icon: SysDebugIcon,
    shortcutId: "debug",
    title: "前端事件、请求错误与一键导出诊断包",
  },
  {
    label: "命令行",
    path: "/console",
    icon: AiTerminalIcon,
    shortcutId: "console",
    title: "在桌面端直接运行 Hermes 命令行工具",
  },
];

export const UPDATES_ABOUT_ITEMS: readonly AdvancedItem[] = [
  {
    label: "软件更新",
    path: "/updates",
    icon: UiUpdateIcon,
    shortcutId: "updates",
    title: "检查更新、查看更新日志与切换更新渠道",
  },
  {
    label: "关于",
    path: "/about",
    icon: SysInfoIcon,
    shortcutId: "about",
    title: "版本信息、社区入口、企业服务与条款政策",
  },
];

// Preserved legacy aliases so existing callers/imports keep working cleanly.
export const SETTINGS_ITEMS: readonly AdvancedItem[] = [
  ...PREFERENCES_ITEMS,
  ...ENGINE_ITEMS,
];

export const OBSERVABILITY_MAINTENANCE_ITEMS: readonly AdvancedItem[] = [
  ...DIAGNOSTICS_ITEMS,
  ...UPDATES_ABOUT_ITEMS,
];

export const ADVANCED_SECTIONS: readonly {
  label: string;
  items: readonly AdvancedItem[];
}[] = [
  { label: "偏好设置", items: PREFERENCES_ITEMS },
  { label: "引擎与连接", items: ENGINE_ITEMS },
  { label: "观测与诊断", items: DIAGNOSTICS_ITEMS },
  { label: "更新与关于", items: UPDATES_ABOUT_ITEMS },
];

export const ADVANCED_ITEMS: readonly AdvancedItem[] = [
  ...PREFERENCES_ITEMS,
  ...ENGINE_ITEMS,
  ...DIAGNOSTICS_ITEMS,
  ...UPDATES_ABOUT_ITEMS,
];

const EXPANDABLE_ADVANCED_ITEMS: readonly AdvancedItem[] = ADVANCED_ITEMS.filter(
  (item) => Boolean(item.children?.length),
);

function DiagnosticsStatusIndicator() {
  const { data: status, isError } = useStatus();
  const rawState = status?.gateway_state?.trim().toLowerCase() ?? "";
  const gatewayErrored = rawState === "error" || rawState === "failed" || rawState === "crashed";
  if (!isError && !gatewayErrored) return null;
  const tone = isError ? "error" : "warn";
  const label = isError ? "内核离线或健康检查异常" : "消息网关状态异常";
  return (
    <span
      className={s.itemStatusDot}
      data-testid="sidebar-diagnostics-status-dot"
      data-tone={tone}
      aria-label={label}
      title={label}
    />
  );
}

function formatSidebarUpdateBadge(phase: string, targets: readonly { version: string }[]): string | null {
  if (phase === "ready") return "待重启";
  if (phase === "downloading") return "下载中";
  if (phase === "waiting") return "待更新";
  if (phase === "error") return "更新异常";
  if (phase === "available" || targets.length > 0) {
    const version = targets[0]?.version?.trim();
    if (version) return version.startsWith("v") ? version : `v${version}`;
    return "有更新";
  }
  return null;
}

function AdvancedNavItemRow({
  item,
  active,
  expanded,
  pinned,
  pathname,
  search,
  hasQueryClient,
  updateBadge,
  getPrefetchHandlers,
  onNavigate,
  onToggleSubtree,
  onContextMenu,
}: {
  item: AdvancedItem;
  active: boolean;
  expanded: boolean;
  pinned: boolean;
  pathname: string;
  search: string;
  hasQueryClient: boolean;
  updateBadge: string | null;
  getPrefetchHandlers: ReturnType<typeof useRoutePrefetchHandlers>;
  onNavigate: (path: string) => void;
  onToggleSubtree: (item: AdvancedItem, currentlyExpanded: boolean) => void;
  onContextMenu: (event: React.MouseEvent<HTMLDivElement>) => void;
}) {
  const groupRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const Icon = item.icon;
  const hasChildren = Boolean(item.children?.length);

  return (
    <div ref={groupRef} className={s.treeGroup}>
      <div
        ref={rowRef}
        className={s.itemRow}
        data-active={active ? "true" : undefined}
        data-branch-expanded={expanded ? "true" : undefined}
        onContextMenu={onContextMenu}
      >
        <button
          type="button"
          className={s.item}
          data-sidebar-nav-item={item.path}
          data-active={active ? "true" : undefined}
          data-branch-expanded={expanded ? "true" : undefined}
          onClick={() => onNavigate(item.path)}
          title={item.title ?? item.label}
          {...getPrefetchHandlers(item.path)}
        >
          <span className={s.itemIcon}>
            <Icon size={16} />
          </span>
          <span className={s.itemLabel}>{item.label}</span>
          {item.path === "/health" && hasQueryClient ? <DiagnosticsStatusIndicator /> : null}
          {item.path === "/updates" && updateBadge ? (
            <span
              className={s.itemMetaPill}
              data-testid="sidebar-update-badge"
              aria-label={`有可用更新 ${updateBadge}`}
            >
              {updateBadge}
            </span>
          ) : null}
        </button>

        {hasChildren ? (
          <button
            type="button"
            className={s.expandBtn}
            data-testid={`sidebar-expand-${item.shortcutId}`}
            aria-label={expanded ? `收起${item.label}子菜单` : `展开${item.label}子菜单`}
            aria-expanded={expanded}
            onClick={() => onToggleSubtree(item, expanded)}
          >
            <CollapsibleChevron open={expanded} lockstep size={12} />
          </button>
        ) : null}

        <SidebarPinButton
          shortcutId={item.shortcutId}
          label={item.label}
          pinned={pinned}
        />
      </div>

      {hasChildren && item.children ? (
        <Collapsible
          open={expanded}
          mode="fold"
          progressTargetRef={groupRef}
          anchorRef={rowRef}
        >
          <div
            className={s.subList}
            data-testid={`sidebar-subtree-${item.shortcutId}`}
          >
            {item.children.map((sub) => {
              const SubIcon = sub.icon;
              const subActive = sub.matches
                ? sub.matches(pathname, search)
                : isRoute(pathname, sub.path);
              return (
                <Link
                  key={sub.path}
                  to={sub.path}
                  className={s.subItem}
                  data-active={subActive ? "true" : undefined}
                  aria-current={subActive ? "page" : undefined}
                  title={sub.title ?? sub.label}
                  {...getPrefetchHandlers(prefetchPathOf(sub.path))}
                >
                  <span className={s.subItemIcon} aria-hidden="true">
                    <SubIcon size={16} aria-hidden="true" />
                  </span>
                  <span className={s.subItemLabel}>{sub.label}</span>
                </Link>
              );
            })}
          </div>
        </Collapsible>
      ) : null}
    </div>
  );
}

export function AdvancedSidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const getPrefetchHandlers = useRoutePrefetchHandlers();
  const queryClient = useContext(QueryClientContext);
  const { state: updateState } = useSoftwareUpdate();
  const pinnedSet = usePinnedRailShortcutSet();
  const pinMenu = useSidebarPinContextMenu();

  const [manualExpanded, setManualExpanded] = useState<Partial<Record<string, boolean>>>({});

  const updateBadge =
    showsUpdateIndicator(updateState) || updateState.targets.length > 0
      ? formatSidebarUpdateBadge(updateState.phase, updateState.targets)
      : null;

  const isActive = (item: AdvancedItem) =>
    item.matches
      ? item.matches(location.pathname)
      : isRoute(location.pathname, item.path);

  const prevBranchesRef = useRef<Record<string, boolean>>({});
  const activeBranchSignature = EXPANDABLE_ADVANCED_ITEMS.map(
    (item) => `${item.path}:${isActive(item) ? "1" : "0"}`,
  ).join("|");

  useEffect(() => {
    const prev = prevBranchesRef.current;
    const entering: string[] = [];
    const nextSnapshot: Record<string, boolean> = {};
    for (const item of EXPANDABLE_ADVANCED_ITEMS) {
      const nowActive = item.matches
        ? item.matches(location.pathname)
        : isRoute(location.pathname, item.path);
      nextSnapshot[item.path] = nowActive;
      if (nowActive && prev[item.path] === false) {
        entering.push(item.path);
      }
    }
    prevBranchesRef.current = nextSnapshot;
    if (entering.length === 0) return;
    setManualExpanded((current) => {
      let changed = false;
      const next = { ...current };
      for (const path of entering) {
        if (path in next) {
          delete next[path];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [activeBranchSignature, location.pathname]);

  const isSubtreeExpanded = (item: AdvancedItem, branchActive: boolean) => {
    if (!item.children?.length) return false;
    return manualExpanded[item.path] ?? branchActive;
  };

  const toggleSubtree = (item: AdvancedItem, currentlyExpanded: boolean) => {
    setManualExpanded((prev) => ({
      ...prev,
      [item.path]: !currentlyExpanded,
    }));
  };

  return (
    <aside className={s.sidebar} aria-label="高级侧栏">
      <div className={s.scrollY}>
        {ADVANCED_SECTIONS.map((section) => (
          <section key={section.label} className={s.section}>
            <div className={s.label}>
              <span>{section.label}</span>
            </div>
            {section.items.map((item) => {
              const active = isActive(item);
              const expanded = isSubtreeExpanded(item, active);
              const pinned = pinnedSet.has(item.shortcutId);
              return (
                <AdvancedNavItemRow
                  key={item.path}
                  item={item}
                  active={active}
                  expanded={expanded}
                  pinned={pinned}
                  pathname={location.pathname}
                  search={location.search}
                  hasQueryClient={Boolean(queryClient)}
                  updateBadge={updateBadge}
                  getPrefetchHandlers={getPrefetchHandlers}
                  onNavigate={(path) => navigate(path)}
                  onToggleSubtree={toggleSubtree}
                  onContextMenu={(event) => pinMenu.openMenu(item.shortcutId, item.label, event)}
                />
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
