import { ModelsHubTabs } from "@/components/app-shell/config-hub-tabs";
import { useModelsHubMeta } from "@/hooks/use-models-hub-meta";
import { SectionShell } from "./section-shell";
import { MoaPanel } from "./settings-moa-panel";

/**
 * 直接原样复用 H147 / PR #946 已合入 main 的 <MoaPanel />（双栏拓扑工作台），不做改版或简化。
 */
export function ModelsMoaRoute() {
  const { sub, counts } = useModelsHubMeta();
  return (
    <SectionShell title="多模型协作" sub={sub} tabs={<ModelsHubTabs active="moa" counts={counts} />}>
      <MoaPanel />
    </SectionShell>
  );
}
