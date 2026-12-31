import { useStatus } from "@/hooks/use-status";
import { DiagnosticsTabs } from "@/components/app-shell/advanced-hub-tabs";
import { CommunityDoctor } from "@/components/health/community-doctor";
import { formatHealthSubtitle } from "@/lib/health-subtitle";
import { SectionShell } from "./section-shell";

export function HealthRoute() {
  const { data: status, isError } = useStatus();
  const sub = formatHealthSubtitle(status, isError);
  return (
    <SectionShell title="健康检查" sub={sub} tabs={<DiagnosticsTabs active="health" />}>
      <CommunityDoctor />
    </SectionShell>
  );
}
