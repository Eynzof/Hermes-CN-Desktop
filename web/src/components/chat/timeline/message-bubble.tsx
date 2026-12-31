import { memo, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import {
  ChatEditIcon,
  ChatForkIcon,
  ChatMuteIcon,
  ChatSpeakerIcon,
  ChatUndoIcon,
  ImRefreshIcon,
  SysInfoIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { LoadingIndicator } from "@hermes/shared-ui";
import type { SessionUsageResult } from "@hermes/protocol";
import {
  DEFAULT_ASSISTANT_BLOB_ID,
  assistantAvatarDataUrlAtom,
  assistantAvatarEffectiveAtom,
  assistantDisplayNameAtom,
  showReasoningAtom,
} from "@/stores/ui";
import type { MessageActionCapabilities, MessageActionPlan } from "@/lib/message-actions";
import { AgentAvatar } from "@/components/bots/agent-avatar";
import { AgentProfileCard } from "@/components/bots/agent-profile-card";
import { BlobAvatar, type BlobMotionState } from "@/components/bots/blob-avatar";
import { TeammateCard } from "@/components/bots/teammate-card";
import { parseTeammateIncoming, parseTeammateReply } from "@/lib/bots/teammate-messages";
import { CopyButton } from "@/components/ui/copy-button";
import { MobileOriginBadge } from "@/components/session-origin-badge";
import { isMobileClientKind } from "@/lib/source-meta";
import type { SpeechPlaybackControls } from "@/hooks/use-speech-playback";
import { isSkillInvocationText } from "@/lib/skill-invocation";
import { formatUserClampToggleLabel, shouldClampUserText } from "@/lib/user-bubble-clamp";
import type { ChatMessage } from "../chat-types";
import { AssistantProfileCard } from "../assistant-profile-card";
import profileCard from "../assistant-profile-card.module.css";
import { AssistantIdentityContext } from "../assistant-identity";
import { MessageImage } from "../message-image";
import { MessageText } from "../message-text";
import { PublishedArtifactList } from "../published-artifact-card";
import { extractPublishedArtifacts } from "../published-artifacts";
import { LatestTurnChangesSlot } from "../turn-changes-card";
import { WikiRecallPill } from "../wiki-recall-pill";
import { SkillInvocationMessage } from "../skill-invocation-message";
import { ReasoningBlock, ToolChain } from "../tool-trace";
import { useCompanionAssistantSendEnter, useUserBubbleSendEnter } from "../send-transition";
import sendTransitionStyles from "../send-transition.module.css";
import s from "../message-timeline.module.css";
import checkpointStyles from "../checkpoint-drawer.module.css";
import b from "./message-bubble.module.css";
import type { RetryWaitState } from "@/stores/chat-runtime/types";
import {
  InlineUserEditBox,
  MessageBlocks,
  ProgressBlock,
  RichCopyButton,
  SystemNoticeText,
  getCopyableText,
  getReadableText,
  type RetryNowResult,
} from "./message-blocks";
import { MessageStatsFooter, sessionUsageFallbackStats } from "./message-stats";
import { RetryModelSwitchButton, type RetryModelSwitchAction } from "./retry-model-switch-button";
import { CompressedSummaryNotice, ErrorNotice } from "./message-system-notices";

export interface TimelineMessageActionsProps {
  capabilities: MessageActionCapabilities;
  busy?: boolean;
  isBotChat?: boolean;
  busyMessageId?: string | null;
  onEditResend?: (
    message: ChatMessage,
    nextText: string,
    plan: MessageActionPlan,
    options?: { keepOriginal?: boolean },
  ) => Promise<boolean>;
  onRegenerate?: (message: ChatMessage, plan: MessageActionPlan) => Promise<boolean>;
  onFork?: (message: ChatMessage, messageIndex: number) => Promise<string | null>;
  onRewind?: (message: ChatMessage, plan: MessageActionPlan) => Promise<boolean>;
  onOpenCheckpoints?: (opts?: { focusHash?: string; highlightFiles?: string[] }) => void;
}

const TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
});

