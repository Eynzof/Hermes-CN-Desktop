import { useLocation, useNavigate } from "react-router-dom";
import { AiCronIcon } from "@hermes/icons";
import { useRoutePrefetchHandlers } from "@/hooks/use-route-prefetch";
import s from "./debug-sidebar.module.css";

export function AutomationSidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const getPrefetchHandlers = useRoutePrefetchHandlers();
  const active = location.pathname === "/cron" || location.pathname.startsWith("/cron/");

  return (
    <aside className={s.sidebar} aria-label="自动化侧栏">
      <div className={s.scrollY}>
        <section className={s.section}>
          <div className={s.label}>
            <span>{"§04 · 自动化".replace(/^§\d+ · /, "")}</span>
          </div>
          <button
            type="button"
            className={s.item}
            data-active={active ? "true" : undefined}
            onClick={() => navigate("/cron")}
            title="定时任务"
            {...getPrefetchHandlers("/cron")}
          >
            <span className={s.itemIcon}>
              <AiCronIcon size={16} />
            </span>
            <span className={s.itemLabel}>定时任务</span>
          </button>
        </section>
      </div>
    </aside>
  );
}
