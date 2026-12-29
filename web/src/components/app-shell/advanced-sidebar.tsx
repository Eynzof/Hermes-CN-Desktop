import { useContext } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import {
  AiTerminalIcon,
  DocFileConfigIcon,
  ImConnectIcon,
  ImDriveIcon,
  ImGatewayIcon,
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

export interface AdvancedItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
  shortcutId: RailShortcutId;
  title?: string;
  matches?: (pathname: string) => boolean;
}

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

export function AdvancedSidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const getPrefetchHandlers = useRoutePrefetchHandlers();
  const queryClient = useContext(QueryClientContext);
  const { state: updateState } = useSoftwareUpdate();
  const pinnedSet = usePinnedRailShortcutSet();
  const pinMenu = useSidebarPinContextMenu();

  const updateBadge =
    showsUpdateIndicator(updateState) || updateState.targets.length > 0
      ? formatSidebarUpdateBadge(updateState.phase, updateState.targets)
      : null;

  const isActive = (item: AdvancedItem) =>
    item.matches
      ? item.matches(location.pathname)
      : location.pathname === item.path || location.pathname.startsWith(`${item.path}/`);

  return (
    <aside className={s.sidebar} aria-label="高级侧栏">
      <div className={s.scrollY}>
        {ADVANCED_SECTIONS.map((section) => (
          <section key={section.label} className={s.section}>
            <div className={s.label}>
              <span>{section.label}</span>
            </div>
            {section.items.map((item) => {
              const Icon = item.icon;
              const active = isActive(item);
              const pinned = pinnedSet.has(item.shortcutId);
              return (
                <div
                  key={item.path}
                  className={s.itemRow}
                  data-active={active ? "true" : undefined}
                  onContextMenu={(event) => pinMenu.openMenu(item.shortcutId, item.label, event)}
                >
                  <button
                    type="button"
                    className={s.item}
                    data-sidebar-nav-item={item.path}
                    data-active={active ? "true" : undefined}
                    onClick={() => navigate(item.path)}
                    title={item.title ?? item.label}
                    {...getPrefetchHandlers(item.path)}
                  >
                    <span className={s.itemIcon}>
                      <Icon size={16} />
                    </span>
                    <span className={s.itemLabel}>{item.label}</span>
                    {item.path === "/health" && queryClient ? <DiagnosticsStatusIndicator /> : null}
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
                  <SidebarPinButton
                    shortcutId={item.shortcutId}
                    label={item.label}
                    pinned={pinned}
                  />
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
