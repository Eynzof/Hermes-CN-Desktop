import { useLocation, useNavigate } from "react-router-dom";
import {
  AiModelIcon,
  DocFileConfigIcon,
  ImConnectIcon,
  SysAnalyticsIcon,
  SysDebugIcon,
  SysEnvIcon,
  SysHealthIcon,
  SysInfoIcon,
  SysLogsIcon,
  UiBellIcon,
  UiPaletteIcon,
  UiSlidersIcon,
  UiUpdateIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { useRoutePrefetchHandlers } from "@/hooks/use-route-prefetch";
import s from "./debug-sidebar.module.css";

interface AdvancedItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
}

export const OBSERVABILITY_ITEMS: readonly AdvancedItem[] = [
  { label: "健康检查", path: "/health", icon: SysHealthIcon },
  { label: "数据分析", path: "/analytics", icon: SysAnalyticsIcon },
  { label: "日志", path: "/logs", icon: SysLogsIcon },
  { label: "Debug", path: "/debug", icon: SysDebugIcon },
];

export const ADVANCED_ITEMS: readonly AdvancedItem[] = [
  { label: "常规", path: "/common", icon: UiSlidersIcon },
  { label: "通知", path: "/notifications", icon: UiBellIcon },
  { label: "主题", path: "/theme", icon: UiPaletteIcon },
  { label: "配置", path: "/config", icon: DocFileConfigIcon },
  { label: "连接", path: "/connection", icon: ImConnectIcon },
  { label: "内核", path: "/kernel", icon: AiModelIcon },
  { label: "环境", path: "/env", icon: SysEnvIcon },
  { label: "软件更新", path: "/updates", icon: UiUpdateIcon },
  { label: "关于", path: "/about", icon: SysInfoIcon },
];

const SECTIONS: readonly {
  label: string;
  items: readonly AdvancedItem[];
}[] = [
  { label: "§051 · 可观测", items: OBSERVABILITY_ITEMS },
  { label: "§052 · 高级", items: ADVANCED_ITEMS },
];

export function AdvancedSidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const getPrefetchHandlers = useRoutePrefetchHandlers();

  const isActive = (path: string) =>
    location.pathname === path || location.pathname.startsWith(`${path}/`);

  return (
    <aside className={s.sidebar} aria-label="高级侧栏">
      <div className={s.scrollY}>
        {SECTIONS.map((section) => (
          <section key={section.label} className={s.section}>
            <div className={s.label}>
              <span>{section.label.replace(/^§\d+ · /, "")}</span>
            </div>
            {section.items.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.path}
                  type="button"
                  className={s.item}
                  data-active={isActive(item.path) ? "true" : undefined}
                  onClick={() => navigate(item.path)}
                  title={item.label}
                  {...getPrefetchHandlers(item.path)}
                >
                  <span className={s.itemIcon}>
                    <Icon size={16} />
                  </span>
                  <span className={s.itemLabel}>{item.label}</span>
                </button>
              );
            })}
          </section>
        ))}
      </div>
    </aside>
  );
}
