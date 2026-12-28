import { ModelsHubTabs } from "@/components/app-shell/config-hub-tabs";
import { useModelsHubMeta } from "@/hooks/use-models-hub-meta";
import { SectionShell } from "./section-shell";
import { SubscriptionsSection } from "./settings-subscriptions-section";

export function SubscriptionsRoute() {
  const { sub, counts } = useModelsHubMeta();
  return (
    <SectionShell
      title="模型"
      sub={sub}
      tabs={<ModelsHubTabs active="subscriptions" counts={counts} />}
    >
      <SubscriptionsSection />
    </SectionShell>
  );
}
