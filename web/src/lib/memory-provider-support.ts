import type { VisibleMemoryProvider } from "@/hooks/use-memory";
import { VISIBLE_MEMORY_PROVIDERS } from "@/hooks/use-memory";

/**
 * D-0061: from the 0.23 kernel on, Core's Hindsight plugin needs hindsight-client >= 0.10.1, but the
 * bundled runtime still pins 0.6.1 and the wheel is not being upgraded. Desktop hides Hindsight for
 * those kernels; the 0.21/0.22 kernels keep it. An unknown version (status not loaded yet) keeps the
 * full list, so the 0.21 kernel never loses the entry.
 */
const HINDSIGHT_HIDDEN_FROM: readonly [number, number] = [0, 23];

function kernelSeries(version: string | null | undefined): [number, number] | null {
  const match = version?.trim().replace(/^[vV]/, "").match(/^(\d+)\.(\d+)\.\d+/);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

export function isMemoryProviderSupported(
  provider: VisibleMemoryProvider,
  kernelVersion: string | null | undefined,
): boolean {
  if (provider !== "hindsight") return true;
  const series = kernelSeries(kernelVersion);
  if (!series) return true;
  const [major, minor] = series;
  const [hideMajor, hideMinor] = HINDSIGHT_HIDDEN_FROM;
  return major < hideMajor || (major === hideMajor && minor < hideMinor);
}

export function memoryProvidersForKernel(
  kernelVersion: string | null | undefined,
): VisibleMemoryProvider[] {
  return VISIBLE_MEMORY_PROVIDERS.filter((provider) => isMemoryProviderSupported(provider, kernelVersion));
}
