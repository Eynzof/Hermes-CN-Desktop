import { useContext, useEffect, useMemo, useState } from "react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { useAtomValue, useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import type { SessionSummary, SessionsResponse } from "@hermes/protocol";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { CtrlPlusIcon } from "@hermes/icons";
import { isClosedHomeDraft } from "@/components/app-shell/workbench-chat-helpers";
import { SessionStatusIcon } from "@/components/session-status-icon";
import { fetchSessionsList, sessionRecency } from "@/hooks/use-sessions";
import {
  BOT_CHAT_TITLE,
  rememberedAgentCanonicalSession,
  type CanonicalChat,
} from "@/lib/bots/roster";
import { formatOperationError } from "@/lib/error-normalizer";
import {
  chatSessionSummaryMapAtom,
  deriveSessionVisualState,
  sessionIdMatches,
  type SessionVisualStatusInput,
} from "@/lib/session-activity";
import {
  newChatProfileAtom,
  rememberSessionProfile,
  sessionRoute,
} from "@/lib/session-profile";
import { sessionDisplayTitle } from "@/lib/session-title";
import {
  readSessionTitleOverrides,
  resolveSessionTitleOverride,
} from "@/lib/session-ui-state";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { gatewayActiveSessionsAtom } from "@/stores/gateway-active-sessions";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";
import s from "./agent-sidebar-sessions.module.css";

/** 与侧栏 `WORKBENCH_RECENT_LIMIT` 对齐，共享缓存键并在折叠态零额外请求。 */
export const AGENT_SESSIONS_FETCH_LIMIT = 50;
export const AGENT_SESSIONS_DEFAULT_VISIBLE = 6;
const AGENT_SESSIONS_LOAD_MORE_STEP = 12;

export interface AgentSidebarSessionsProps {
  /** 档案标识（用于按档案懒加载与携带 `?profile=` 导航）。 */
  profileName: string;
  /** 智能体展示名（用于无障碍标签）。 */
  label: string;
  /** 智能体常驻对话信息，用于过滤掉已由父行代表的常驻会话避免重复。 */
  canonical: CanonicalChat | null;
  /** 当前子树是否处于展开态。 */
  expanded: boolean;
  /** 关联父行箭头按钮的 `aria-controls` ID。 */
  panelId: string;
  /** 当前打开的会话 ID（用于高亮当前子会话）。 */
  activeSessionId: string | null;
  /** 当前打开会话的归属档案（避免跨档案同 ID 误高亮）。 */
  activeOwner: string;
  /** 格式化侧栏时间戳（与智能体父行保持一致）。 */
  formatTime: (unixSec: number) => string;
}

export function isAgentCanonicalSessionRow(
  session: SessionSummary,
  profileName: string,
  canonical: CanonicalChat | null,
): boolean {
  if (
    canonical &&
    (sessionIdMatches(canonical.id, session.id) ||
      sessionIdMatches(canonical.resolvedId, session.id))
  ) {
    return true;
  }
  const remembered = rememberedAgentCanonicalSession(profileName);
  if (remembered && sessionIdMatches(remembered, session.id)) {
    return true;
  }
  return session.title === BOT_CHAT_TITLE;
}

