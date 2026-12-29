// Unified Notification Center aggregator hook (`useNotificationsInbox`).
//
// Aggregates:
//   Tab 1 / Section A (`urgentItems`): pending tool approvals, pending user
//     clarifications, pending secret/password requests, remote waiting sessions,
//     pending memory reviews, and blocked group-chat decisions.
//     CRITICAL INVARIANT: `markAllRecentRead()` NEVER clears Section A items!
//   Tab 1 / Section B (`recentItems`): unread finished chats (local & IM),
//     unseen cron run outputs, and failed/interrupted sessions.
//   Tab 2 (`announcements` + `updateBrief`): official static feed with
//     `If-None-Match` / `304` conditional caching, local SemVer/platform/channel/
//     expiry filtering, `critical` top safety banner, and software update summary.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import type { CronJob, SessionSummary, SoftwareUpdateState } from "@hermes/protocol";
import { WORKBENCH_RECENT_LIMIT } from "@/components/app-shell/workbench-chat-helpers";
import { useUnseenCronJobs } from "@/hooks/use-cron-results";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import { useAllProfilesSessions } from "@/hooks/use-sessions";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import {
  detectClientAnnouncementPlatform,
  dismissCriticalBanner,
  EMPTY_ANNOUNCEMENTS_FEED,
  fetchAnnouncementsFeedConditional,
  filterAnnouncementsForClient,
  isAnnouncementRead,
  isCriticalBannerDismissed,
  markAnnouncementRead,
  markAnnouncementsRead,
  readAnnouncementReadState,
  readCachedAnnouncementsFeed,
  resolveAnnouncementsFeedUrl,
  writeAnnouncementReadState,
  writeCachedAnnouncementsFeed,
  type AnnouncementReadState,
  type CachedAnnouncementsFeed,
  type OfficialAnnouncement,
} from "@/lib/announcements-feed";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";
import { DESKTOP_VERSION } from "@/lib/build-info";
import {
  BUNDLED_CHANGELOG_FEED,
  fetchChangelogFeed,
  getChangelogReleases,
  readCachedChangelogFeed,
  writeCachedChangelogFeed,
  type ChangelogFeed,
} from "@/lib/changelog-feed";
import { cronJobKey, cronResultStamp } from "@/lib/cron-results";
import {
  readArchivedGroupIds,
  readMutedGroupIds,
  subscribeGroupUiStateChanges,
} from "@/lib/group-ui-state";
import {
  chatSessionSummaryMapAtom,
  deriveSessionVisualState,
} from "@/lib/session-activity";
import { currentConnectionScope, parseScopedSessionKey } from "@/lib/session-key";
import { resolvePersistentSessionId } from "@/lib/session-map";
import {
  explicitProfile,
  resolveExplicitOwnerProfile,
  sessionRoute,
} from "@/lib/session-profile";
import { isSessionUnread, markSessionRead } from "@/lib/session-unread";
import { showsUpdateIndicator, updateStatusLabel } from "@/lib/software-update";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { gatewayActiveSessionsAtom } from "@/stores/gateway-active-sessions";
import { groupRoomsSnapshotAtom, groupRoomSummariesAtom } from "@/stores/group-chat-ui";
import type { NotificationInboxBadgeSummary } from "@/components/notifications/notifications-inbox-state";

export const DISMISSED_ERRORS_STORAGE_KEY = "hermes.inbox-dismissed-errors.v1";
const ANNOUNCEMENTS_POLL_MS = 20 * 60_000;
const ANNOUNCEMENTS_STALE_MS = 5 * 60_000;
const DEFAULT_INITIAL_DELAY_MS = 8_000;

export type UrgentInboxKind =
  | "approval"
  | "secret"
  | "clarify"
  | "memory"
  | "group"
  | "remote_waiting";

export type RecentInboxKind = "error" | "unread_chat" | "cron";

export interface UrgentInboxItem {
  id: string;
  kind: UrgentInboxKind;
  tag: string;
  title: string;
  detail: string;
  ctaLabel: string;
  profile?: string;
  sessionId?: string;
  route?: string;
  openMemoryDialog?: boolean;
  timestamp: number;
}

