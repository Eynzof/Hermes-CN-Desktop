import { useStatus } from "@/hooks/use-status";
import { memoryProvidersForKernel } from "@/lib/memory-provider-support";
import type { VisibleMemoryProvider } from "@/hooks/use-memory";

/** External memory providers this kernel can run (D-0061 hides Hindsight from the 0.23 kernel on). */
export function useSupportedMemoryProviders(): VisibleMemoryProvider[] {
  const status = useStatus();
  return memoryProvidersForKernel(status.data?.version);
}
