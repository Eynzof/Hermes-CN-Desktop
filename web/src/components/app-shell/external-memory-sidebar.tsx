import { Link, useLocation } from "react-router-dom";
import { Brain, BrainCircuit, Database, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { useSupportedMemoryProviders } from "@/hooks/use-memory-provider-support";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import s from "./debug-sidebar.module.css";

interface ExternalMemoryItem {
  label: string;
  path: string;
  icon: LucideIcon;
  exact?: boolean;
  title: string;
  /** Set on an external backend's entry; hidden when the kernel cannot run it (D-0061). */
  provider?: "openviking" | "hindsight";
}

export const EXTERNAL_MEMORY_ITEMS: readonly ExternalMemoryItem[] = [
  {
    label: "内置记忆",
    path: "/memory",
    icon: Brain,
    exact: true,
    title: "MEMORY.md / USER.md：Hermes 内置记忆与用户画像",
  },
  {
    label: "配置",
    path: "/memconfig",
    icon: SlidersHorizontal,
    exact: true,
    title: "查看当前启用后端与外置记忆总体状态",
  },
  {
    label: "OpenViking",
    path: "/openviking",
    provider: "openviking",
    icon: Database,
    title: "配置并监控 OpenViking",
  },
  {
    label: "Hindsight",
    path: "/hindsight",
    provider: "hindsight",
    icon: BrainCircuit,
    title: "配置并监控 Hindsight",
  },
];

export function ExternalMemorySidebar() {
  const location = useLocation();
  const supported = useSupportedMemoryProviders();
  const pendingSummary = useMemoryPendingSummary();
  const pendingCount = pendingSummary.data?.pendingCount ?? 0;
  const items = EXTERNAL_MEMORY_ITEMS.filter((item) => !item.provider || supported.includes(item.provider));
  const isActive = (item: ExternalMemoryItem) => item.exact
    ? location.pathname === item.path
    : location.pathname === item.path || location.pathname.startsWith(`${item.path}/`);

  return (
    <aside className={s.sidebar} aria-label="记忆系统侧栏">
      <div className={s.scrollY}>
        <section className={s.section}>
          <div className={s.label}>
            <span>§051 · 记忆系统</span>
            <span className={s.labelNum}>✕✕</span>
          </div>
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.path}
                to={item.path}
                className={s.item}
                data-active={isActive(item) ? "true" : undefined}
                title={item.title}
              >
                <span className={s.itemIcon}><Icon size={16} /></span>
                <span className={s.itemLabel}>{item.label}</span>
                {item.path === "/memory" && pendingCount > 0 ? (
                  <span
                    className={s.itemBadge}
                    data-testid="sidebar-memory-pending-badge"
                    aria-label={`${pendingCount} 条待审记忆`}
                  >
                    {pendingCount > 99 ? "99+" : pendingCount}
                  </span>
                ) : (
                  <span className={s.itemPath}>{item.path}</span>
                )}
              </Link>
            );
          })}
        </section>
      </div>
    </aside>
  );
}
