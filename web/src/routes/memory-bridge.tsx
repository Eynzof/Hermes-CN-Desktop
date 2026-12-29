import { MemorySystemTabs } from "@/components/memory/memory-system-tabs";
import { MemoryBridgePage } from "@/components/memory/memory-bridge";
import { SectionShell } from "./section-shell";

export function MemoryBridgeRoute() {
  return (
    <SectionShell title="记忆系统" sub="跨工具记忆" tabs={<MemorySystemTabs active="bridge" />}>
      <MemoryBridgePage />
    </SectionShell>
  );
}