function AgentSidebarSessionsBody({
  profileName,
  label,
  canonical,
  expanded,
  activeSessionId,
  activeOwner,
  formatTime,
}: Omit<AgentSidebarSessionsProps, "panelId">) {
  const navigate = useNavigate();
  const [visibleCount, setVisibleCount] = useState(AGENT_SESSIONS_DEFAULT_VISIBLE);
  const [retryingError, setRetryingError] = useState<unknown>(null);

  const activeProfile = useAtomValue(activeProfileAtom);
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);
  const setNewChatProfile = useSetAtom(newChatProfileAtom);
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const subagentsBySession = useAtomValue(subagentsBySessionAtom);
  const cliDelegationsBySession = useAtomValue(cliDelegationsBySessionAtom);
  const remoteActiveByKey = useAtomValue(gatewayActiveSessionsAtom);

  const visualInput = useMemo<SessionVisualStatusInput>(
    () => ({
      summaryBySession,
      subagentsBySession,
      cliDelegationsBySession,
      remoteActiveByKey,
    }),
    [cliDelegationsBySession, remoteActiveByKey, subagentsBySession, summaryBySession],
  );

  // 仅在展开态触发网络请求；QueryKey 与侧栏 useAllProfilesSessions(50) 对齐以复用缓存。
  const sessionsQuery = useQuery<SessionsResponse>({
    queryKey: ["sessions", profileName, AGENT_SESSIONS_FETCH_LIMIT, 0, "active"] as const,
    queryFn: ({ signal }) =>
      fetchSessionsList(AGENT_SESSIONS_FETCH_LIMIT, 0, {
        includeArchived: false,
        signal,
        profile: profileName,
      }),
    enabled: expanded,
  });

  useEffect(() => {
    if (!expanded || sessionsQuery.data || (!sessionsQuery.isFetching && !sessionsQuery.isError)) {
      setRetryingError(null);
    }
  }, [expanded, sessionsQuery.data, sessionsQuery.isError, sessionsQuery.isFetching]);

  const { regularSessions, regularTotal } = useMemo(() => {
    const data = sessionsQuery.data;
    if (!data) {
      return {
        regularSessions: [] as SessionSummary[],
        regularTotal: null as number | null,
      };
    }
    const raw = data.sessions;
    const filtered = raw
      .filter(
        (session) =>
          !session.archived &&
          !isClosedHomeDraft(session) &&
          !isAgentCanonicalSessionRow(session, profileName, canonical),
      )
      .sort((a, b) => sessionRecency(b) - sessionRecency(a));
    const excludedInPage = raw.length - filtered.length;
    const computedRegularTotal = Math.max(filtered.length, data.total - excludedInPage);
    return {
      regularSessions: filtered,
      regularTotal: computedRegularTotal,
    };
  }, [canonical, profileName, sessionsQuery.data]);

  const titleOverrides = useMemo(
    () => (expanded ? readSessionTitleOverrides() : {}),
    // 展开态或列表刷新时读取本地重命名覆盖
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [expanded, sessionsQuery.data],
  );

  const visibleRegularSessions = regularSessions.slice(0, visibleCount);
  const remainingLocalCount = Math.max(0, regularSessions.length - visibleCount);
  const remainingTotalCount =
    regularTotal !== null
      ? Math.max(remainingLocalCount, regularTotal - visibleRegularSessions.length)
      : remainingLocalCount;
  const hasMoreToExpand = remainingLocalCount > 0;
  const isTruncated =
    hasMoreToExpand ||
    (regularTotal !== null && regularTotal > visibleRegularSessions.length) ||
    regularSessions.length > AGENT_SESSIONS_DEFAULT_VISIBLE;

  const activeError =
    !sessionsQuery.data
      ? (sessionsQuery.error ?? (sessionsQuery.isFetching ? retryingError : null))
      : null;

  const isEmpty =
    !sessionsQuery.isLoading &&
    !activeError &&
    sessionsQuery.data !== undefined &&
    regularSessions.length === 0;

  const handleRetry = () => {
    setRetryingError(sessionsQuery.error ?? retryingError);
    void sessionsQuery.refetch();
  };

  const handleOpenSession = (session: SessionSummary) => {
    rememberSessionProfile(session.id, profileName);
    setActiveSessionId(session.id);
    navigate(sessionRoute(session.id, profileName), {
      state: { railView: "agents" },
    });
  };

  const handleStartNewChat = () => {
    setNewChatProfile(profileName === activeProfile ? null : profileName);
    navigate("/");
  };

  const handleOpenHistory = () => {
    navigate(`/history?profile=${encodeURIComponent(profileName)}`);
  };

  return (
    <div className={s.subtree}>
      {activeError ? (
        <div className={s.errorRow} role="alert">
          <span className={s.errorText}>
            {formatOperationError(activeError, "读取会话列表")}
          </span>
          <Button
            size="xs"
            variant="outline"
            loading={sessionsQuery.isFetching}
            onClick={handleRetry}
          >
            重试
          </Button>
        </div>
      ) : sessionsQuery.isLoading && !sessionsQuery.data ? (
        <div className={s.stateRow} role="status">
          <LoadingIndicator size="xs" />
          <span>正在加载会话…</span>
        </div>
      ) : isEmpty ? (
        <>
          <div className={s.emptyHint}>暂无其他会话</div>
          <Button
            variant="plain"
            fullWidth
            className={s.newChatRow}
            data-testid={`agent-sidebar-new-chat-${profileName}`}
            aria-label={`和 ${label} 开新对话`}
            onClick={handleStartNewChat}
          >
            <span className={s.newChatIcon} aria-hidden="true">
              <CtrlPlusIcon size={12} />
            </span>
            <span className={s.newChatLabel}>和 TA 开新对话</span>
          </Button>
        </>
      ) : regularSessions.length > 0 ? (
        <>
          <ul className={s.sessionList}>
            {visibleRegularSessions.map((session) => {
              const override = resolveSessionTitleOverride(
                titleOverrides,
                session.id,
                profileName,
              );
              const displayTitle = sessionDisplayTitle({
                id: session.id,
                title: override ?? session.title,
                preview: session.preview,
              });
              const visualState = deriveSessionVisualState(
                { ...session, profile: session.profile ?? profileName },
                visualInput,
              );
              const recency = sessionRecency(session);
              const timeText = recency > 0 ? formatTime(recency) : "";
              const isActive =
                Boolean(activeSessionId) &&
                activeOwner === profileName &&
                sessionIdMatches(session.id, activeSessionId);

              return (
                <li key={session.id} className={s.sessionItem}>
                  <Button
                    variant="plain"
                    fullWidth
                    active={isActive}
                    className={s.sessionRow}
                    title={displayTitle}
                    aria-current={isActive ? "page" : undefined}
                    data-testid={`agent-regular-session-${profileName}-${session.id}`}
                    onClick={() => handleOpenSession(session)}
                  >
                    <span className={s.statusSlot}>
                      <SessionStatusIcon
                        status={visualState.status}
                        decorative
                        animated={visualState.status === "running"}
                      />
                    </span>
                    <span className={s.sessionTitle}>{displayTitle}</span>
                    {timeText ? <span className={s.sessionTime}>{timeText}</span> : null}
                  </Button>
                </li>
              );
            })}
          </ul>

          {isTruncated ? (
            <div className={s.moreRow}>
              {hasMoreToExpand ? (
                <Button
                  variant="plain"
                  className={s.footerLinkBtn}
                  onClick={() =>
                    setVisibleCount((prev) => prev + AGENT_SESSIONS_LOAD_MORE_STEP)
                  }
                >
                  展开更多（{remainingTotalCount}）
                </Button>
              ) : (
                <span />
              )}
              <Button
                variant="plain"
                className={s.footerLinkBtn}
                onClick={handleOpenHistory}
              >
                查看全部
              </Button>
            </div>
          ) : null}

          <Button
            variant="plain"
            fullWidth
            className={s.newChatRow}
            data-testid={`agent-sidebar-new-chat-${profileName}`}
            aria-label={`和 ${label} 开新对话`}
            onClick={handleStartNewChat}
          >
            <span className={s.newChatIcon} aria-hidden="true">
              <CtrlPlusIcon size={12} />
            </span>
            <span className={s.newChatLabel}>开新对话</span>
          </Button>
        </>
      ) : null}
    </div>
  );
}

export function AgentSidebarSessions({
  panelId,
  expanded,
  profileName,
  label,
  canonical,
  activeSessionId,
  activeOwner,
  formatTime,
}: AgentSidebarSessionsProps) {
  const queryClient = useContext(QueryClientContext);
  const [hasOpened, setHasOpened] = useState(expanded);
  if (expanded && !hasOpened) setHasOpened(true);

  return (
    <div
      id={panelId}
      className={s.collapseWrap}
      data-expanded={expanded ? "true" : "false"}
      data-testid={`agent-sessions-panel-${profileName}`}
      aria-hidden={!expanded || undefined}
      inert={!expanded ? true : undefined}
    >
      <div className={s.collapseInner}>
        {hasOpened && queryClient ? (
          <AgentSidebarSessionsBody
            profileName={profileName}
            label={label}
            canonical={canonical}
            expanded={expanded}
            activeSessionId={activeSessionId}
            activeOwner={activeOwner}
            formatTime={formatTime}
          />
        ) : null}
      </div>
    </div>
  );
}
