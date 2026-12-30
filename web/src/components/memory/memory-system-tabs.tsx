import { useMemo, type ReactNode } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import {
  AiDatabaseIcon,
  AiMemoryExtIcon,
  AiMemoryIcon,
  ImConnectIcon,
  UiSlidersIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { PageTabs, type PageTabItem } from "@hermes/shared-ui";
import { runtime } from "@/lib/runtime";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { useSupportedMemoryProviders } from "@/hooks/use-memory-provider-support";

export type MemorySystemTabId = "memory" | "config" | "bridge" | "openviking" | "hindsight";

export interface MemorySystemTabMeta {
  value: MemorySystemTabId;
  label: string;
  path: string;
  icon: HermesIconComponent;
  desktopOnly?: boolean;
  provider?: "openviking" | "hindsight";
}

export const MEMORY_SYSTEM_TABS: readonly MemorySystemTabMeta[] = [
  { value: "memory", label: "内置记忆", path: "/memory", icon: AiMemoryIcon },
  { value: "config", label: "外置记忆", path: "/memconfig", icon: UiSlidersIcon },
  { value: "bridge", label: "跨工具记忆", path: "/memory/bridge", icon: ImConnectIcon, desktopOnly: true },
  { value: "openviking", label: "OpenViking", path: "/openviking", icon: AiDatabaseIcon, provider: "openviking" },
  { value: "hindsight", label: "Hindsight", path: "/hindsight", icon: AiMemoryExtIcon, provider: "hindsight" },
];

const PATH_BY_TAB: Record<MemorySystemTabId, string> = {
  memory: "/memory",
  config: "/memconfig",
  bridge: "/memory/bridge",
  openviking: "/openviking",
  hindsight: "/hindsight",
};

export interface MemorySystemTabsProps {
  active: MemorySystemTabId;
  end?: ReactNode;
}

function MemorySystemTabsInner({ active, end }: MemorySystemTabsProps) {
  const navigate = useNavigate();
  const supported = useSupportedMemoryProviders();
  const pendingSummary = useMemoryPendingSummary();
  const pendingCount = pendingSummary.data?.pendingCount ?? 0;

  const isDesktop = runtime.platform === "tauri";

  const items = useMemo<readonly PageTabItem<MemorySystemTabId>[]>(() => {
    return MEMORY_SYSTEM_TABS.filter(
      (tab) =>
        (!tab.desktopOnly || isDesktop) &&
        (!tab.provider || supported.includes(tab.provider)),
    ).map((tab) => {
      const Icon = tab.icon;
      return {
        value: tab.value,
        label: tab.label,
        icon: <Icon size={16} />,
        count:
          tab.value === "memory" && pendingCount > 0
            ? pendingCount > 99
              ? "99+"
              : pendingCount
            : undefined,
      };
    });
  }, [isDesktop, pendingCount, supported]);

  return (
    <PageTabs
      aria-label="记忆系统"
      items={items}
      value={active}
      onValueChange={(next) => {
        if (next !== active) navigate(PATH_BY_TAB[next]);
      }}
      end={end}
    />
  );
}

export function MemorySystemTabs({ active, end }: MemorySystemTabsProps) {
  const inRouter = useInRouterContext();
  if (!inRouter) return end ? <>{end}</> : null;
  return <MemorySystemTabsInner active={active} end={end} />;
}
