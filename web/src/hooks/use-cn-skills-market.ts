import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  SkillHubInstallResponse,
  SkillsHubSearchResponse,
  SkillsHubSourcesResponse,
  ToolsPostSetupActionStatus,
  type SkillHubSourceInfo,
} from "@hermes/protocol";
import { invalidateCommandsCatalogCache } from "@/hooks/use-commands-catalog";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { isCommunityFeaturesEnabled } from "@/lib/remote-config";
import { explicitProfile, wireProfile, withProfileQuery } from "@/lib/session-profile";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { isRouteUnsupportedError } from "@/lib/http-error";
import { fetchJSON, postJSON } from "@/lib/transport";

export const CN_SKILLS_REGISTRY_SOURCE_ID = "cn-registry";

const HUB_ACTION_POLL_INTERVAL_MS = 500;
const HUB_ACTION_MAX_POLL_ATTEMPTS = 120;

export interface InstallHubSkillInput {
  identifier: string;
  profile?: string;
}

export interface InstallHubSkillResult {
  ok: boolean;
  /** True only when exit_code === 0 or refreshed installed map confirms exact identifier. */
  confirmed: boolean;
  actionName?: string;
  message?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isActionStillRunning(status: ToolsPostSetupActionStatus): boolean {
  if (status.running === true) return true;
  const st = (status.status ?? "").toLowerCase();
  return st === "running" || st === "started" || st === "in_progress";
}

function extractActionFailureMessage(status: ToolsPostSetupActionStatus): string {
  if (status.error?.trim()) return status.error.trim();
  const lines = (status.lines ?? [])
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("==="));
  const lastLine = lines.at(-1);
  if (lastLine) return lastLine;
  if (status.output?.trim()) return status.output.trim();
  return typeof status.exit_code === "number"
    ? `安装进程异常退出（退出码 ${status.exit_code}）`
    : "技能安装失败";
}

export function hasExactInstalledIdentifier(
  installedMap: Record<string, unknown> | undefined,
  identifier: string,
): boolean {
  if (!installedMap || !identifier) return false;
  if (Object.prototype.hasOwnProperty.call(installedMap, identifier)) return true;
  for (const value of Object.values(installedMap)) {
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (value as Record<string, unknown>).identifier === identifier
    ) {
      return true;
    }
  }
  return false;
}

async function waitForHubInstallAction(actionName: string): Promise<"confirmed" | "unconfirmed"> {
  const path = `/api/actions/${encodeURIComponent(actionName)}/status?lines=40`;
  for (let attempt = 0; attempt < HUB_ACTION_MAX_POLL_ATTEMPTS; attempt += 1) {
    let status: ToolsPostSetupActionStatus;
    try {
      status = await fetchJSON(path, undefined, ToolsPostSetupActionStatus);
    } catch (error) {
      if (isRouteUnsupportedError(error)) {
        return "unconfirmed";
      }
      throw error;
    }

    if (!isActionStillRunning(status)) {
      if (status.exit_code === 0) {
        return "confirmed";
      }
      if (typeof status.exit_code === "number") {
        throw new Error(extractActionFailureMessage(status));
      }
      return "unconfirmed";
    }

    await sleep(HUB_ACTION_POLL_INTERVAL_MS);
  }
  return "unconfirmed";
}

export function findCnRegistrySource(
  data: SkillsHubSourcesResponse | null | undefined,
): SkillHubSourceInfo | null {
  if (!data?.sources?.length) return null;
  return data.sources.find((src) => src.id === CN_SKILLS_REGISTRY_SOURCE_ID) ?? null;
}

export function isCnRegistryAvailable(
  data: SkillsHubSourcesResponse | null | undefined,
): boolean {
  if (!isCommunityFeaturesEnabled()) return false;
  const source = findCnRegistrySource(data);
  return Boolean(source && source.available !== false);
}

