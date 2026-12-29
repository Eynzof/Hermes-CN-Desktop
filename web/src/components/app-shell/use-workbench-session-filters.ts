import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useStore } from "jotai";
import type { ProfileSummary, SessionSummary, StatusResponse } from "@hermes/protocol";
import type { Agent } from "@/lib/bots/roster";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { ensureActivityWatchIfConnected } from "@/lib/gateway-activity-watch";
import type { SessionVisualState } from "@/lib/session-activity";
import {
  MOBILE_CHANNEL_KEY,
  MOBILE_ORIGIN_LABEL,
  canonicalChannelKey,
  getSourceMeta,
  isImSession,
  isMobileSession,
  parseStatusPlatformChannelKey,
  sessionMatchesChannelFilter,
  sessionOriginCategory,
} from "@/lib/source-meta";
import {
  matchesSessionQuery,
  matchesStatusFilter,
  type WorkbenchChannelOption,
  type WorkbenchOriginFilter,
  type WorkbenchSessionTypeFilter,
  type WorkbenchStatusFilter,
} from "./workbench-chat-helpers";

const CHANNEL_ORDER = [
  "feishu",
  "wechat",
  "qq",
  "dingtalk",
  "wecom",
  "telegram",
  "slack",
  "discord",
  "whatsapp",
  MOBILE_CHANNEL_KEY,
];

function channelSortRank(key: string): number {
  const idx = CHANNEL_ORDER.indexOf(key);
  return idx >= 0 ? idx : CHANNEL_ORDER.length;
}

export interface UseWorkbenchSessionFiltersInput {
  sessions: readonly SessionSummary[];
  statusFilter: WorkbenchStatusFilter;
  setStatusFilter: (next: WorkbenchStatusFilter) => void;
  visualStateOf: (sess: SessionSummary) => SessionVisualState;
  botAgentBySessionId: ReadonlyMap<string, Agent>;
  ownerOf: (sess: SessionSummary) => string;
  folderNameOf: (sess: SessionSummary) => string | undefined;
  resolveProfileLabel: (owner: string) => string;
  moaPresetNames?: ReadonlySet<string>;
}

