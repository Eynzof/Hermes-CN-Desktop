import { MemoryBridgePage } from "@/components/memory/memory-bridge";
import { MemorySystemTabs } from "@/components/memory/memory-system-tabs";
import { SectionShell } from "./section-shell";

export function MemoryBridgeRoute() {
  return (
    <SectionShell
      title="跨工具记忆"
      sub="桥接本机其他 AI 编程工具的记忆文件"
      tabs={<MemorySystemTabs active="bridge" />}
    >
      <MemoryBridgePage />
    </SectionShell>
  );
}
