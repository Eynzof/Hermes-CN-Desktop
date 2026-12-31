import { Navigate, useParams } from "react-router-dom";
import { AiDatabaseIcon, AiMemoryExtIcon, NavDocsIcon, UiSlidersIcon } from "@hermes/icons";
import { useSupportedMemoryProviders } from "@/hooks/use-memory-provider-support";
import { MemoryBackendsPanel } from "@/components/memory/memory-backends-panel";
import { MemorySystemTabs } from "@/components/memory/memory-system-tabs";
import { getMemoryBackendMeta, MEMORY_BACKEND_META } from "@/components/memory/memory-backend-utils";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import { WIKI_MEMORY_PROVIDER_ID } from "@/hooks/use-wiki-memory";
import { SectionShell } from "./section-shell";
import { SettingsHero } from "./settings-hero";
import s from "./external-memory.module.css";

export interface ExternalMemoryRouteProps {
  page?: "config" | string;
}

const STATIC_PAGE_COPY: Record<string, {
  title: string;
  sub: string;
  eyebrow: string;
  heading: string;
  description: string;
  icon: typeof UiSlidersIcon;
}> = {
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
};

export function ExternalMemoryRoute({ page: pageProp }: ExternalMemoryRouteProps) {
  const params = useParams<{ provider?: string }>();
  const page = pageProp ?? (params.provider ? decodeURIComponent(params.provider) : "config");
  const supported = useSupportedMemoryProviders();
  // D-0061: only Hindsight is kernel-gated; all other dynamic providers remain accessible.
  if (page === "hindsight" && !supported.includes("hindsight")) return <Navigate to="/memconfig" replace />;
  const meta = getMemoryBackendMeta(page);
  const copy = STATIC_PAGE_COPY[page] ?? {
    title: meta.label,
    sub: `外置记忆 / ${meta.label}`,
    eyebrow: "Hermes Agent 外置记忆",
    heading: `${meta.label} 配置与状态`,
    description: meta.description,
    icon: page === WIKI_MEMORY_PROVIDER_ID ? NavDocsIcon : AiDatabaseIcon,
  };
  const Icon = copy.icon;
  const activeTab = page === "openviking" || page === "hindsight" ? page : "config";
  return (
    <SectionShell title={copy.title} sub={copy.sub} tabs={<MemorySystemTabs active={activeTab} />}>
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