export function useWorkbenchSessionFilters({
  sessions,
  statusFilter,
  setStatusFilter,
  visualStateOf,
  botAgentBySessionId,
  ownerOf,
  folderNameOf,
  resolveProfileLabel,
  moaPresetNames,
}: UseWorkbenchSessionFiltersInput) {
  const activeProfile = useActiveProfileName();
  const queryClient = useQueryClient();
  const store = useStore();
  // Passive cache read (enabled: false) so we reflect app-level /api/status without extra fetches.
  const { data: status } = useQuery<StatusResponse>({
    queryKey: ["status", activeProfile],
    queryFn: () => undefined as unknown as StatusResponse,
    enabled: false,
  });
  useEffect(() => {
    const readProfilesKey = () => {
      const cached = queryClient.getQueryData<ProfileSummary[]>(["profiles"]);
      if (!Array.isArray(cached)) return "";
      return cached
        .map((p) => p?.name?.trim())
        .filter((name): name is string => Boolean(name))
        .sort()
        .join("\0");
    };
    let lastProfilesKey = readProfilesKey();
    ensureActivityWatchIfConnected(store, queryClient);
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.query.queryKey.length === 1 &&
        event.query.queryKey[0] === "profiles"
      ) {
        const nextProfilesKey = readProfilesKey();
        if (nextProfilesKey !== lastProfilesKey) {
          lastProfilesKey = nextProfilesKey;
          ensureActivityWatchIfConnected(store, queryClient);
        }
      }
    });
  }, [activeProfile, queryClient, store]);

  const [sessionTypeFilter, setSessionTypeFilter] =
    useState<WorkbenchSessionTypeFilter>("all");
  const [originFilter, setOriginFilter] = useState<WorkbenchOriginFilter>("all");
  const [channelFilter, setChannelFilter] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const configuredImChannels = useMemo(() => {
    const platforms = status?.gateway_platforms;
    if (!platforms || typeof platforms !== "object") return [];
    const keys = new Set<string>();
    for (const key of Object.keys(platforms)) {
      const canonical = parseStatusPlatformChannelKey(key);
      if (canonical) keys.add(canonical);
    }
    return Array.from(keys);
  }, [status?.gateway_platforms]);

  const { hasImSession, availableChannels } = useMemo(() => {
    const counts = new Map<string, number>();
    let imFound = false;
    let mobileCount = 0;

    for (const sess of sessions) {
      if (sess.archived) continue;
      if (isImSession(sess)) {
        imFound = true;
        const key = canonicalChannelKey(sess.source);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      if (isMobileSession(sess)) {
        mobileCount += 1;
      }
    }

    for (const configured of configuredImChannels) {
      if (!counts.has(configured)) counts.set(configured, 0);
    }

    const options: WorkbenchChannelOption[] = [];
    for (const [key, count] of counts.entries()) {
      const meta = getSourceMeta(key);
      options.push({ key, label: meta.label, count });
    }
    if (mobileCount > 0) {
      options.push({
        key: MOBILE_CHANNEL_KEY,
        label: MOBILE_ORIGIN_LABEL,
        count: mobileCount,
        isMobile: true,
      });
    }

    options.sort(
      (a, b) =>
        channelSortRank(a.key) - channelSortRank(b.key) ||
        b.count - a.count ||
        a.label.localeCompare(b.label),
    );
    return { hasImSession: imFound, availableChannels: options };
  }, [configuredImChannels, sessions]);

  const showOriginFilter = configuredImChannels.length > 0 || hasImSession;

  const handleOriginFilterChange = useCallback((next: WorkbenchOriginFilter) => {
    setOriginFilter(next);
    setChannelFilter((prev) => {
      if (!prev) return null;
      if (next === "im" && prev === MOBILE_CHANNEL_KEY) return null;
      if (next === "local" && prev !== MOBILE_CHANNEL_KEY) return null;
      return prev;
    });
  }, []);

  const handleChannelFilterChange = useCallback((next: string | null) => {
    setChannelFilter(next);
    if (next === MOBILE_CHANNEL_KEY) {
      setOriginFilter((prev) => (prev === "im" ? "all" : prev));
    } else if (next) {
      setOriginFilter((prev) => (prev === "local" ? "all" : prev));
    }
  }, []);

  const resetFilters = useCallback(() => {
    setSearchQuery("");
    setStatusFilter("all");
    setSessionTypeFilter("all");
    setOriginFilter("all");
    setChannelFilter(null);
  }, [setStatusFilter]);

  const filteredSessions = useMemo(
    () =>
      sessions.filter((sess) => {
        const vs = visualStateOf(sess);
        if (!matchesStatusFilter(sess, vs, statusFilter)) return false;
        const botAgent = botAgentBySessionId.get(sess.id);
        if (sessionTypeFilter === "bot" && !botAgent) return false;
        if (sessionTypeFilter === "regular" && botAgent) return false;
        if (originFilter !== "all" && sessionOriginCategory(sess) !== originFilter) {
          return false;
        }
        if (channelFilter && !sessionMatchesChannelFilter(sess, channelFilter)) {
          return false;
        }
        const owner = ownerOf(sess);
        return matchesSessionQuery(sess, searchQuery, {
          folderName: folderNameOf(sess),
          profileLabel: resolveProfileLabel(owner),
          profileSlug: owner,
          agentLabel: botAgent?.label,
          agentHandle: botAgent?.handle,
          moaPresetNames,
        });
      }),
    [
      botAgentBySessionId,
      channelFilter,
      folderNameOf,
      moaPresetNames,
      originFilter,
      ownerOf,
      resolveProfileLabel,
      searchQuery,
      sessionTypeFilter,
      sessions,
      statusFilter,
      visualStateOf,
    ],
  );

  const isFilteredView =
    statusFilter !== "all" ||
    sessionTypeFilter !== "all" ||
    originFilter !== "all" ||
    channelFilter !== null ||
    searchQuery.trim().length > 0;

  const liveCounts = useMemo(() => {
    let running = 0;
    let needsHuman = 0;
    for (const sess of sessions) {
      if (sess.archived) continue;
      const st = visualStateOf(sess).status;
      if (st === "needs_human") needsHuman += 1;
      else if (st === "running" || st === "waiting") running += 1;
    }
    return { running, needsHuman, total: running + needsHuman };
  }, [sessions, visualStateOf]);

  return {
    sessionTypeFilter,
    setSessionTypeFilter,
    originFilter,
    handleOriginFilterChange,
    channelFilter,
    handleChannelFilterChange,
    searchQuery,
    setSearchQuery,
    showOriginFilter,
    availableChannels,
    filteredSessions,
    isFilteredView,
    liveCounts,
    resetFilters,
  };
}