/**
 * Probes Core `GET /api/skills/hub/sources` for `cn-registry` capability.
 * Degrades cleanly to `null` on older Cores (404/405/501), transport errors,
 * or Enterprise / Pure isolated builds.
 */
export function useSkillsHubSources(
  profileOverride?: string | null,
  options?: { enabled?: boolean },
) {
  const active = useActiveProfileName();
  const eff = profileOverride || active;
  const communityEnabled = isCommunityFeaturesEnabled();
  const enabled = communityEnabled && (options?.enabled ?? true);

  return useQuery<SkillsHubSourcesResponse | null>({
    queryKey: ["skills-hub", "sources", eff],
    queryFn: async ({ signal }) => {
      try {
        return await fetchJSON(
          withProfileQuery("/api/skills/hub/sources", eff),
          { signal },
          SkillsHubSourcesResponse,
        );
      } catch {
        return null;
      }
    },
    enabled,
    retry: false,
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

/**
 * Fetches the browseable Chinese Community Skills catalog from Core
 * `GET /api/skills/hub/search?source=cn-registry&q=<query>&limit=100`
 * (carrying `profile` when scoped). Never retains placeholder data across
 * different profiles so stale cards from another profile cannot be acted on.
 */
export function useCnSkillsHubCatalog(
  query: string,
  profileOverride?: string | null,
  options?: { enabled?: boolean },
) {
  const active = useActiveProfileName();
  const eff = profileOverride || active;
  const trimmed = query.trim();
  const communityEnabled = isCommunityFeaturesEnabled();
  const enabled = communityEnabled && Boolean(options?.enabled);

  return useQuery<SkillsHubSearchResponse>({
    queryKey: ["skills-hub", "cn-registry", eff, trimmed],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({
        source: CN_SKILLS_REGISTRY_SOURCE_ID,
        q: trimmed,
        limit: "100",
      });
      const wired = wireProfile(eff);
      if (wired) params.set("profile", wired);
      return fetchJSON(
        `/api/skills/hub/search?${params.toString()}`,
        { signal },
        SkillsHubSearchResponse,
      );
    },
    enabled,
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[2] === eff ? previousData : undefined,
    retry: false,
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

/**
 * Installs a skill from the Skills Hub via `POST /api/skills/hub/install`
 * (`{ identifier, profile }`). Marks the install confirmed ONLY when the
 * spawned action exits 0 or a fresh sources read confirms the exact identifier.
 */
export function useInstallHubSkill(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const eff = explicitProfile(profileOverride || active);

  return useMutation<InstallHubSkillResult, Error, InstallHubSkillInput>({
    mutationFn: async ({ identifier, profile }) => {
      const targetProfile = explicitProfile(profile || eff);
      const res = await postJSON(
        withProfileQuery("/api/skills/hub/install", targetProfile),
        { identifier, profile: targetProfile },
        SkillHubInstallResponse,
      );
      if (res.ok === false) {
        throw new Error(res.error || res.message || "技能安装失败");
      }

      let confirmed = false;
      if (res.name) {
        confirmed = (await waitForHubInstallAction(res.name)) === "confirmed";
      }

      if (!confirmed) {
        try {
          const freshSources = await fetchJSON(
            withProfileQuery("/api/skills/hub/sources", targetProfile),
            undefined,
            SkillsHubSourcesResponse,
          );
          if (hasExactInstalledIdentifier(freshSources.installed, identifier)) {
            confirmed = true;
          }
        } catch {
          // Leave confirmed = false so the UI surfaces an explicit unconfirmed warning.
        }
      }

      return {
        ok: true,
        confirmed,
        actionName: res.name,
        message: res.message,
      };
    },
    onSuccess: async (result) => {
      if (result.confirmed) {
        recordFeatureUsed("skills");
      }
      invalidateCommandsCatalogCache();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["skills"] }),
        qc.invalidateQueries({ queryKey: ["skills-hub"] }),
      ]);
    },
  });
}
