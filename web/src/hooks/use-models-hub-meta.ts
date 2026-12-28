import { useMemo } from "react";
import { useConfig, useModelInfo } from "@/hooks/use-config";
import { useMoaConfig } from "@/hooks/use-moa-config";
import { useOAuthProviders } from "@/hooks/use-oauth-providers";
import { countCustomizedOwnedAuxiliary } from "@/lib/auxiliary-config";
import { partitionOAuthProviders } from "@/lib/subscription-providers";
import type { ModelsHubTabId } from "@/components/app-shell/config-hub-tabs";

export function useModelsHubMeta() {
  const { data: config } = useConfig();
  const { data: modelInfo } = useModelInfo();
  const { data: oauthProviders } = useOAuthProviders();
  const { data: moaData } = useMoaConfig();

  const sub = modelInfo?.model
    ? `当前主模型：${modelInfo.model}${modelInfo.provider ? `（${modelInfo.provider}）` : ""}`
    : "管理主模型、账号订阅、辅助模型、上下文与 MoA";

  const counts = useMemo<Partial<Record<ModelsHubTabId, number>>>(() => {
    const subsCount = partitionOAuthProviders(oauthProviders).connected.length;
    const auxCount = countCustomizedOwnedAuxiliary(config);
    const moaCount = moaData ? Object.keys(moaData.presets ?? {}).length : 0;
    return {
      subscriptions: subsCount || undefined,
      auxiliary: auxCount || undefined,
      moa: moaCount || undefined,
    };
  }, [config, moaData, oauthProviders]);

  return { sub, counts };
}
