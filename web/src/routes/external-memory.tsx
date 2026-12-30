import { Navigate } from "react-router-dom";
import { AiDatabaseIcon, AiMemoryExtIcon, UiSlidersIcon } from "@hermes/icons";
import { useSupportedMemoryProviders } from "@/hooks/use-memory-provider-support";
import { MemoryBackendsPanel } from "@/components/memory/memory-backends-panel";
import { MemorySystemTabs } from "@/components/memory/memory-system-tabs";
import { MEMORY_BACKEND_META } from "@/components/memory/memory-backend-utils";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import type { VisibleMemoryProvider } from "@/hooks/use-memory";
import { SectionShell } from "./section-shell";
import { SettingsHero } from "./settings-hero";
import s from "./external-memory.module.css";

export interface ExternalMemoryRouteProps {
  page: "config" | VisibleMemoryProvider;
}

const PAGE_COPY = {
  config: {
    title: "外置记忆",
    sub: "外置记忆配置",
    eyebrow: "Hermes Agent 外置记忆",
    heading: "外置记忆配置",
    description: "查看当前档案启用的记忆后端及总体状态，并进入外置记忆后端完成接入配置。",
    icon: UiSlidersIcon,
  },
  openviking: {
    title: "OpenViking",
    sub: "外置记忆 / OpenViking",
    eyebrow: "Hermes Agent 外置记忆",
    heading: "OpenViking 连接与监控",
    description: MEMORY_BACKEND_META.openviking.description,
    icon: AiDatabaseIcon,
  },
  hindsight: {
    title: "Hindsight",
    sub: "外置记忆 / Hindsight",
    eyebrow: "Hermes Agent 外置记忆",
    heading: "Hindsight 连接与监控",
    description: MEMORY_BACKEND_META.hindsight.description,
    icon: AiMemoryExtIcon,
  },
} as const;

export function ExternalMemoryRoute({ page }: ExternalMemoryRouteProps) {
  const supported = useSupportedMemoryProviders();
  // D-0061: a backend this kernel cannot run (Hindsight from 0.23 on) has no page of its own.
  if (page !== "config" && !supported.includes(page)) return <Navigate to="/memconfig" replace />;
  const copy = PAGE_COPY[page];
  const Icon = copy.icon;
  return (
    <SectionShell title={copy.title} sub={copy.sub} tabs={<MemorySystemTabs active={page} />}>
      <SettingsHero
        icon={<Icon size={24} />}
        eyebrow={copy.eyebrow}
        title={copy.heading}
        description={copy.description}
      />
      <div className={s.externalMemoryPage}>
        <PlacementSlot slot="memory.external" requireVerified className={s.slot} />
        <MemoryBackendsPanel view={page} />
      </div>
    </SectionShell>
  );
}
