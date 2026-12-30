import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

async function waitForHubInstallAction(actionName: string): Promise<void> {
  const path = `/api/actions/${encodeURIComponent(actionName)}/status?lines=40`;
  for (let attempt = 0; attempt < HUB_ACTION_MAX_POLL_ATTEMPTS; attempt += 1) {
    let status: ToolsPostSetupActionStatus;
    try {
      status = await fetchJSON(path, undefined, ToolsPostSetupActionStatus);
    } catch (error) {
      // Older Cores or simplified stubs without /api/actions/<name>/status fall back gracefully.
      if (error instanceof Error && /^HTTP (404|405|501):/.test(error.message)) {
        return;
      }
      throw error;
    }

    if (!isActionStillRunning(status)) {
      if (typeof status.exit_code === "number" && status.exit_code !== 0) {
        throw new Error(extractActionFailureMessage(status));
      }
      return;
    }

    await sleep(HUB_ACTION_POLL_INTERVAL_MS);
  }
  throw new Error("安装超时，请稍后刷新查看安装结果。");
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
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

/**
 * Fetches the browseable Chinese Community Skills catalog from Core
 * `GET /api/skills/hub/search?source=cn-registry&q=<query>&limit=100`
 * (carrying `profile` when scoped).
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
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

/**
 * Installs a skill from the Skills Hub via `POST /api/skills/hub/install`
 * (`{ identifier, profile }`), awaits the background action when Core spawns
 * a tracked action name, and invalidates skill + hub queries on completion.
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
      if (res.name) {
        await waitForHubInstallAction(res.name);
      }
      return {
        ok: true,
        actionName: res.name,
        message: res.message,
      };
    },
    onSuccess: async () => {
      recordFeatureUsed("skills");
      invalidateCommandsCatalogCache();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["skills"] }),
        qc.invalidateQueries({ queryKey: ["skills-hub"] }),
      ]);
    },
  });
}
