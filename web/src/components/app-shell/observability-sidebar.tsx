import { useLocation, useNavigate } from "react-router-dom";
import {
  SysAnalyticsIcon,
  SysDebugIcon,
  SysHealthIcon,
  SysLogsIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { useRoutePrefetchHandlers } from "@/hooks/use-route-prefetch";
import s from "./debug-sidebar.module.css";

interface ObservabilityItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
}

const ITEMS: readonly ObservabilityItem[] = [
  { label: "健康检查", path: "/health", icon: SysHealthIcon },
  { label: "数据分析", path: "/analytics", icon: SysAnalyticsIcon },
  { label: "日志", path: "/logs", icon: SysLogsIcon },
  { label: "Debug", path: "/debug", icon: SysDebugIcon },
];

export function ObservabilitySidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const getPrefetchHandlers = useRoutePrefetchHandlers();

  const isActive = (path: string) =>
    location.pathname === path || location.pathname.startsWith(path + "/");

  return (
    <aside className={s.sidebar} aria-label="可观测侧栏">
      <div className={s.scrollY}>
        <section className={s.section}>
          <div className={s.label}>
            <span>{"§04 · 可观测".replace(/^§\d+ · /, "")}</span>
          </div>
          {ITEMS.map((item) => {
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
      </div>
    </aside>
  );
}
