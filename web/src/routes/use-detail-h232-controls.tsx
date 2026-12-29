import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import type { SessionDetail, SessionSummary, SessionSurfaceMode } from "@hermes/protocol";
import {
  DetailHomeChannelAction,
  type HomeChannelActionFeedback,
} from "@/components/chat/detail-home-channel-action";
import { ImSurfaceDock } from "@/components/chat/im-surface-dock";
import type { TimelineMessageActionsProps } from "@/components/chat/message-timeline";
import { useForkLocalSession } from "@/hooks/use-fork-local-session";
import { useSessionConversationExport } from "@/hooks/use-session-conversation-export";
import { detachLiveImObserverSession } from "@/lib/gateway-activity-watch";
import { scopedSessionKey } from "@/lib/session-key";
import { sessionRoute } from "@/lib/session-profile";
import { appendNoticeAtom } from "@/stores/chat";
import { gatewaySessionSurfaceModeAtom } from "@/stores/gateway-active-sessions";
import { activeSessionIdAtom } from "@/stores/ui";
import { useDetailOriginAndRead } from "./use-detail-origin-and-read";

export interface UseDetailH232ControlsInput {
  sessionId?: string | null;
  runtimeSessionId?: string | null;
  ownerProfile: string;
  title: string;
  sessionData?: SessionDetail | null;
  sessionSummary?: SessionSummary | null;
  pendingAdmissions?: readonly unknown[];
  runtimeSurfaceMode?: SessionSurfaceMode;
  runtimeIsBusy: boolean;
  stopping: boolean;
  isBotChat: boolean;
  onStop: () => Promise<void>;
}

export interface UseDetailH232ControlsResult {
  surfaceMode: SessionSurfaceMode;
  composerLocked: boolean;
  sourceIdentity: ReactNode;
  homeChannelAction: ReactNode;
  sessionExport: {
    busyFormat: "markdown" | "json" | null;
    onExport: (format: "markdown" | "json") => void;
  };
  imSurfaceDock: ReactNode;
  guardTimelineActions: (actions: TimelineMessageActionsProps) => TimelineMessageActionsProps;
}

/**
 * Bundles H232-Desktop detail-page controls (keeping `detail.tsx` slim under the arch ratchet):
 * 1. H200 Batch 4: `session_surface_mode` resolution, locked `live_im`/`read_only` mirror dock,
 *    unlocked `detached` banner, and same-profile `session.fork_local` continuation.
 * 2. H200 Batch 3: Topbar Home channel status pill & one-click "设为 Home 频道".
 * 3. GitHub #475: Topbar full-paginated Markdown / JSON conversation export.
 */
