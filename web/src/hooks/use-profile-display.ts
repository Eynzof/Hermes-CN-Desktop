import { useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query";
import { agentRosterKey } from "@/hooks/use-agents";
import { fetchRoster, toAgents, type RosterProfile } from "@/lib/bots/roster";
import {
  formatProfileDisplay,
  readProfileCustomLabels,
  resolveProfileDisplay,
  subscribeProfileCustomLabels,
  type ProfileBotMeta,
  type ProfileDisplayInfo,
  type ProfileLabelMap,
} from "@/lib/profile-display";
import { readUiValue, subscribeUiKey } from "@/lib/ui-store";
import {
  ASSISTANT_AVATAR_KEY,
  ASSISTANT_DISPLAY_NAME_KEY,
  DEFAULT_ASSISTANT_DISPLAY_NAME,
  normalizeAssistantDisplayName,
  normalizeRasterImageDataUrl,
} from "@/stores/ui";

const FALLBACK_QUERY_CLIENT = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function subscribeAssistantDisplayName(listener: () => void): () => void {
  return subscribeUiKey(ASSISTANT_DISPLAY_NAME_KEY, listener);
}

function readAssistantDisplayName(): string {
  return normalizeAssistantDisplayName(
    readUiValue(ASSISTANT_DISPLAY_NAME_KEY, DEFAULT_ASSISTANT_DISPLAY_NAME),
  );
}

function subscribeAssistantAvatarDataUrl(listener: () => void): () => void {
  return subscribeUiKey(ASSISTANT_AVATAR_KEY, listener);
}

function readAssistantAvatarDataUrl(): string {
  return normalizeRasterImageDataUrl(readUiValue(ASSISTANT_AVATAR_KEY, ""));
}

/** Subscribe reactively to user-defined Chinese profile display names. */
export function useProfileCustomLabels(): ProfileLabelMap {
  return useSyncExternalStore(
    subscribeProfileCustomLabels,
    readProfileCustomLabels,
    readProfileCustomLabels,
  );
}

export interface ProfileDisplayResolver {
  labels: ProfileLabelMap;
  bots: ReadonlyArray<ProfileBotMeta>;
  resolve: (profileName: string | null | undefined) => ProfileDisplayInfo;
  format: (profileName: string | null | undefined) => string;
}

/**
 * Resolve any profile slug to its localized Chinese display name + optional linked agent avatar,
 * automatically combining configured agents/bots, user custom labels, and `default` -> `默认档案`.
 *
 * Safe to call even in unit tests without a QueryClientProvider (degrades cleanly to customLabels + default).
 */
export function useProfileDisplayResolver(): ProfileDisplayResolver {
  const labels = useProfileCustomLabels();
  const assistantDisplayName = useSyncExternalStore(
    subscribeAssistantDisplayName,
    readAssistantDisplayName,
    readAssistantDisplayName,
  );
  const assistantAvatarDataUrl = useSyncExternalStore(
    subscribeAssistantAvatarDataUrl,
    readAssistantAvatarDataUrl,
    readAssistantAvatarDataUrl,
  );
  const qc = useContext(QueryClientContext);
  const roster = useQuery<RosterProfile[]>(
    {
      queryKey: agentRosterKey,
      queryFn: fetchRoster,
      staleTime: 5_000,
      retry: false,
      enabled: Boolean(qc),
    },
    qc ?? FALLBACK_QUERY_CLIENT,
  );

  const bots = useMemo<ReadonlyArray<ProfileBotMeta>>(() => {
    const profiles = roster.data ?? [];
    if (profiles.length === 0) return [];
    const agents = toAgents(profiles);
    if (agents.length === 0) return profiles;
    const agentBySlug = new Map(agents.map((agent) => [agent.name, agent]));
    return profiles.map((profile) => agentBySlug.get(profile.name) ?? profile);
  }, [roster.data]);

  const resolve = useCallback(
    (profileName: string | null | undefined) =>
      resolveProfileDisplay(profileName, {
        bots,
        customLabels: labels,
        assistantDisplayName,
        assistantAvatarDataUrl,
      }),
    [assistantAvatarDataUrl, assistantDisplayName, bots, labels],
  );

  const format = useCallback(
    (profileName: string | null | undefined) =>
      formatProfileDisplay(profileName, {
        bots,
        customLabels: labels,
        assistantDisplayName,
        assistantAvatarDataUrl,
      }),
    [assistantAvatarDataUrl, assistantDisplayName, bots, labels],
  );

  return useMemo(
    () => ({ labels, bots, resolve, format }),
    [bots, format, labels, resolve],
  );
}
