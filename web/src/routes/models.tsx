import { Navigate, useLocation } from "react-router-dom";
import { ModelsHubTabs } from "@/components/app-shell/config-hub-tabs";
import { useModelsHubMeta } from "@/hooks/use-models-hub-meta";
import { SectionShell } from "./section-shell";
import { ModelsSection } from "./settings-models-section";

function legacyRedirectForModelsHash(hash: string, search: string): string | null {
  if (hash === "#moa") return `/models/moa${search}`;
  if (hash === "#image-gen") return "/image-gen";
  if (hash === "#auxiliary-vision") return "/vision";
  if (hash === "#auxiliary-compression") return "/models/context";
  if (hash === "#auxiliary-web_extract") return "/web";
  if (hash === "#tool-keys") return "/env-vars";
  if (hash.startsWith("#auxiliary-")) return `/models/auxiliary${hash}`;
  return null;
}

export function ModelsRoute() {
  const { hash, search } = useLocation();
  const { sub, counts } = useModelsHubMeta();

  const legacyTarget = legacyRedirectForModelsHash(hash, search);
  if (legacyTarget) {
    return <Navigate to={legacyTarget} replace />;
  }

  return (
    <SectionShell title="模型" sub={sub} tabs={<ModelsHubTabs active="main" counts={counts} />}>
      <ModelsSection />
    </SectionShell>
  );
}