export function useDetailH232Controls({
  sessionId,
  runtimeSessionId,
  ownerProfile,
  title,
  sessionData,
  sessionSummary,
  pendingAdmissions,
  runtimeSurfaceMode,
  runtimeIsBusy,
  stopping,
  isBotChat,
  onStop,
}: UseDetailH232ControlsInput): UseDetailH232ControlsResult {
  const navigate = useNavigate();
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);
  const appendNotice = useSetAtom(appendNoticeAtom);
  const surfaceModeMap = useAtomValue(gatewaySessionSurfaceModeAtom);
  const sourceIdentity = useDetailOriginAndRead({
    sessionId,
    profile: ownerProfile,
    sessionData,
    sessionSummary,
    pendingAdmissions,
    hidden: isBotChat,
  });

  const surfaceMode = useMemo<SessionSurfaceMode>(() => {
    const targetId = sessionId?.trim();
    const fromActivity = targetId
      ? surfaceModeMap[scopedSessionKey({ id: targetId, profile: ownerProfile })]
      : undefined;
    if (fromActivity === "detached") return "detached";
    if (runtimeSurfaceMode) return runtimeSurfaceMode;
    if (fromActivity) return fromActivity;
    if (sessionData?.session_surface_mode) return sessionData.session_surface_mode;
    if (sessionSummary?.session_surface_mode) return sessionSummary.session_surface_mode;
    return "local";
  }, [
    ownerProfile,
    runtimeSurfaceMode,
    sessionData?.session_surface_mode,
    sessionId,
    sessionSummary?.session_surface_mode,
    surfaceModeMap,
  ]);

  // Leave the Core IM observer fanout when navigating away from a `live_im` session
  // (plain `session.detach` without `end_reason`), so Core's `desktop_viewing(live)`
  // turns false and future background IM messages properly set unread.
  // Track committed surface state strictly inside effects keyed by (ownerProfile, sessionId)
  // so render-phase state for the next route never overwrites the previous cleanup's snapshot.
  const committedSurfaceByKeyRef = useRef<
    Map<string, { mode: SessionSurfaceMode; detachId: string }>
  >(new Map());
  const sessionSurfaceKey = `${ownerProfile}\0${sessionId?.trim() ?? ""}`;
  const detachTargetId = runtimeSessionId?.trim() || sessionId?.trim() || "";

  useEffect(() => {
    const targetId = sessionId?.trim();
    if (!targetId) return;
    const key = sessionSurfaceKey;
    return () => {
      const committed = committedSurfaceByKeyRef.current.get(key);
      committedSurfaceByKeyRef.current.delete(key);
      if (committed?.mode !== "live_im") return;
      detachLiveImObserverSession(committed.detachId || targetId, ownerProfile);
    };
  }, [ownerProfile, sessionId, sessionSurfaceKey]);

  useEffect(() => {
    const targetId = sessionId?.trim();
    if (!targetId) return;
    committedSurfaceByKeyRef.current.set(sessionSurfaceKey, {
      mode: surfaceMode,
      detachId: detachTargetId || targetId,
    });
  }, [detachTargetId, sessionId, sessionSurfaceKey, surfaceMode]);

  const noticeTargetId = runtimeSessionId ?? sessionId ?? "";

  const handleHomeFeedback = useCallback(
    (feedback: HomeChannelActionFeedback) => {
      if (!noticeTargetId) return;
      appendNotice({
        sessionId: noticeTargetId,
        text: feedback.text,
        level:
          feedback.tone === "error"
            ? "error"
            : feedback.tone === "warn"
              ? "warning"
              : "info",
      });
    },
    [appendNotice, noticeTargetId],
  );

  const forkLocal = useForkLocalSession({
    sessionId,
    ownerProfile,
    onOpenedChild: (result) => {
      setActiveSessionId(result.session_id);
      navigate(sessionRoute(result.session_id, result.profile));
    },
  });

  const conversationExport = useSessionConversationExport({
    sessionId,
    ownerProfile,
    title,
    sessionData,
    sessionSummary,
    onOutcome: (outcome, format) => {
      if (!noticeTargetId || outcome.canceled) return;
      const formatLabel = format === "markdown" ? "Markdown" : "JSON";
      const suffix = outcome.truncated ? "（已达到单次导出上限，仅包含最近部分消息）" : "";
      appendNotice({
        sessionId: noticeTargetId,
        text: `已导出 ${formatLabel} 文件：${outcome.fileName}${suffix}`,
        level: outcome.truncated ? "warning" : "info",
      });
    },
    onError: (message) => {
      if (!noticeTargetId) return;
      appendNotice({
        sessionId: noticeTargetId,
        text: `导出对话失败：${message}`,
        level: "error",
      });
    },
  });

  const homeChannelAction = (
    <DetailHomeChannelAction
      sessionId={sessionId}
      ownerProfile={ownerProfile}
      sessionData={sessionData}
      sessionSummary={sessionSummary}
      sessionTitle={title}
      hidden={isBotChat}
      onFeedback={handleHomeFeedback}
    />
  );

  const imSurfaceDock =
    surfaceMode !== "local" ? (
      <ImSurfaceDock
        mode={surfaceMode}
        busy={runtimeIsBusy}
        stopping={stopping}
        forking={forkLocal.forking}
        forkUnsupported={forkLocal.unsupported}
        forkError={forkLocal.error}
        onStop={() => void onStop()}
        onFork={() => void forkLocal.fork()}
      />
    ) : null;

  const composerLocked = surfaceMode === "live_im" || surfaceMode === "read_only";
  const guardTimelineActions = useCallback(
    (actions: TimelineMessageActionsProps): TimelineMessageActionsProps => {
      if (!composerLocked) return actions;
      return {
        ...actions,
        capabilities: { edit: false, regenerate: false, fork: false, rewind: false },
        onEditResend: undefined,
        onRegenerate: undefined,
        onFork: undefined,
        onRewind: undefined,
      };
    },
    [composerLocked],
  );

  return {
    surfaceMode,
    composerLocked,
    sourceIdentity,
    homeChannelAction,
    sessionExport: {
      busyFormat: conversationExport.busyFormat,
      onExport: (format) => void conversationExport.exportFormat(format),
    },
    imSurfaceDock,
    guardTimelineActions,
  };
}
