import { useStatus } from "@/hooks/use-status";
import { DiagnosticsTabs } from "@/components/app-shell/advanced-hub-tabs";
import { HealthGrid } from "@/components/panel/health-grid";
import { formatHealthSubtitle } from "@/lib/health-subtitle";
import { SectionShell } from "./section-shell";

export function HealthRoute() {
  const { data: status, isError } = useStatus();
  const sub = formatHealthSubtitle(status, isError);
  return (
    <SectionShell title="诊断与日志" sub={sub} tabs={<DiagnosticsTabs active="health" />}>
      <HealthGrid variant="page" />
    </SectionShell>
  );
}
