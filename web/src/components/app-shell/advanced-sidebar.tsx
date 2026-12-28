import { useContext } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ImGatewayIcon,
  SysAnalyticsIcon,
  SysHealthIcon,
  UiSlidersIcon,
  UiUpdateIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { useRoutePrefetchHandlers } from "@/hooks/use-route-prefetch";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { useStatus } from "@/hooks/use-status";
import { showsUpdateIndicator } from "@/lib/software-update";
import {
  isDiagnosticsRoute,
  isEngineRoute,
  isPreferencesRoute,
  isUpdatesAboutRoute,
} from "./advanced-hub-tabs";
import s from "./debug-sidebar.module.css";

export interface AdvancedItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
  title?: string;
  matches?: (pathname: string) => boolean;
}

export const SETTINGS_ITEMS: readonly AdvancedItem[] = [
  {
    label: "偏好设置",
    path: "/common",
    icon: UiSlidersIcon,
    title: "常规、外观、通知与安全隐私",
    matches: isPreferencesRoute,
  },
  {
    label: "引擎与连接",
    path: "/connection",
    icon: ImGatewayIcon,
    title: "连接与访问、后台服务、内核管理、高级参数与密钥环境变量",
    matches: isEngineRoute,
  },
];

export const OBSERVABILITY_MAINTENANCE_ITEMS: readonly AdvancedItem[] = [
  {
    label: "数据分析",
    path: "/analytics",
    icon: SysAnalyticsIcon,
    title: "Token 用量、模型分布与性能指标",
  },
  {
    label: "诊断与日志",
    path: "/health",
    icon: SysHealthIcon,
    title: "健康检查、本机环境、运行日志、调试排障与命令行",
    matches: isDiagnosticsRoute,
  },
  {
    label: "更新与关于",
    path: "/updates",
    icon: UiUpdateIcon,
    title: "软件更新、更新日志与关于 Hermes",
    matches: isUpdatesAboutRoute,
  },
];

export const ADVANCED_SECTIONS: readonly {
  label: string;
  items: readonly AdvancedItem[];
}[] = [
  { label: "设置", items: SETTINGS_ITEMS },
  { label: "观测与维护", items: OBSERVABILITY_MAINTENANCE_ITEMS },
];

export const ADVANCED_ITEMS: readonly AdvancedItem[] = [
  ...SETTINGS_ITEMS,
  ...OBSERVABILITY_MAINTENANCE_ITEMS,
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
              return (
                <button
                  key={item.path}
                  type="button"
                  className={s.item}
                  data-active={isActive(item) ? "true" : undefined}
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
              );
            })}
          </section>
        ))}
      </div>
    </aside>
  );
}
