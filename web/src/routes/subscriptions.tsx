import { SectionShell } from "./section-shell";
import { SubscriptionsSection } from "./settings-subscriptions-section";

export function SubscriptionsRoute() {
  return (
    <SectionShell title="订阅">
      <SubscriptionsSection />
    </SectionShell>
  );
}