function formatTime(timestamp: number): string {
  return TIME_FORMATTER.format(new Date(timestamp));
}

export interface MessageBubbleProps {
  sessionId?: string;
  profile?: string;
  message: ChatMessage;
  messageIndex: number;
  /** 仅当前对话最新一条 assistant 消息联动流式思考与完成轻跳，所有历史消息静态。 */
  isLatestAssistant?: boolean;
  turnStartedAt?: number;
  sessionUsage?: SessionUsageResult | null;
  progressModel?: string;
  liveStatusMessage?: string;
  retryWait?: RetryWaitState;
  onRetryNow?: () => Promise<RetryNowResult | void> | RetryNowResult | void;
  retryModelSwitch?: RetryModelSwitchAction;
  speech?: SpeechPlaybackControls;
  onRetry?: () => void;
  onCompress?: () => void;
  compressDisabled?: boolean;
  isLatestError?: boolean;
  errorRepeatCount?: number;
  actionPlan?: MessageActionPlan;
  actions?: TimelineMessageActionsProps;
  editing?: boolean;
  onStartEdit?: (messageId: string) => void;
  onCancelEdit?: (messageId: string) => void;
}

export const MessageBubble = memo(function MessageBubble({
  sessionId, profile,
  message,
  messageIndex,
  isLatestAssistant = false,
  turnStartedAt,
  sessionUsage,
  progressModel,
  liveStatusMessage,
  retryWait,
  onRetryNow,
  retryModelSwitch,
  speech,
  onRetry,
  onCompress,
  compressDisabled,
  isLatestError,
  errorRepeatCount,
  actionPlan,
  actions,
  editing = false,
  onStartEdit,
  onCancelEdit,
}: MessageBubbleProps) {
  const showReasoning = useAtomValue(showReasoningAtom);
  const identity = useContext(AssistantIdentityContext);
  const globalDisplayName = useAtomValue(assistantDisplayNameAtom);
  const customGlobalAvatarDataUrl = useAtomValue(assistantAvatarDataUrlAtom);
  const globalAvatarDataUrl = useAtomValue(assistantAvatarEffectiveAtom);
  const assistantDisplayName = identity?.name ?? globalDisplayName;
  const assistantAvatarDataUrl = identity?.avatarUrl ?? globalAvatarDataUrl;
  const avatarBtnRef = useRef<HTMLButtonElement | null>(null);
  const bubbleElRef = useRef<HTMLDivElement | null>(null);
  const [userExpanded, setUserExpanded] = useState(false);
  const isUser = message.role === "user";
  const isToolOnly = message.role === "tool";
  const isSystem = message.role === "system";
  // 智能体之间互发的消息：收到的一条（user）和对方的回复通知（system）都画成署名卡片。
  const teammate = isUser
    ? parseTeammateIncoming(message.text)
    : isSystem && !message.error
      ? parseTeammateReply(message.text)
      : null;
  const streaming = message.status === "streaming";
  const hasRunningTool =
    streaming &&
    (Boolean(message.tools?.some((tool) => tool.status === "running")) ||
      Boolean(message.blocks?.some((block) => block.type === "tool" && block.tool.status === "running")));
  const [justFinished, setJustFinished] = useState(false);
  const prevStreamingRef = useRef(streaming);
  useEffect(() => {
    const wasStreaming = prevStreamingRef.current;
    prevStreamingRef.current = streaming;
    if (
      isLatestAssistant &&
      wasStreaming &&
      !streaming &&
      message.status !== "error" &&
      (typeof document === "undefined" || !document.hidden)
    ) {
      setJustFinished(true);
      const timer = window.setTimeout(() => setJustFinished(false), 520);
      return () => window.clearTimeout(timer);
    }
    if (!isLatestAssistant) {
      setJustFinished(false);
    }
  }, [isLatestAssistant, message.status, streaming]);

  const bubbleBlobState: BlobMotionState = !isLatestAssistant
    ? "idle"
    : message.status === "error"
      ? "error"
      : justFinished
        ? "done"
        : streaming
          ? hasRunningTool
            ? "tool"
            : "thinking"
          : "idle";
  const bubbleBlobTier = isLatestAssistant ? "hero" : "static";
  const copyable = getCopyableText(message);
  const hasRichCopyContent = Boolean(
    copyable ||
      message.images?.length ||
      message.blocks?.some((block) => block.type === "image"),
  );
  const readable = !isUser && !isSystem && !isToolOnly && !streaming && message.status !== "error"
    ? getReadableText(message)
    : undefined;
  const speechStatus = speech?.state.messageId === message.id ? speech.state.status : "idle";
  const speechBusy = speechStatus === "preparing" || speechStatus === "speaking";
  const hasBlocks = !isUser && Boolean(message.blocks?.length || message.moa);
  const publishedArtifacts = !isUser && !isSystem
    ? extractPublishedArtifacts(message)
    : { published: [], pending: [] };
  const hasPublishedArtifacts =
    publishedArtifacts.published.length > 0 || publishedArtifacts.pending.length > 0;
  const hasSkillInvocation = isSkillInvocationText(message.text);
  const sendEnter = useUserBubbleSendEnter(message.id, isUser && !editing && !teammate && !hasSkillInvocation);
  const setBubbleRef = useCallback((node: HTMLDivElement | null) => {
    bubbleElRef.current = node;
    if (isUser) sendEnter.bubbleRef.current = node;
  }, [isUser, sendEnter.bubbleRef]);
  const shouldClampUser = isUser && !editing && shouldClampUserText(message.text);
  const userCollapsed = shouldClampUser && !userExpanded;
  const assistantSendEnter = useCompanionAssistantSendEnter(
    message.id,
    !isUser && !isSystem && !isToolOnly && !teammate && !hasSkillInvocation,
  );
  const messageStats = message.stats ?? sessionUsageFallbackStats(message, sessionUsage);
  const avatarContent = identity
    ? identity.blobId
      ? (
          <BlobAvatar
            id={identity.blobId}
            size={36}
            state={bubbleBlobState}
            tier={bubbleBlobTier}
            trackRef={avatarBtnRef}
          />
        )
      : identity.agent
        ? (
            <AgentAvatar
              agent={identity.agent}
              size={36}
              state={bubbleBlobState}
              tier={bubbleBlobTier}
              trackRef={avatarBtnRef}
            />
          )
        : <img className={s.rowAvatar} src={assistantAvatarDataUrl} alt="" />
    : !customGlobalAvatarDataUrl
      ? (
          <BlobAvatar
            id={DEFAULT_ASSISTANT_BLOB_ID}
            size={36}
            state={bubbleBlobState}
            tier={bubbleBlobTier}
            trackRef={avatarBtnRef}
          />
        )
      : <img className={s.rowAvatar} src={customGlobalAvatarDataUrl} alt="" />;
  const avatarTrigger = (
    <button
      ref={avatarBtnRef}
      type="button"
      className={s.avatarButton}
      aria-label={`查看 ${assistantDisplayName} 资料`}
    >
      {avatarContent}
    </button>
  );

  if (teammate) {
    return (
      <div className={s.messageRow} data-part="message-row" data-role="teammate" data-teammate={teammate.kind}>
        <TeammateCard message={teammate} />
      </div>
    );
  }

  if (hasSkillInvocation) {
    return (
      <div className={s.messageRow} data-part="message-row" data-role="system" data-system-kind="skill-invocation">
        <div
          className={s.systemNotice}
          data-kind="skill-invocation"
          role="status"
        >
          <span
            className={`${b.systemNoticeIconWrap} ${b.systemNoticeIconWrapTitle}`}
            aria-hidden="true"
          >
            <SysInfoIcon
              className={s.systemNoticeIcon}
              size={16}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>
          <div className={s.systemNoticeBody}>
            <div className={s.systemNoticeTitle}>已加载技能</div>
            <SkillInvocationMessage text={message.text ?? ""} />
          </div>
        </div>
      </div>
    );
  }

  if (isToolOnly) {
    return (
      <div className={s.messageRow} data-part="message-row" data-role="assistant">
        {/* 与带头像的行保持左缘对齐的占位列。 */}
        <div className={s.avatarCol} aria-hidden />
        <div className={s.messageContent}>
          <ToolChain tools={message.tools ?? []} />
          {hasPublishedArtifacts ? (
            <PublishedArtifactList
              published={publishedArtifacts.published}
              pending={publishedArtifacts.pending}
            />
          ) : null}
        </div>
      </div>
    );
  }

  if (isSystem) {
    const text = message.text || message.reasoning || "";
    if (message.compressedSummary) {
      return (
        <div
          className={s.messageRow}
          data-part="message-row"
          data-role="system"
          data-system-kind="compression-summary"
        >
          <div className={s.systemNotice} data-kind="compression-summary" role="status">
            <span
              className={`${b.systemNoticeIconWrap} ${b.systemNoticeIconWrapTitle}`}
              aria-hidden="true"
            >
              <SysInfoIcon
                className={s.systemNoticeIcon}
                size={16}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </span>
            <div className={s.systemNoticeBody}>
              <CompressedSummaryNotice text={text} />
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className={s.messageRow} data-part="message-row" data-role="system">
        <div
          className={s.systemNotice}
          data-error={message.error ? "true" : undefined}
          role={message.error ? "alert" : "status"}
        >
          <span
            className={
              message.error
                ? `${b.systemNoticeIconWrap} ${b.systemNoticeIconWrapTitle}`
                : b.systemNoticeIconWrap
            }
            aria-hidden="true"
          >
            <SysWarnIcon
              className={s.systemNoticeIcon}
              size={16}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>
          <div className={s.systemNoticeBody}>
            {message.error ? (
              <ErrorNotice
                text={text}
                onRetry={onRetry}
                onCompress={onCompress}
                compressDisabled={compressDisabled}
                isLatest={isLatestError}
                repeatCount={errorRepeatCount}
              />
            ) : (
              (() => {
                const noticeAction = message.noticeAction;
                return (
                  <>
                    <SystemNoticeText text={text} />
                    {noticeAction?.kind === "open_checkpoints" && actions?.onOpenCheckpoints ? (
                      <button
                        type="button"
                        className={checkpointStyles.systemNoticeAction}
                        data-testid="notice-open-checkpoints-btn"
                        onClick={() =>
                          actions.onOpenCheckpoints!({
                            focusHash: noticeAction.focusHash,
                            highlightFiles: noticeAction.files,
                          })
                        }
                      >
                        {noticeAction.label}
                      </button>
                    ) : null}
                    {noticeAction?.kind === "interrupt_and_switch_model" &&
                    retryModelSwitch &&
                    (!noticeAction.model ||
                      noticeAction.model === retryModelSwitch.pendingModel) ? (
                      <RetryModelSwitchButton
                        action={retryModelSwitch}
                        label={noticeAction.label}
                        className={b.noticeSwitchAction}
                        testId="notice-interrupt-switch-model-btn"
                      />
                    ) : null}
                  </>
                );
              })()
            )}
          </div>
        </div>
      </div>
    );
  }

  const bubbleSendEnterClass = sendEnter.origin && sendEnter.useFallbackCss
    ? sendTransitionStyles.userBubbleFallbackEnter
    : "";
  const bubbleClassName = [
    s.bubble,
    isUser && !editing ? b.userBubble : "",
    bubbleSendEnterClass,
  ].filter(Boolean).join(" ");
  const assistantStaggerClass = assistantSendEnter.staggerOrigin === "home"
    ? sendTransitionStyles.assistantRowStaggerHome
    : assistantSendEnter.staggerOrigin === "detail"
      ? sendTransitionStyles.assistantRowStaggerDetail
      : "";
  const rowClassName = [
    s.messageRow,
    sendEnter.wasRecentlySent ? sendTransitionStyles.userRowSent : "",
    assistantStaggerClass,
  ].filter(Boolean).join(" ");

  return (
    <div
      className={rowClassName}
      data-part="message-row"
      data-role={isUser ? "user" : "assistant"}
      data-message-id={message.id}
      data-send-entered={sendEnter.wasRecentlySent ? "true" : undefined}
      data-send-flying={sendEnter.hiddenForFlight ? "true" : undefined}
      data-send-stagger={assistantSendEnter.staggerOrigin ?? undefined}
      onAnimationEnd={assistantSendEnter.staggerOrigin ? assistantSendEnter.onAnimationEnd : undefined}
    >
      {/* IM 式布局：Hermes 头像独立于气泡左侧一列（点击弹资料卡）；用户侧
          不显示头像与昵称，气泡右贴。 */}
      {!isUser ? (
        <div className={s.avatarCol}>
          {identity?.profile ? (
            // 智能体常驻对话：弹这个智能体自己的资料卡，按钮作用在它的档案上。
            <AgentProfileCard
              profile={identity.profile}
              name={assistantDisplayName}
              handle={identity.handle}
              avatar={
                identity.blobId ? (
                  <BlobAvatar id={identity.blobId} size={64} tier="hero" />
                ) : identity.agent ? (
                  <AgentAvatar agent={identity.agent} size={64} tier="hero" />
                ) : (
                  <img className={profileCard.bigAvatar} src={assistantAvatarDataUrl} alt={`${assistantDisplayName} 头像`} />
                )
              }
              actions={["edit", "soul", "model"]}
              links={["skills", "profiles"]}
              trigger={avatarTrigger}
            />
          ) : (
            <AssistantProfileCard model={progressModel || sessionUsage?.model} trigger={avatarTrigger} />
          )}
        </div>
      ) : null}
      <div className={s.messageContent}>
        {!isUser ? (
          <div className={s.assistantName}>
            <span>{assistantDisplayName}</span>
            {message.fallbackFrom ? (
              <span
                className={b.fallbackBadge}
                data-testid="message-fallback-badge"
                title={`已由 ${message.fallbackFrom.provider ? `${message.fallbackFrom.provider}/` : ""}${message.fallbackFrom.model} 降级至 ${message.executedRoute?.provider ? `${message.executedRoute.provider}/` : ""}${message.executedRoute?.model ?? message.stats?.model ?? "备用模型"}`}
              >
                备用模型 {message.executedRoute?.model ?? message.stats?.model ?? "未知"}（原 {message.fallbackFrom.model}）
              </span>
            ) : null}
          </div>
        ) : null}
        <div
          ref={setBubbleRef}
          className={bubbleClassName}
          data-part="message-bubble"
          data-role={isUser ? "user" : "assistant"}
          data-editing={editing ? "true" : undefined}
          data-find-searchable={editing ? undefined : "true"}
          data-streaming={streaming ? "true" : undefined}
          data-send-enter={sendEnter.origin ?? undefined}
          onAnimationEnd={sendEnter.origin ? sendEnter.onAnimationEnd : undefined}
        >
          {editing && isUser && actionPlan && actions?.onEditResend ? (
            <InlineUserEditBox
              initialText={message.text ?? ""}
              disabled={actions.busyMessageId === message.id}
              onCancel={() => onCancelEdit?.(message.id)}
              onSave={async (nextText, keepOriginal) => {
                const ok = await actions.onEditResend!(message, nextText, actionPlan, { keepOriginal });
                if (ok) onCancelEdit?.(message.id);
              }}
            />
          ) : hasBlocks ? (
            <>
              <MessageBlocks
                sessionId={sessionId}
                profile={profile}
                message={message}
                streaming={streaming}
                turnStartedAt={turnStartedAt}
                sessionUsage={sessionUsage}
                progressModel={progressModel}
                liveStatusMessage={liveStatusMessage}
                retryWait={retryWait}
                onRetryNow={onRetryNow}
                retryModelSwitch={retryModelSwitch}
              />
              {hasPublishedArtifacts ? (
                <PublishedArtifactList
                  published={publishedArtifacts.published}
                  pending={publishedArtifacts.pending}
                />
              ) : null}
            </>
          ) : (
            <>
              {message.text ? (
                shouldClampUser ? (
                  <>
                    <div
                      className={userCollapsed ? b.userBubbleClamped : undefined}
                      data-clamped={userCollapsed ? "true" : undefined}
                    >
                      <MessageText text={message.text} streaming={streaming} />
                    </div>
                    <button
                      type="button"
                      className={b.userClampToggle}
                      data-testid="user-bubble-clamp-toggle"
                      aria-expanded={userExpanded}
                      onMouseDown={(event) => event.stopPropagation()}
                      onDoubleClick={(event) => { event.preventDefault(); event.stopPropagation(); }}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setUserExpanded((open) => {
                          if (open) {
                            try { bubbleElRef.current?.scrollIntoView?.({ block: "nearest" }); } catch {}
                          }
                          return !open;
                        });
                      }}
                    >
                      {formatUserClampToggleLabel(message.text, userExpanded)}
                    </button>
                  </>
                ) : isUser ? (
                  <MessageText text={message.text} streaming={streaming} />
                ) : (
                  <div data-rich-copy-surface="reply">
                    <MessageText text={message.text} streaming={streaming} />
                  </div>
                )
              ) : null}
              {message.images?.length ? (
                <div className={s.messageImages}>
                  {message.images.map((image, index) => (
                    <MessageImage
                      key={`${image.url ?? image.name ?? image.alt ?? "image"}-${index}`}
                      image={image}
                    />
                  ))}
                </div>
              ) : null}
              {showReasoning && message.reasoning ? (
                <ReasoningBlock
                  className={s.reasoning}
                  text={message.reasoning}
                  streaming={streaming && !message.text}
                />
              ) : null}
              {message.tools?.length ? <ToolChain className={s.toolChain} tools={message.tools} /> : null}
              {hasPublishedArtifacts ? (
                <PublishedArtifactList
                  published={publishedArtifacts.published}
                  pending={publishedArtifacts.pending}
                />
              ) : null}
              {streaming ? (
                <ProgressBlock
                  turnStartedAt={turnStartedAt}
                  sessionUsage={sessionUsage}
                  progressModel={progressModel}
                  statusText={liveStatusMessage}
                  retryWait={retryWait}
                  onRetryNow={onRetryNow}
                  retryModelSwitch={retryModelSwitch}
                  replying={Boolean(message.text?.trim())}
                />
              ) : null}
            </>
          )}
        </div>
        {!isUser && !isSystem && !isToolOnly ? (
          <WikiRecallPill sessionId={sessionId} profile={profile} message={message} />
        ) : null}
        {isLatestAssistant && !isUser && !streaming && message.status !== "error" ? (
          <LatestTurnChangesSlot sessionId={sessionId} />
        ) : null}
        <div className={s.messageActions} data-find-ignore="true">
          <span className={s.messageActionsControls}>
            {isUser && actionPlan && actions && !editing ? (
              <span
                className={s.messageHoverActions}
                data-busy={actions.busyMessageId === message.id ? "true" : undefined}
              >
                {actionPlan.canEdit && actions.onEditResend ? (
                  <button
                    type="button"
                    className={s.messageActionButton}
                    onClick={() => onStartEdit?.(message.id)}
                    disabled={Boolean(actions.busyMessageId)}
                    title="编辑并重新发送"
                  >
                    <ChatEditIcon size={12} aria-hidden="true" />
                    <span>编辑重发</span>
                  </button>
                ) : null}
                {actionPlan.canFork && actions.onFork ? (
                  <button
                    type="button"
                    className={s.messageActionButton}
                    onClick={() => void actions.onFork!(message, messageIndex)}
                    disabled={Boolean(actions.busyMessageId)}
                    title="从此处创建新分叉对话"
                  >
                    <ChatForkIcon size={12} aria-hidden="true" />
                    <span>从此分叉</span>
                  </button>
                ) : null}
                {actionPlan.canRewind && actions.onRewind ? (
                  <button
                    type="button"
                    className={s.messageActionButton}
                    onClick={() => void actions.onRewind!(message, actionPlan)}
                    disabled={Boolean(actions.busyMessageId)}
                    title="撤回该轮及之后对话，并将原提问填回输入框"
                  >
                    <ChatUndoIcon size={12} aria-hidden="true" />
                    <span>{actionPlan.rewindLabel}</span>
                  </button>
                ) : null}
              </span>
            ) : null}
            <span>{formatTime(message.createdAt)}</span>
            {isUser && isMobileClientKind(message.clientKind) ? (
              <MobileOriginBadge
                variant="corner"
                testId="user-message-mobile-badge"
                tooltip="从手机端发送"
              />
            ) : null}
            {copyable && !isUser && !isSystem && !isToolOnly && !streaming && hasRichCopyContent ? (
              <span className={b.copyCluster} data-testid="message-copy-cluster">
                <CopyButton text={copyable} showStatusIcon={false}>
                  复制
                </CopyButton>
                <RichCopyButton message={message} collapsible />
              </span>
            ) : (
              <>
                {copyable ? (
                  <CopyButton text={copyable} showStatusIcon={false}>
                    复制
                  </CopyButton>
                ) : null}
                {!isUser && !isSystem && !isToolOnly && !streaming && hasRichCopyContent ? (
                  <RichCopyButton message={message} />
                ) : null}
              </>
            )}
            {readable && speech ? (
              <button
                type="button"
                onClick={() => {
                  if (speechBusy) {
                    speech.onStop();
                  } else {
                    speech.onSpeak(message.id, readable);
                  }
                }}
                data-speech-state={speechStatus}
                aria-pressed={speechBusy}
                title={speechBusy ? "停止朗读" : "朗读回复"}
              >
                {speechStatus === "preparing" ? (
                  <LoadingIndicator size="xs" />
                ) : speechStatus === "speaking" ? (
                  <ChatMuteIcon aria-hidden="true" />
                ) : (
                  <ChatSpeakerIcon aria-hidden="true" />
                )}
                <span>{speechBusy ? "停止" : "朗读"}</span>
              </button>
            ) : null}
            {messageStats ? <MessageStatsFooter stats={messageStats} /> : null}
            {!isUser && actionPlan && actions && !editing ? (
              <span
                className={s.messageHoverActions}
                data-busy={actions.busyMessageId === message.id ? "true" : undefined}
              >
                {actionPlan.canRegenerate && actions.onRegenerate ? (
                  <button
                    type="button"
                    className={s.messageActionButton}
                    onClick={() => void actions.onRegenerate!(message, actionPlan)}
                    disabled={Boolean(actions.busyMessageId)}
                    title="重新生成回复"
                  >
                    <ImRefreshIcon size={12} aria-hidden="true" />
                    <span>重新生成</span>
                  </button>
                ) : null}
                {actionPlan.canFork && actions.onFork ? (
                  <button
                    type="button"
                    className={s.messageActionButton}
                    onClick={() => void actions.onFork!(message, messageIndex)}
                    disabled={Boolean(actions.busyMessageId)}
                    title="从此处创建新分叉对话"
                  >
                    <ChatForkIcon size={12} aria-hidden="true" />
                    <span>从此分叉</span>
                  </button>
                ) : null}
                {actionPlan.canRewind && actions.onRewind ? (
                  <button
                    type="button"
                    className={s.messageActionButton}
                    onClick={() => void actions.onRewind!(message, actionPlan)}
                    disabled={Boolean(actions.busyMessageId)}
                    title={
                      actionPlan.rewindKeepsCurrentTurn
                        ? "回溯到此条回复并移除后续轮次"
                        : "撤回最近一轮对话"
                    }
                  >
                    <ChatUndoIcon size={12} aria-hidden="true" />
                    <span>{actionPlan.rewindLabel}</span>
                  </button>
                ) : null}
              </span>
            ) : null}
            {speech?.error?.messageId === message.id ? (
              <span className={s.messageSpeechError}>{speech.error.message}</span>
            ) : null}
          </span>
        </div>
      </div>
    </div>
  );
});
