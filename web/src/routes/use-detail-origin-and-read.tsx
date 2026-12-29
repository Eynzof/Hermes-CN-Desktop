import { useEffect, useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SessionDetail, SessionSummary } from "@hermes/protocol";
import { MobileOriginBadge } from "@/components/session-origin-badge";
import { buildReadAnchorKey, recordUnreadVisit } from "@/lib/read-anchor";
import {
  hasMobilePendingClient,
  isMobileSession,
  mobileSessionTooltip,
} from "@/lib/source-meta";
import { isSessionUnread, markSessionRead } from "@/lib/session-unread";

export interface UseDetailOriginAndReadInput {
  sessionId?: string | null;
  profile: string;
  sessionData?: SessionDetail | null;
  sessionSummary?: SessionSummary | null;
  pendingAdmissions?: readonly unknown[];
  /** Suppress header badge when an agent BotChatIdentityBar replaces the plain title. */
  hidden?: boolean;
}

/**
 * H220 phase 2 + H250 detail-page helper:
 * - Resolves the 「手机端」 header badge from Core `initiated_client_kind` /
 *   `last_client_kind` or live `pending[].client` (degrading cleanly on old Core).
 * - Snapshots an in-visit unread marker (`recordUnreadVisit`) BEFORE clearing the
 *   server unread flag so the timeline can display and land on `"以下为新消息"`
 *   during the current visit until the user scrolls past the latest message or sends.
 * - Clears unread state via `PATCH /api/sessions/{id}?profile=... { unread: false }`
 *   whenever an unread session is opened directly in the detail route.
 */
export function useDetailOriginAndRead({
  sessionId,
  profile,
  sessionData,
  sessionSummary,
  pendingAdmissions,
  hidden = false,
}: UseDetailOriginAndReadInput): ReactNode {
  const queryClient = useQueryClient();
  const navAbortRef = useRef<AbortController | null>(null);
  const lastClearedKeyRef = useRef<string | null>(null);

  const unread = isSessionUnread(sessionData) || isSessionUnread(sessionSummary);
  const activityStamp =
    sessionData?.last_active ??
    sessionSummary?.last_active ??
    sessionData?.started_at ??
    sessionSummary?.started_at ??
    0;
  const lastReadAt = sessionData?.last_read_at ?? sessionSummary?.last_read_at ?? null;

  // Abort in-flight read clears ONLY on real unmount or navigation to a different
  // (profile, sessionId) — never because our own optimistic `unread: false` re-rendered.
  useEffect(() => {
    const controller = new AbortController();
    navAbortRef.current = controller;
    lastClearedKeyRef.current = null;
    return () => {
      controller.abort();
      if (navAbortRef.current === controller) {
        navAbortRef.current = null;
      }
    };
  }, [profile, sessionId]);

  useEffect(() => {
    if (!sessionId || !unread) return;
    const controller = navAbortRef.current;
    if (!controller || controller.signal.aborted) return;
    const key = `${profile}\0${sessionId}\0${activityStamp}`;
    if (lastClearedKeyRef.current === key) return;
    lastClearedKeyRef.current = key;
    recordUnreadVisit(buildReadAnchorKey(profile, sessionId), {
      lastReadAt,
      activityStamp,
    });
    void markSessionRead(
      queryClient,
      { id: sessionId, profile },
      { signal: controller.signal },
    ).then(() => {
      if (controller.signal.aborted && lastClearedKeyRef.current === key) {
        lastClearedKeyRef.current = null;
      }
    });
  }, [activityStamp, lastReadAt, profile, queryClient, sessionId, unread]);

  if (hidden) return undefined;

  const mergedOrigin = {
    initiated_client_kind:
      sessionData?.initiated_client_kind ?? sessionSummary?.initiated_client_kind,
    last_client_kind:
      sessionData?.last_client_kind ?? sessionSummary?.last_client_kind,
  };
  const pendingMobile = hasMobilePendingClient(pendingAdmissions);
  if (!isMobileSession(mergedOrigin) && !pendingMobile) return undefined;

  const tooltip = mobileSessionTooltip(mergedOrigin) ?? "手机端接入中";
  return <MobileOriginBadge testId="detail-mobile-origin-badge" tooltip={tooltip} />;
}