export interface RecentInboxItem {
  id: string;
  kind: RecentInboxKind;
  tag: string;
  title: string;
  detail: string;
  profile?: string;
  sessionId?: string;
  errorDismissKey?: string;
  errorStamp?: number;
  cronJob?: CronJob;
  route: string;
  timestamp: number;
}

export interface UpdateBriefCard {
  phase: SoftwareUpdateState["phase"];
  label: string;
  currentVersion: string;
  targetVersion: string;
  highlights: string[];
  route: string;
}

export interface UseNotificationsInboxOptions {
  /** Override initial fetch delay (e.g. `0` in tests). */
  initialDelayMs?: number;
  /** Override announcements feed URL. */
  announcementsUrl?: string;
  /** Fetch remote changelog lazily only when announcements UI or update context needs it (P2-2). */
  loadChangelog?: boolean;
}

const URGENT_PRIORITY: Record<UrgentInboxKind, number> = {
  approval: 6,
  secret: 5,
  clarify: 4,
  memory: 3,
  group: 2,
  remote_waiting: 1,
};

function readDismissedErrors(): Record<string, number> {
  try {
    const raw = localStorage.getItem(DISMISSED_ERRORS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeDismissedErrors(map: Record<string, number>): void {
  try {
    const entries = Object.entries(map).slice(-200);
    localStorage.setItem(DISMISSED_ERRORS_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage quota errors.
  }
}

function sessionTimestampMs(session: SessionSummary): number {
  const sec = session.last_active ?? session.last_activity_at ?? session.ended_at ?? session.started_at ?? 0;
  return sec > 100_000_000_000 ? sec : sec * 1000;
}

function sourceBadgeLabel(source: string | undefined): string {
  const key = source?.trim().toLowerCase();
  switch (key) {
    case "feishu":
      return "未读 · 飞书";
    case "weixin":
    case "wechat":
      return "未读 · 微信";
    case "wecom":
      return "未读 · 企微";
    case "dingtalk":
      return "未读 · 钉钉";
    case "qq":
    case "qqbot":
      return "未读 · QQ";
    case "telegram":
      return "未读 · Telegram";
    case "slack":
      return "未读 · Slack";
    case "mobile":
      return "未读 · 移动端";
    default:
      return "未读对话";
  }
}

function displaySessionTitle(session: SessionSummary | undefined, fallbackId: string): string {
  const title = session?.title?.trim();
  if (title) return title;
  const preview = stripMarkdownPreview(session?.preview ?? "", 40);
  if (preview) return preview;
  const short = (fallbackId ?? "").trim().slice(0, 8);
  return short ? `对话 ${short}` : "当前对话";
}

export function useNotificationsInbox(options: UseNotificationsInboxOptions = {}) {
  const queryClient = useQueryClient();
  const activeProfile = useActiveProfileName();
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const remoteActiveByKey = useAtomValue(gatewayActiveSessionsAtom);
  const groupSummaries = useAtomValue(groupRoomSummariesAtom);
  const knownGroupRooms = useAtomValue(groupRoomsSnapshotAtom);

  const sessionsQuery = useAllProfilesSessions(WORKBENCH_RECENT_LIMIT);
  const memoryPending = useMemoryPendingSummary();
  const { unseen: unseenCronJobs, markSeen: markCronSeen } = useUnseenCronJobs();
  const runtimeInfo = useRuntimeInfo().data;
  const softwareUpdate = useSoftwareUpdate();
  const [changelogFeed, setChangelogFeed] = useState<ChangelogFeed>(
    () => readCachedChangelogFeed() ?? BUNDLED_CHANGELOG_FEED,
  );
  const changelogFetchedRef = useRef(false);
  const needsUpdateBrief =
    showsUpdateIndicator(softwareUpdate.state) && softwareUpdate.state.phase !== "checking";
  const shouldLoadChangelog = Boolean(options.loadChangelog || needsUpdateBrief);

  useEffect(() => {
    if (!shouldLoadChangelog || changelogFetchedRef.current) return;
    changelogFetchedRef.current = true;
    let alive = true;
    void fetchChangelogFeed()
      .then((fresh) => {
        writeCachedChangelogFeed(fresh);
        if (alive) setChangelogFeed(fresh);
      })
      .catch(() => {
        // Keep bundled/cached release notes offline.
      });
    return () => {
      alive = false;
    };
  }, [shouldLoadChangelog]);

  const [archivedGroupIds, setArchivedGroupIds] = useState(readArchivedGroupIds);
  const [mutedGroupIds, setMutedGroupIds] = useState(readMutedGroupIds);
  const [dismissedErrors, setDismissedErrors] = useState<Record<string, number>>(readDismissedErrors);
  const [cachedAnnouncements, setCachedAnnouncements] = useState<CachedAnnouncementsFeed | null>(
    readCachedAnnouncementsFeed,
  );
  const [announcementReadState, setAnnouncementReadState] = useState<AnnouncementReadState>(
    readAnnouncementReadState,
  );
  const [refreshingAnnouncements, setRefreshingAnnouncements] = useState(false);

  const cachedRef = useRef<CachedAnnouncementsFeed | null>(cachedAnnouncements);
  cachedRef.current = cachedAnnouncements;
  const inFlightRefreshRef = useRef<Promise<void> | null>(null);
  const feedUrl = options.announcementsUrl ?? resolveAnnouncementsFeedUrl();
  const initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;

  useEffect(() => {
    return subscribeGroupUiStateChanges(() => {
      setArchivedGroupIds(readArchivedGroupIds());
      setMutedGroupIds(readMutedGroupIds());
    });
  }, []);

  const refreshAnnouncements = useCallback(async () => {
    if (!feedUrl) return;
    if (inFlightRefreshRef.current) return inFlightRefreshRef.current;

    const run = (async () => {
      setRefreshingAnnouncements(true);
      try {
        const result = await fetchAnnouncementsFeedConditional({
          url: feedUrl,
          cached: cachedRef.current,
        });
        if (result.status === "updated" || result.status === "not-modified") {
          const nextCache: CachedAnnouncementsFeed = {
            feed: result.feed,
            etag: result.etag,
            fetchedAt: result.fetchedAt,
          };
          cachedRef.current = nextCache;
          setCachedAnnouncements(nextCache);
          writeCachedAnnouncementsFeed(nextCache);
        }
      } finally {
        setRefreshingAnnouncements(false);
        inFlightRefreshRef.current = null;
      }
    })();

    inFlightRefreshRef.current = run;
    return run;
  }, [feedUrl]);

  useEffect(() => {
    if (!feedUrl) return;
    let alive = true;
    const maybeFetch = (force = false) => {
      if (!alive || !isAppVisible()) return;
      const lastFetched = cachedRef.current?.fetchedAt ?? 0;
      if (!force && lastFetched > 0 && Date.now() - lastFetched < ANNOUNCEMENTS_STALE_MS) {
        return;
      }
      void refreshAnnouncements();
    };

    const initialTimer = window.setTimeout(() => {
      maybeFetch(true);
    }, Math.max(0, initialDelayMs));

    const pollTimer = window.setInterval(() => {
      maybeFetch(true);
    }, ANNOUNCEMENTS_POLL_MS);

    const unsubVisibility = subscribeAppVisibility((visible) => {
      if (visible) maybeFetch(false);
    });

    const onOnline = () => maybeFetch(false);
    window.addEventListener("online", onOnline);

    return () => {
      alive = false;
      window.clearTimeout(initialTimer);
      window.clearInterval(pollTimer);
      unsubVisibility();
      window.removeEventListener("online", onOnline);
    };
  }, [feedUrl, initialDelayMs, refreshAnnouncements]);

  const sessions = sessionsQuery.data?.sessions ?? [];

  const sessionLookup = useMemo(() => {
    const map = new Map<string, SessionSummary>();
    for (const session of sessions) {
      const owner = explicitProfile(session.profile);
      map.set(`${owner}:${session.id}`, session);
      if (!map.has(session.id)) map.set(session.id, session);
    }
    return map;
  }, [sessions]);

  // ── Section A: Urgent Blockers (NEVER cleared by markAllRecentRead) ────
  const { urgentItems, urgentSessionKeys } = useMemo(() => {
    const items: UrgentInboxItem[] = [];
    const seenSessionKeys = new Set<string>();
    const now = Date.now();

    const activeConnectionScope = currentConnectionScope();

    for (const [runtimeSessionId, summary] of Object.entries(summaryBySession)) {
      const persistentId = resolvePersistentSessionId(runtimeSessionId) ?? runtimeSessionId;
      const owner = explicitProfile(
        resolveExplicitOwnerProfile(summary.ownerProfile, runtimeSessionId, persistentId) ?? activeProfile,
      );
      const sessionKey = `${owner}:${persistentId}`;
      const matched = sessionLookup.get(sessionKey) ?? sessionLookup.get(persistentId);
      const title = summary.sessionTitle?.title?.trim() || displaySessionTitle(matched, persistentId);
      const route = sessionRoute(persistentId, owner);
      const ts = summary.startedAt > 0
        ? (summary.startedAt > 100_000_000_000 ? summary.startedAt : summary.startedAt * 1000)
        : matched
          ? sessionTimestampMs(matched)
          : now;

      if (summary.pendingApprovalCount > 0) {
        seenSessionKeys.add(sessionKey);
        items.push({
          id: `approval:${sessionKey}`,
          kind: "approval",
          tag: "审批",
          title,
          detail: summary.statusMessage || `有 ${summary.pendingApprovalCount} 条高风险操作等待确认`,
          ctaLabel: "前往处理",
          profile: owner,
          sessionId: persistentId,
          route,
          timestamp: ts,
        });
      }

      if ((summary.pendingSecretCount ?? 0) > 0) {
        seenSessionKeys.add(sessionKey);
        items.push({
          id: `secret:${sessionKey}`,
          kind: "secret",
          tag: "密钥",
          title,
          detail: summary.statusMessage || "需要输入密码或密钥后才能继续执行",
          ctaLabel: "前往输入",
          profile: owner,
          sessionId: persistentId,
          route,
          timestamp: ts,
        });
      }

      if ((summary.pendingClarificationCount ?? 0) > 0) {
        seenSessionKeys.add(sessionKey);
        items.push({
          id: `clarify:${sessionKey}`,
          kind: "clarify",
          tag: "提问",
          title,
          detail: summary.statusMessage || `有 ${summary.pendingClarificationCount} 个澄清问题等待回答`,
          ctaLabel: "前往回答",
          profile: owner,
          sessionId: persistentId,
          route,
          timestamp: ts,
        });
      }
    }

    // Remote/IM sessions waiting for human response (strictly scoped to current connection)
    for (const [scopedKey, status] of Object.entries(remoteActiveByKey)) {
      if (status !== "waiting" && status !== "needs_human") continue;
      const parsed = parseScopedSessionKey(scopedKey);
      if (!parsed || parsed.connection !== activeConnectionScope) continue;
      const owner = explicitProfile(parsed.profile);
      const persistentId = resolvePersistentSessionId(parsed.sessionId) ?? parsed.sessionId;
      const sessionKey = `${owner}:${persistentId}`;
      if (seenSessionKeys.has(sessionKey)) continue;
      seenSessionKeys.add(sessionKey);
      const matched = sessionLookup.get(sessionKey) ?? sessionLookup.get(persistentId);
      items.push({
        id: `remote_waiting:${sessionKey}`,
        kind: "remote_waiting",
        tag: "待确认",
        title: displaySessionTitle(matched, persistentId),
        detail: "远程或消息平台会话正在等待你处理",
        ctaLabel: "前往处理",
        profile: owner,
        sessionId: persistentId,
        route: sessionRoute(persistentId, owner),
        timestamp: matched ? sessionTimestampMs(matched) : now,
      });
    }

    // Pending memory write review
    const pendingMemoryCount = memoryPending.data?.supported ? memoryPending.data.pendingCount : 0;
    if (pendingMemoryCount > 0) {
      items.push({
        id: `memory:${activeProfile}`,
        kind: "memory",
        tag: "记忆",
        title: "待审记忆变更",
        detail: `${pendingMemoryCount} 条记忆写入等待审查`,
        ctaLabel: "立即审查",
        profile: activeProfile,
        openMemoryDialog: true,
        route: "/memory",
        timestamp: now,
      });
    }

    // Blocked group chat decisions (skip archived, muted, or disbanded rooms)
    const roomById = new Map((knownGroupRooms ?? []).map((room) => [room.room_id, room]));
    for (const [roomId, summary] of Object.entries(groupSummaries)) {
      if (!summary.blocked && summary.pendingCount <= 0) continue;
      if (archivedGroupIds.has(roomId) || mutedGroupIds.has(roomId)) continue;
      const room = roomById.get(roomId);
      if (room?.disbanded_at) continue;
      items.push({
        id: `group:${roomId}`,
        kind: "group",
        tag: "群聊",
        title: room?.name?.trim() || "多智能体群聊",
        detail: summary.pendingMemberName
          ? `${summary.pendingMemberName} 正在等待你确认`
          : `有 ${Math.max(1, summary.pendingCount)} 项群聊决策待处理`,
        ctaLabel: "前往群聊",
        route: `/groups/${encodeURIComponent(roomId)}`,
        timestamp: summary.updatedAt || now,
      });
    }

    items.sort((a, b) => {
      const pDiff = URGENT_PRIORITY[b.kind] - URGENT_PRIORITY[a.kind];
      if (pDiff !== 0) return pDiff;
      return b.timestamp - a.timestamp;
    });

    return { urgentItems: items, urgentSessionKeys: seenSessionKeys };
  }, [
    activeProfile,
    archivedGroupIds,
    groupSummaries,
    knownGroupRooms,
    memoryPending.data?.pendingCount,
    memoryPending.data?.supported,
    mutedGroupIds,
    remoteActiveByKey,
    sessionLookup,
    summaryBySession,
  ]);

  // ── Section B: Recent Activity & Unread (clearable via markAllRecentRead) ─
  const recentItems = useMemo(() => {
    const items: RecentInboxItem[] = [];

    for (const session of sessions) {
      if (session.archived) continue;
      const owner = explicitProfile(session.profile);
      const sessionKey = `${owner}:${session.id}`;
      if (urgentSessionKeys.has(sessionKey)) continue;

      const visual = deriveSessionVisualState(session, {
        summaryBySession,
        remoteActiveByKey,
      });
      const ts = sessionTimestampMs(session);
      const route = sessionRoute(session.id, owner);

      if (visual.status === "error") {
        const dismissKey = `error:${sessionKey}`;
        if ((dismissedErrors[dismissKey] ?? 0) >= ts) continue;
        items.push({
          id: dismissKey,
          kind: "error",
          tag: visual.interrupted ? "已中断" : "出错",
          title: displaySessionTitle(session, session.id),
          detail: visual.interrupted ? "上次回复被中断，点击继续或排查" : "上次回复运行出错，点击查看原因",
          profile: owner,
          sessionId: session.id,
          errorDismissKey: dismissKey,
          errorStamp: ts,
          route,
          timestamp: ts,
        });
        continue;
      }

      if (isSessionUnread(session)) {
        items.push({
          id: `unread:${sessionKey}`,
          kind: "unread_chat",
          tag: sourceBadgeLabel(session.source),
          title: displaySessionTitle(session, session.id),
          detail: stripMarkdownPreview(session.preview ?? "", 90) || "收到新回复，点击查看",
          profile: owner,
          sessionId: session.id,
          route,
          timestamp: ts,
        });
      }
    }

    for (const job of unseenCronJobs) {
      const key = cronJobKey(job);
      const stamp = cronResultStamp(job);
      const ts = Date.parse(stamp.replace("|undelivered", "")) || Date.now();
      const failed = job.last_status === "error" || job.last_status === "delivery_failed";
      const title = (job.name || job.prompt || job.id).replace(/\s+/g, " ").trim();
      const detail =
        job.last_status === "error"
          ? job.last_error || "定时任务运行失败，点击查看详情"
          : job.last_status === "delivery_failed"
            ? (typeof job.last_delivery_error === "string" && job.last_delivery_error) || "结果投递失败，点击查看"
            : "定时任务运行完成，结果保存在本机";

      items.push({
        id: `cron:${key}:${stamp}`,
        kind: "cron",
        tag: failed ? "定时异常" : "定时任务",
        title,
        detail,
        profile: job.profile || job.profile_name || undefined,
        cronJob: job,
        route: `/cron?job=${encodeURIComponent(key)}`,
        timestamp: ts,
      });
    }

    items.sort((a, b) => b.timestamp - a.timestamp);
    return items;
  }, [dismissedErrors, remoteActiveByKey, sessions, summaryBySession, unseenCronJobs, urgentSessionKeys]);

  // ── Tab 2: Official Announcements & Update Summary ─────────────────────
  const clientPlatform = useMemo(
    () => detectClientAnnouncementPlatform(runtimeInfo?.platform, runtimeInfo?.arch),
    [runtimeInfo?.arch, runtimeInfo?.platform],
  );

  const rawAnnouncements = cachedAnnouncements?.feed ?? EMPTY_ANNOUNCEMENTS_FEED;

  const announcements = useMemo(
    () =>
      filterAnnouncementsForClient(rawAnnouncements.items, {
        appVersion: softwareUpdate.state.currentVersion || DESKTOP_VERSION,
        coreVersion: runtimeInfo?.current?.kernelVersion || runtimeInfo?.current?.runtimeVersion,
        platform: clientPlatform,
        channel: softwareUpdate.state.channel || "stable",
      }),
    [
      clientPlatform,
      rawAnnouncements.items,
      runtimeInfo?.current?.kernelVersion,
      runtimeInfo?.current?.runtimeVersion,
      softwareUpdate.state.channel,
      softwareUpdate.state.currentVersion,
    ],
  );

  const unreadAnnouncements = useMemo(
    () => announcements.filter((item) => !isAnnouncementRead(item, announcementReadState)),
    [announcementReadState, announcements],
  );

  const readAnnouncements = useMemo(
    () => announcements.filter((item) => isAnnouncementRead(item, announcementReadState)),
    [announcementReadState, announcements],
  );

  const activeCriticalBanner: OfficialAnnouncement | null = useMemo(
    () =>
      announcements.find(
        (item) =>
          item.severity === "critical" && !isCriticalBannerDismissed(item, announcementReadState),
      ) ?? null,
    [announcementReadState, announcements],
  );

  const updateBrief: UpdateBriefCard | null = useMemo(() => {
    const state = softwareUpdate.state;
    if (!showsUpdateIndicator(state) || state.phase === "checking") return null;
    const primaryTarget = state.targets[0];
    const targetVersion = primaryTarget?.version || "";
    const releases = getChangelogReleases(changelogFeed, "desktop");
    const matchedRelease = targetVersion
      ? releases.find((r) => r.version === targetVersion.replace(/^v/i, ""))
      : releases[0];
    const highlights = (matchedRelease?.items ?? []).slice(0, 3).map((item) => item.title);
    return {
      phase: state.phase,
      label: updateStatusLabel(state),
      currentVersion: state.currentVersion || DESKTOP_VERSION,
      targetVersion,
      highlights,
      route: "/updates",
    };
  }, [changelogFeed, softwareUpdate.state]);

  // ── Actions (strict separation: markAllRecentRead NEVER touches urgent) ─
  const markRecentItemRead = useCallback(
    (item: RecentInboxItem) => {
      if (item.kind === "unread_chat" && item.sessionId) {
        void markSessionRead(queryClient, { id: item.sessionId, profile: item.profile });
        return;
      }
      if (item.kind === "cron" && item.cronJob) {
        markCronSeen([item.cronJob]);
        return;
      }
      if (item.kind === "error" && item.errorDismissKey) {
        setDismissedErrors((prev) => {
          const next = { ...prev, [item.errorDismissKey!]: Math.max(Date.now(), item.errorStamp ?? 0) };
          writeDismissedErrors(next);
          return next;
        });
      }
    },
    [markCronSeen, queryClient],
  );

  const markAllRecentRead = useCallback(() => {
    const cronToClear: CronJob[] = [];
    const errorUpdates: Record<string, number> = {};

    for (const item of recentItems) {
      if (item.kind === "unread_chat" && item.sessionId) {
        void markSessionRead(queryClient, { id: item.sessionId, profile: item.profile });
      } else if (item.kind === "cron" && item.cronJob) {
        cronToClear.push(item.cronJob);
      } else if (item.kind === "error" && item.errorDismissKey) {
        errorUpdates[item.errorDismissKey] = Math.max(Date.now(), item.errorStamp ?? 0);
      }
    }

    if (cronToClear.length > 0) {
      markCronSeen(cronToClear);
    }

    if (Object.keys(errorUpdates).length > 0) {
      setDismissedErrors((prev) => {
        const next = { ...prev, ...errorUpdates };
        writeDismissedErrors(next);
        return next;
      });
    }
  }, [markCronSeen, queryClient, recentItems]);

  const markAnnouncementItemRead = useCallback((item: OfficialAnnouncement) => {
    setAnnouncementReadState((prev) => {
      const next = markAnnouncementRead(prev, item);
      if (next !== prev) writeAnnouncementReadState(next);
      return next;
    });
  }, []);

  const markAllAnnouncementsRead = useCallback(() => {
    setAnnouncementReadState((prev) => {
      const next = markAnnouncementsRead(prev, unreadAnnouncements);
      if (next !== prev) writeAnnouncementReadState(next);
      return next;
    });
  }, [unreadAnnouncements]);

  const dismissActiveCriticalBanner = useCallback(() => {
    if (!activeCriticalBanner) return;
    setAnnouncementReadState((prev) => {
      const next = dismissCriticalBanner(prev, activeCriticalBanner);
      if (next !== prev) writeAnnouncementReadState(next);
      return next;
    });
  }, [activeCriticalBanner]);

  // ── Badge summary (noise-reduced: urgent count vs low-noise dot) ───────
  const badge: NotificationInboxBadgeSummary = useMemo(() => {
    const highSeverityAnnouncements = unreadAnnouncements.filter(
      (item) => item.severity === "critical" || item.severity === "warning",
    ).length;
    const infoAnnouncements = unreadAnnouncements.length - highSeverityAnnouncements;
    const urgentCount = urgentItems.length + highSeverityAnnouncements;
    const recentUnreadCount = recentItems.length + infoAnnouncements + (updateBrief ? 1 : 0);
    const badgeMode =
      urgentCount > 0 ? "urgent" : recentUnreadCount > 0 ? "dot" : "none";

    return {
      urgentCount,
      recentUnreadCount,
      inboxItemCount: urgentItems.length + recentItems.length,
      announcementUnreadCount: unreadAnnouncements.length,
      badgeMode,
      hasCriticalBanner: activeCriticalBanner !== null,
    };
  }, [activeCriticalBanner, recentItems.length, unreadAnnouncements, updateBrief, urgentItems.length]);

  return {
    urgentItems,
    recentItems,
    announcements,
    unreadAnnouncements,
    readAnnouncements,
    activeCriticalBanner,
    updateBrief,
    badge,
    refreshingAnnouncements,
    lastFetchedAt: cachedAnnouncements?.fetchedAt ?? null,
    markRecentItemRead,
    markAllRecentRead,
    markAnnouncementItemRead,
    markAllAnnouncementsRead,
    dismissActiveCriticalBanner,
    refreshAnnouncements,
  };
}
