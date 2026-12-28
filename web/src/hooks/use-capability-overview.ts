import { buildCapabilities } from "@/lib/capability-overview";
import { runtime } from "@/lib/runtime";
import { useActiveProfileName } from "./use-profiles";
import { useConfig, useModelInfo } from "./use-config";
import { useToolsets } from "./use-context-inventory";
import { useMemoryProviders } from "./use-memory";
import { useSupportedMemoryProviders } from "./use-memory-provider-support";
import { useToolsetConfig } from "./use-toolset-config";

export function useCapabilityOverview() {
  const profile = useActiveProfileName();
  const config = useConfig();
  const model = useModelInfo();
  const toolsets = useToolsets(runtime.isBackendReady(), profile);
  const providers = useMemoryProviders({ enabled: runtime.isBackendReady() });
  const supported = useSupportedMemoryProviders();
  const web = useToolsetConfig("web", runtime.isBackendReady(), profile);
  const browser = useToolsetConfig("browser", runtime.isBackendReady(), profile);
  const queries = [config, model, toolsets, providers, web, browser];
  const primaryVision =
    (typeof config.data?.model === "object" ? config.data?.model?.supports_vision : undefined) ??
    model.data?.capabilities?.supports_vision;

  return {
    profile,
    model: model.data?.model,
    provider: model.data?.provider,
    primaryVision,
    nodes: buildCapabilities({
      config: config.isError ? undefined : config.data,
      model: model.isError ? undefined : model.data,
      toolsets: toolsets.isError ? undefined : toolsets.data,
      providers: providers.isError ? undefined : providers.data,
      web: web.isError ? undefined : web.data,
      browser: browser.isError ? undefined : browser.data,
      supported,
    }),
    loading: queries.some((query) => query.isLoading),
    refreshing: queries.some((query) => query.isFetching),
    refresh: () => queries.forEach((query) => void query.refetch()),
  };
}
