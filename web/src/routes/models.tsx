import { Navigate, useLocation } from "react-router-dom";
import { ModelsHubTabs } from "@/components/app-shell/config-hub-tabs";
import { useModelsHubMeta } from "@/hooks/use-models-hub-meta";
import { SectionShell } from "./section-shell";
import { ModelsSection } from "./settings-models-section";

function auxiliaryTaskTargetFromUrl(hash: string, search: string): string | null {
  const params = new URLSearchParams(search);
  const focus = params.get("focus")?.trim();
  if (focus) return focus;
  const section = params.get("section")?.trim();
  if (section?.startsWith("auxiliary-")) return section.slice("auxiliary-".length).trim() || null;
  if (hash.startsWith("#auxiliary-")) return hash.slice("#auxiliary-".length).trim() || null;
  return null;
}

function legacyRedirectForModelsHash(hash: string, search: string): string | null {
  if (hash === "#moa") return `/models/moa${search}`;
  if (hash === "#image-gen") return "/image-gen";
  if (hash === "#tool-keys") return "/env-vars";
  const auxTask = auxiliaryTaskTargetFromUrl(hash, search);
  if (auxTask === "vision") return "/vision";
  if (auxTask === "compression") return "/models/context";
  if (auxTask === "web_extract") return "/web";
  if (auxTask) return `/models/auxiliary?focus=${encodeURIComponent(auxTask)}`;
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
    <SectionShell title="主模型" sub={sub} tabs={<ModelsHubTabs active="main" counts={counts} />}>
      <ModelsSection />
    </SectionShell>
  );
}
