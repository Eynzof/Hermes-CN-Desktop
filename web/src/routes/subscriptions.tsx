import { useModelsHubMeta } from "@/hooks/use-models-hub-meta";
import { SectionShell } from "./section-shell";
import { SubscriptionsSection } from "./settings-subscriptions-section";

export function SubscriptionsRoute() {
  const { sub } = useModelsHubMeta();
  return (
    <SectionShell title="账号订阅" sub={sub}>
      <SubscriptionsSection />
    </SectionShell>
  );
}
