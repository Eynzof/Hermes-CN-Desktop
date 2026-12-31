import { useStatus } from "@/hooks/use-status";
import { isMemoryProviderSupported, memoryProvidersForKernel } from "@/lib/memory-provider-support";

/** External memory providers this kernel can run (D-0061 hides Hindsight from the 0.23 kernel on). */
export function useSupportedMemoryProviders(): string[] {
  const status = useStatus();
  return memoryProvidersForKernel(status.data?.version);
}

/** Filter any dynamic provider list returned by Core against kernel rules (D-0061). */
export function useFilterSupportedMemoryProviders(): (provider: string) => boolean {
  const status = useStatus();
  const version = status.data?.version;
  return (provider: string) => isMemoryProviderSupported(provider, version);
}
