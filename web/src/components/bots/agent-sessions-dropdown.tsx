import { useEffect, useId, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue, useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import type { SessionSummary, SessionsResponse } from "@hermes/protocol";
import { Badge, Button, LoadingIndicator } from "@hermes/shared-ui";
import {
  CtrlChevronDownIcon,
  CtrlChevronRightIcon,
  ImChatBubbleIcon,
  NavAgentIcon,
  NavNewChatIcon,
} from "@hermes/icons";
import { isClosedHomeDraft } from "@/components/app-shell/workbench-chat-helpers";
import { SessionStatusIcon } from "@/components/session-status-icon";
import { fetchSessionsList, sessionRecency } from "@/hooks/use-sessions";
import {
  BOT_CHAT_TITLE,
  rememberAgentCanonicalSession,
  rememberedAgentCanonicalSession,
  type Agent,
  type CanonicalChat,
} from "@/lib/bots/roster";
import { formatOperationError } from "@/lib/error-normalizer";
import { relativeTime } from "@/lib/format";
import {
  chatSessionSummaryMapAtom,
  deriveSessionVisualState,
  sessionIdMatches,
  type SessionVisualState,
  type SessionVisualStatusInput,
} from "@/lib/session-activity";
import {
  newChatProfileAtom,
  rememberSessionProfile,
  rememberSessionProfiles,
  sessionRoute,
} from "@/lib/session-profile";
import { sessionDisplayTitle } from "@/lib/session-title";
import {
  readSessionTitleOverrides,
  resolveSessionTitleOverride,
} from "@/lib/session-ui-state";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { gatewayActiveSessionsAtom } from "@/stores/gateway-active-sessions";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";
import { resolveAgentLiveStatus } from "./agent-roster-section";
import s from "./agent-sessions-dropdown.module.css";

/** 与侧栏 `WORKBENCH_RECENT_LIMIT` 保持一致，命中缓存时未展开即可读取总数且零额外请求。 */
export const AGENT_SESSIONS_FETCH_LIMIT = 50;
export const AGENT_SESSIONS_DEFAULT_VISIBLE = 6;
const AGENT_SESSIONS_LOAD_MORE_STEP = 12;

export interface AgentSessionsDropdownProps {
  /** 档案标识（用于按档案懒加载与携带 `?profile=` 导航）。 */
  profileName: string;
  /** 智能体或档案的中文展示名。 */
  label: string;
  /** 若该智能体存在常驻对话，在下拉顶部置顶展示。 */
  canonical: CanonicalChat | null;
  /** 是否已纳入智能体名册（用于过滤 CLI 产生的普通 `Bot Chat` 避免重复）。 */
  isAgent: boolean;
  /** 可选完整智能体对象，用于在常驻行展示实时运行状态。 */
  agent?: Agent;
}

export function isAgentCanonicalSessionRow(
  session: SessionSummary,
  profileName: string,
  canonical: CanonicalChat | null,
): boolean {
  // 仅当顶部已置顶展示常驻对话时才从普通列表中去重，避免新常驻在名册 15s 轮询回填前短暂隐身。
  if (!canonical) return false;
  if (
    sessionIdMatches(canonical.id, session.id) ||
    sessionIdMatches(canonical.resolvedId, session.id)
  ) {
    return true;
  }
  const remembered = rememberedAgentCanonicalSession(profileName);
  if (remembered && sessionIdMatches(remembered, session.id)) {
    return true;
  }
  return session.title === BOT_CHAT_TITLE;
}

function statusCaptionOf(visualState: SessionVisualState): string | null {
  switch (visualState.status) {
    case "needs_human":
      return "待确认";
    case "running":
      return "进行中";
    case "waiting":
      return "等待中";
    case "error":
      return visualState.interrupted ? "已中断" : "出错";
    case "completed":
      return null;
  }
}

export function AgentSessionsDropdown({
  profileName,
  label,
  canonical,
  agent,
}: AgentSessionsDropdownProps) {
  const navigate = useNavigate();
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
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

  // 仅展开时触发网络请求；QueryKey 与侧栏 useAllProfilesSessions(50) 完全对齐，
  // 侧栏已有缓存时收起态即可直接读到会话总数，且绝不并发轰炸后端。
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
    if (sessionsQuery.data || (!sessionsQuery.isFetching && !sessionsQuery.isError)) {
      setRetryingError(null);
    }
  }, [sessionsQuery.data, sessionsQuery.isError, sessionsQuery.isFetching]);

  const { regularSessions, regularTotal, totalCount } = useMemo(() => {
    const data = sessionsQuery.data;
    if (!data) {
      return {
        regularSessions: [] as SessionSummary[],
        regularTotal: null as number | null,
        totalCount: null as number | null,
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
      totalCount: computedRegularTotal + (canonical ? 1 : 0),
    };
  }, [canonical, profileName, sessionsQuery.data]);

  const titleOverrides = useMemo(
    () => (expanded ? readSessionTitleOverrides() : {}),
    // 仅展开读取本地重命名覆盖，并在会话列表变化时刷新
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [expanded, sessionsQuery.data],
  );

  const canonicalLiveStatus = useMemo(
    () => (expanded && agent && canonical ? resolveAgentLiveStatus(agent, visualInput) : null),
    [agent, canonical, expanded, visualInput],
  );

  const visibleRegularSessions = regularSessions.slice(0, visibleCount);
  const remainingLocalCount = Math.max(0, regularSessions.length - visibleCount);
  const remainingTotalCount =
    regularTotal !== null
      ? Math.max(remainingLocalCount, regularTotal - visibleRegularSessions.length)
      : remainingLocalCount;
  const hasMoreToExpand = remainingLocalCount > 0;
  const showFooter =
    !sessionsQuery.isLoading &&
    !sessionsQuery.isError &&
    (hasMoreToExpand || (regularTotal ?? 0) > AGENT_SESSIONS_DEFAULT_VISIBLE);

  const isCompletelyEmpty =
    !sessionsQuery.isLoading &&
    !sessionsQuery.isError &&
    sessionsQuery.data !== undefined &&
    !canonical &&
    regularSessions.length === 0;

  const isCanonicalOnlyEmpty =
    !sessionsQuery.isLoading &&
    !sessionsQuery.isError &&
    sessionsQuery.data !== undefined &&
    Boolean(canonical) &&
    regularSessions.length === 0;

  const activeError =
    !sessionsQuery.data
      ? (sessionsQuery.error ?? (sessionsQuery.isFetching ? retryingError : null))
      : null;

  const handleToggle = () => {
    setExpanded((prev) => {
      if (prev) {
        setVisibleCount(AGENT_SESSIONS_DEFAULT_VISIBLE);
        setRetryingError(null);
      }
      return !prev;
    });
  };

  const handleRetry = () => {
    setRetryingError(sessionsQuery.error ?? retryingError);
    void sessionsQuery.refetch();
  };

  const handleOpenCanonical = () => {
    if (!canonical) return;
    rememberAgentCanonicalSession(profileName, canonical.resolvedId);
    rememberSessionProfiles([
      [canonical.id, profileName],
      [canonical.resolvedId, profileName],
    ]);
    setActiveSessionId(canonical.resolvedId);
    navigate(sessionRoute(canonical.resolvedId, profileName));
  };

  const handleOpenSession = (session: SessionSummary) => {
    rememberSessionProfile(session.id, profileName);
    setActiveSessionId(session.id);
    navigate(sessionRoute(session.id, profileName));
  };

  const handleStartNewChat = () => {
    setNewChatProfile(profileName === activeProfile ? null : profileName);
    navigate("/");
  };

  const handleOpenHistory = () => {
    navigate(`/history?profile=${encodeURIComponent(profileName)}`);
  };

  const toggleSummary =
    totalCount !== null ? `对话 · ${totalCount} 条` : "对话 · 展开查看";

  const canonicalPreview = canonical
    ? stripMarkdownPreview(canonical.preview, 88)
    : "";
  const canonicalWhen = canonical?.lastActive ? relativeTime(canonical.lastActive) : "";
  const canonicalStatusCaption = canonicalLiveStatus
    ? statusCaptionOf(canonicalLiveStatus.visualState)
    : null;

  return (
    <div className={s.root} data-expanded={expanded ? "true" : "false"}>
      <Button
        variant="plain"
        fullWidth
        className={s.toggleBar}
        aria-expanded={expanded}
        aria-controls={panelId}
        data-testid={`agent-sessions-toggle-${profileName}`}
        onClick={handleToggle}
      >
        <span className={s.toggleLeft}>
          <ImChatBubbleIcon size={12} className={s.toggleIcon} aria-hidden="true" />
          <span className={s.toggleCount}>{toggleSummary}</span>
          {canonical && totalCount === null ? (
            <Badge size="sm" variant="soft" tone="info">
              含常驻
            </Badge>
          ) : null}
        </span>
        <span className={s.toggleRight}>
          <span className={s.toggleHint}>{expanded ? "收起" : "展开"}</span>
          <CtrlChevronDownIcon
            size={12}
            className={s.toggleChevron}
            data-open={expanded ? "true" : undefined}
            aria-hidden="true"
          />
        </span>
      </Button>

      {expanded ? (
        <div
          id={panelId}
          className={s.panel}
          data-testid={`agent-sessions-panel-${profileName}`}
        >
          {!isCompletelyEmpty ? (
            <div className={s.panelHeader}>
              <span className={s.panelHeaderLabel}>
                {canonical ? "常驻与多轮对话" : "多轮对话"}
              </span>
              <Button
                size="xs"
                variant="outline"
                leadingIcon={<NavNewChatIcon size={12} aria-hidden="true" />}
                onClick={handleStartNewChat}
              >
                和 TA 开新对话
              </Button>
            </div>
          ) : null}

          {canonical ? (
            <div className={s.canonicalWrap}>
              <Button
                variant="plain"
                fullWidth
                className={s.canonicalRow}
                data-testid={`agent-canonical-session-${profileName}`}
                data-canonical="true"
                onClick={handleOpenCanonical}
              >
                <span className={s.rowLeading}>
                  {canonicalLiveStatus &&
                  canonicalLiveStatus.visualState.status !== "completed" ? (
                    <SessionStatusIcon
                      status={canonicalLiveStatus.visualState.status}
                      decorative
                    />
                  ) : (
                    <NavAgentIcon size={16} className={s.canonicalIcon} aria-hidden="true" />
                  )}
                </span>
                <span className={s.canonicalBody}>
                  <span className={s.canonicalTitleLine}>
                    <span className={s.canonicalTitle}>常驻对话</span>
                    <Badge size="sm" variant="soft" tone="info">
                      常驻
                    </Badge>
                    <span className={s.canonicalCollabHint}>支持跨智能体 @ 协作</span>
                  </span>
                  {canonicalPreview ? (
                    <span className={s.canonicalPreview}>{canonicalPreview}</span>
                  ) : null}
                </span>
                <span className={s.rowTrailing}>
                  {canonicalStatusCaption ? (
                    <span
                      className={s.statusText}
                      data-status={canonicalLiveStatus?.visualState.status}
                    >
                      {canonicalStatusCaption}
                    </span>
                  ) : null}
                  {canonicalWhen ? <span className={s.timeText}>{canonicalWhen}</span> : null}
                  <CtrlChevronRightIcon
                    size={12}
                    className={s.rowArrow}
                    aria-hidden="true"
                  />
                </span>
              </Button>
            </div>
          ) : null}

          {activeError ? (
            <div className={s.errorRow} role="alert">
              <span className={s.errorText}>
                {formatOperationError(activeError, "读取对话列表")}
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
              <span>正在读取对话列表…</span>
            </div>
          ) : isCompletelyEmpty ? (
            <div className={s.emptyBox}>
              <span className={s.emptyText}>还没有与 {label} 的对话记录</span>
              <Button
                size="xs"
                variant="outline"
                leadingIcon={<NavNewChatIcon size={12} aria-hidden="true" />}
                onClick={handleStartNewChat}
              >
                和 TA 开新对话
              </Button>
            </div>
          ) : isCanonicalOnlyEmpty ? (
            <div className={s.emptyHintRow}>
              还没有普通多轮对话，点击上方「和 TA 开新对话」即可发起。
            </div>
          ) : regularSessions.length > 0 ? (
            <div className={s.regularSection}>
              {canonical ? <div className={s.sectionSubLabel}>普通多轮对话</div> : null}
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
                  const statusCaption = statusCaptionOf(visualState);
                  const recency = sessionRecency(session);
                  const timeCaption = recency > 0 ? relativeTime(recency) : "";

                  return (
                    <li key={session.id} className={s.sessionListItem}>
                      <Button
                        variant="plain"
                        fullWidth
                        className={s.sessionRow}
                        title={displayTitle}
                        data-testid={`agent-regular-session-${profileName}-${session.id}`}
                        onClick={() => handleOpenSession(session)}
                      >
                        <span className={s.rowLeading}>
                          <SessionStatusIcon status={visualState.status} decorative />
                        </span>
                        <span className={s.sessionTitle}>{displayTitle}</span>
                        <span className={s.rowTrailing}>
                          {statusCaption ? (
                            <span
                              className={s.statusText}
                              data-status={visualState.status}
                            >
                              {statusCaption}
                            </span>
                          ) : null}
                          {timeCaption ? (
                            <span className={s.timeText}>{timeCaption}</span>
                          ) : null}
                          <CtrlChevronRightIcon
                            size={12}
                            className={s.rowArrow}
                            aria-hidden="true"
                          />
                        </span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {showFooter ? (
            <div className={s.panelFooter}>
              <div className={s.footerLeft}>
                {hasMoreToExpand ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      setVisibleCount((prev) => prev + AGENT_SESSIONS_LOAD_MORE_STEP)
                    }
                  >
                    展开更多（还有 {remainingTotalCount} 条）
                  </Button>
                ) : regularTotal !== null && regularTotal > regularSessions.length ? (
                  <span className={s.footerNote}>
                    已显示最近 {regularSessions.length} 条，共 {regularTotal} 条
                  </span>
                ) : null}
              </div>
              <Button size="xs" variant="link" onClick={handleOpenHistory}>
                在历史记录中查看全部
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
