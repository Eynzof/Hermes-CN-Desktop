import { useQuery } from "@tanstack/react-query";
import { ToolsetConfig } from "@hermes/protocol";
import { buildCapabilities } from "@/lib/capability-overview";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import { runtime } from "@/lib/runtime";
import { useActiveProfileName } from "./use-profiles";
import { useConfig, useModelInfo } from "./use-config";
import { useToolsets } from "./use-context-inventory";
import { useMemoryProviders } from "./use-memory";
import { useSupportedMemoryProviders } from "./use-memory-provider-support";

function useToolsetConfig(name: "web" | "browser", profile: string) {
  return useQuery({
    queryKey: ["toolsets", profile, "config", name],
    queryFn: ({ signal }) =>
      fetchJSON(withProfileQuery(`/api/tools/toolsets/${name}/config`, profile), { signal }, ToolsetConfig),
    enabled: runtime.isBackendReady(),
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useCapabilityOverview() {
  const profile = useActiveProfileName();
  const config = useConfig();
  const model = useModelInfo();
  const toolsets = useToolsets(runtime.isBackendReady(), profile);
  const providers = useMemoryProviders({ enabled: runtime.isBackendReady() });
  const supported = useSupportedMemoryProviders();
  const web = useToolsetConfig("web", profile);
  const browser = useToolsetConfig("browser", profile);
  const queries = [config, model, toolsets, providers, web, browser];

  return {
    profile,
    model: model.data?.model,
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
