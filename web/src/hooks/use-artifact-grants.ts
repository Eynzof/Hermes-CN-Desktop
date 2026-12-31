import { useQueries } from "@tanstack/react-query";
import { parseArtifactSandboxInfo, type ArtifactSandboxInfo } from "@hermes/protocol";
import { setPreviewOrigin } from "@/lib/external-links";
import { isCurrentProfileGeneration, useProfileSwitchGeneration } from "@/lib/session-profile";
import { artifactKeys } from "./use-artifacts";

interface ArtifactScope {
  profile: string;
  slug: string;
  version: number;
}

const liveGrants = new Map<string, { info: ArtifactSandboxInfo; expires: number; generation: number }>();

/** Native grant metadata is the only source of owner and version for a copied loopback URL. */
export function lookupArtifactGrant(url: string): ArtifactSandboxInfo | null {
  const parsed = new URL(url);
  const prefix = parsed.pathname.split("/").slice(0, 3).join("/");
  const grant = liveGrants.get(parsed.origin + prefix);
  return grant && isCurrentProfileGeneration(grant.generation) && grant.expires > Date.now() ? grant.info : null;
}

export function useArtifactGrants(scopes: ArtifactScope[]) {
  const generation = useProfileSwitchGeneration();
  const grant = typeof window === "undefined" ? undefined : window.hermesDesktop?.grantArtifactPreview;
  return useQueries({
    queries: scopes.map((scope) => ({
      queryKey: [...artifactKeys.sandboxFor(scope.profile, generation), scope.slug, scope.version],
      enabled: Boolean(grant),
      queryFn: async () => {
        if (!grant) return null;
        const info = parseArtifactSandboxInfo(await grant(scope));
        if (!info.nonce || info.profile !== scope.profile || info.slug !== scope.slug || info.version !== scope.version) {
          throw new Error("未获得当前产物的预览授权");
        }
        setPreviewOrigin(info.baseUrl);
        const key = info.baseUrl + "/p/" + info.nonce;
        liveGrants.delete(key);
        liveGrants.set(key, { info, generation, expires: Date.now() + 300_000 });
        if (liveGrants.size > 512) liveGrants.delete(liveGrants.keys().next().value!);
        return info;
      },
      staleTime: 180_000,
      refetchInterval: 240_000,
      retry: false,
    })),
  });
}
