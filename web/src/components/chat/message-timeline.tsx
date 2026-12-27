import { memo, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, Ref } from "react";
import { useAtomValue } from "jotai";
import {
  AlertTriangle,
  ArrowDown,
  ChevronRight,
  GitFork,
  Info,
  Pencil,
  RefreshCw,
  RotateCcw,
  Undo2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { LoadingIndicator } from "@hermes/shared-ui";
import { assistantAvatarEffectiveAtom, assistantDisplayNameAtom, showReasoningAtom } from "@/stores/ui";
import type { AssistantMessageStats, ChatMessage, ChatToolItem } from "./chat-types";
import { FindBar } from "./find-bar";
import {
  applyFindMarks,
  clearFindMarks,
  scrollFindMarkToCenter,
  setActiveFindMark,
  stepFindIndex,
} from "@/lib/chat-find";
import {
  planTimelineMessageActions,
  type MessageActionCapabilities,
  type MessageActionPlan,
} from "@/lib/message-actions";
import { AssistantProfileCard } from "./assistant-profile-card";
import profileCard from "./assistant-profile-card.module.css";
import { AgentProfileCard } from "@/components/bots/agent-profile-card";
import { AssistantIdentityContext } from "./assistant-identity";
import { TeammateCard } from "@/components/bots/teammate-card";
import { parseTeammateIncoming, parseTeammateReply } from "@/lib/bots/teammate-messages";
import { CliDelegationCard, entryFromChatTool } from "./cli-delegation-card";
import { cliDelegationsByToolIdAtom } from "@/stores/cli-delegations";
import { MessageImage } from "./message-image";
import { MessageSkeleton } from "./message-skeleton";
import { MessageText } from "./message-text";
import { SkillInvocationMessage } from "./skill-invocation-message";
import { CopyButton } from "@/components/ui/copy-button";
import s from "./message-timeline.module.css";
import { useTimelineScroll } from "./use-timeline-scroll";
import { summarizeToolActivity } from "./tool-activity";
import { groupConsecutiveTools, groupElapsedMs } from "./group-tools";
import { truncateMiddle } from "@/lib/truncate-middle";
import type { SessionPromptNotice } from "@/stores/prompt-recovery";
import { useSpeechPlayback, type SpeechPlaybackControls } from "@/hooks/use-speech-playback";
import { isSkillInvocationText } from "@/lib/skill-invocation";
import { presentError } from "@/lib/error-presentation";
import {
  formatDurationMs,
  formatElapsedTimer,
  formatTokPerSec,
  formatTokens,
} from "@/lib/format";
import type { SessionUsageResult } from "@hermes/protocol";



function PromptActions({ notice }: { notice: SessionPromptNotice }) {
  const busy = notice.status === "checking" || notice.status === "retrying";
  const label = { unsent: "未发送", uncertain: "可能已发送", checking: "正在确认是否已发送…", retrying: "正在重新发送…" }[notice.status];
  return (
    <div className={s.promptActions}>
      <span role="status">{label}{notice.reason && !busy ? ` · ${notice.reason}` : ""}</span>
      {notice.status === "uncertain" && <button type="button" onClick={notice.check}>检查</button>}
      <button type="button" disabled={busy} onClick={notice.resend}>重新发送</button>
    </div>
  );
}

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
}

interface MessageTimelineProps {
  jumpRef?: Ref<() => void>;
  deliveryNotices?: SessionPromptNotice[];
  messages: ChatMessage[];
  loading?: boolean;
  statusMessage?: string;
  pendingApproval?: ReactNode;
  turnStartedAt?: number;
  sessionUsage?: SessionUsageResult | null;
  progressModel?: string;
  autoTts?: boolean;
  /** 最近一条错误下方的「重试」：重新发送这一轮的提问。 */
  onRetryError?: () => void;
  /** 会话内查找栏（⌘F / Ctrl+F）状态。 */
  findOpen?: boolean;
  findFocusNonce?: number;
  onCloseFind?: () => void;
  /** 单条消息操作（编辑重发 / 重新生成 / 从此分叉 / 回溯）。 */
  messageActions?: TimelineMessageActionsProps;
}

interface TurnAnchor {
  id: string;
  index: number;
  title: string;
}

const DAY_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  month: "long",
  day: "numeric",
  weekday: "long",
});

const TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
});

function formatDay(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  if (date.toDateString() === now.toDateString()) return "今天";
  if (date.toDateString() === yesterday.toDateString()) return "昨天";
  return DAY_FORMATTER.format(date);
}

function formatTime(timestamp: number): string {
  return TIME_FORMATTER.format(new Date(timestamp));
}

function turnAnchorTitle(message: ChatMessage, index: number): string {
  const preview = getCopyableText(message)?.replace(/\s+/g, " ").trim();
  return preview
    ? `第 ${index + 1} 轮：${truncateMiddle(preview, 34)}`
    : `第 ${index + 1} 轮`;
}

const PROGRESS_TRANSLATIONS: Record<string, string> = {
  analyzing: "分析中",
  brainstorming: "头脑风暴中",
  cogitating: "沉思中",
  computing: "计算中",
  contemplating: "推理中",
  deliberating: "思考中",
  decrypting: "解密中",
  forging: "锻造中",
  formulating: "构思中",
  "hammering plans": "敲定方案中",
  "jacking in": "接入中",
  mulling: "琢磨中",
  musing: "遐想中",
  plotting: "谋划中",
  pondering: "斟酌中",
  processing: "处理中",
  reasoning: "推理中",
  reflecting: "反思中",
  ruminating: "深思中",
  synthesizing: "综合分析中",
  uploading: "上传中",
};

function localizeProgressLabel(text?: string): string {
  if (!text) return "思考中";
  const normalized = text.replace(/\s+/g, " ").trim();
  const base = normalized.replace(/\.{2,}|…/g, "").trim();
  if (!base) return "思考中";
  for (const [en, zh] of Object.entries(PROGRESS_TRANSLATIONS)) {
    if (base.toLowerCase().endsWith(en)) {
      return base.slice(0, base.length - en.length) + zh;
    }
  }
  return normalized;
}

const LONG_THINKING_THRESHOLD_S = 120;

interface ProgressBlockProps {
  turnStartedAt?: number;
  sessionUsage?: SessionUsageResult | null;
  progressModel?: string;
  progressText?: string;
  /** 正文已经开始输出（最后一块是正文）：显示「回复中」而不是「思考中」。 */
  replying?: boolean;
}

function ProgressBlock({ turnStartedAt, sessionUsage, progressModel, progressText, replying }: ProgressBlockProps) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!turnStartedAt) return;
    setElapsed(Date.now() - turnStartedAt);
    const timer = window.setInterval(() => {
      setElapsed(Date.now() - turnStartedAt);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [turnStartedAt]);

  const label = replying ? "回复中" : localizeProgressLabel(progressText);
  const elapsedSeconds = Math.floor(elapsed / 1000);
  const showLongHint = elapsedSeconds >= LONG_THINKING_THRESHOLD_S;

  const tokenValue =
    typeof sessionUsage?.context_used === "number" &&
    Number.isFinite(sessionUsage.context_used) &&
    sessionUsage.context_used > 0
      ? sessionUsage.context_used
      : undefined;
  const model = progressModel || sessionUsage?.model;

  return (
    <div className={s.progressBlock} role="status" aria-live="polite">
      <span className={s.thinkingDot} />
      <span className={s.thinkingLabel}>
        {label}{showLongHint ? "（耗时较长）" : ""}
      </span>
      {(tokenValue || model) ? (
        <span className={s.thinkingMeta}>
          {tokenValue ? <span>{formatTokens(tokenValue)} tokens</span> : null}
          {tokenValue && model ? <span className={s.thinkingSep}>·</span> : null}
          {model ? <span className={s.thinkingModel}>{truncateMiddle(model, 24)}</span> : null}
        </span>
      ) : null}
      <span className={s.thinkingTimer}>{formatElapsedTimer(elapsed)}</span>
    </div>
  );
}

function ReasoningBlock({ text, streaming }: { text: string; streaming?: boolean }) {
  const [open, setOpen] = useState(false);

  return (
    <div className={s.reasoning}>
      <button
        type="button"
        className={s.disclosure}
        onClick={() => setOpen((value) => !value)}
        data-open={open}
      >
        <span className={s.chevron}>›</span>
        <span>{streaming ? "正在思考" : "推理过程"}</span>
      </button>
      {open ? <pre className={s.reasoningBody}>{text}</pre> : null}
    </div>
  );
}

function MoaReferenceBlock({
  label,
  text,
  index,
  count,
}: {
  label: string;
  text: string;
  index?: number;
  count?: number;
}) {
  const [open, setOpen] = useState(false);
  const position = index !== undefined && count !== undefined ? `（${index + 1}/${count}）` : "";

  return (
    <div className={s.reasoning}>
      <button
        type="button"
        className={s.disclosure}
        onClick={() => setOpen((value) => !value)}
        data-open={open}
      >
        <span className={s.chevron}>›</span>
        <span>{`参考模型 ${label}${position}`}</span>
      </button>
      {open ? <pre className={s.reasoningBody}>{text}</pre> : null}
    </div>
  );
}

// 系统通知超过此长度默认折叠——后台进程通知（notify_on_complete）会携带
// 完整命令与输出尾部（stream-json 委派动辄数 KB），对 agent 是必要输入，
// 对人只需首行摘要（"后台进程通知：proc_x completed normally (exit 0)"）。
const SYSTEM_NOTICE_COLLAPSE_THRESHOLD = 280;
const SYSTEM_NOTICE_SUMMARY_MAX = 160;

function formatNoticeLength(length: number): string {
  return length > 1000 ? `${(length / 1000).toFixed(1)}k 字符` : `${length} 字符`;
}

function SystemNoticeText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (text.length <= SYSTEM_NOTICE_COLLAPSE_THRESHOLD) {
    return <div className={s.systemNoticeText}>{text}</div>;
  }
  const firstLine = text.split("\n")[0] ?? text;
  const summary =
    firstLine.length > SYSTEM_NOTICE_SUMMARY_MAX
      ? `${firstLine.slice(0, SYSTEM_NOTICE_SUMMARY_MAX)}…`
      : firstLine;
  return (
    <>
      <div className={s.systemNoticeText}>{open ? text : summary}</div>
      <button
        type="button"
        className={s.systemNoticeToggle}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? "收起" : `展开全文（${formatNoticeLength(text.length)}）`}
      </button>
    </>
  );
}

function formatToolElapsed(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 100) return "<0.1s";
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;

  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function ToolCard({ tool }: { tool: ChatToolItem }) {
  const [open, setOpen] = useState(tool.status === "error");
  const [elapsed, setElapsed] = useState(() =>
    tool.status === "running" ? Math.max(0, Date.now() - tool.startedAt) : 0,
  );

  useEffect(() => {
    if (tool.status === "error") setOpen(true);
  }, [tool.status]);

  useEffect(() => {
    if (tool.status !== "running") return;
    setElapsed(Math.max(0, Date.now() - tool.startedAt));
    const timer = window.setInterval(() => {
      setElapsed(Date.now() - tool.startedAt);
    }, 500);
    return () => window.clearInterval(timer);
  }, [tool.startedAt, tool.status]);

  const elapsedLabel = formatToolElapsed(
    tool.status === "running"
      ? elapsed
      : tool.completedAt
        ? Math.max(0, tool.completedAt - tool.startedAt)
        : undefined,
  );
  const body = tool.error ?? tool.summary ?? tool.preview;
  const hasImages = Boolean(tool.images?.length);
  const hasBody = Boolean(body || tool.arguments || hasImages);

  return (
    <div className={s.toolCard} data-status={tool.status}>
      <button
        type="button"
        className={s.toolHeader}
        onClick={() => setOpen((value) => !value)}
        disabled={!hasBody}
        data-open={open}
      >
        <span className={s.toolStatusDot} data-status={tool.status} />
        <span className={s.toolName}>{tool.name}</span>
        {tool.context ? (
          <span className={s.toolContext} title={tool.context}>
            {truncateMiddle(tool.context)}
          </span>
        ) : null}
        {elapsedLabel ? <span className={s.toolElapsed}>{elapsedLabel}</span> : null}
      </button>
      {open && hasBody ? (
        <div className={s.toolBody}>
          {hasImages ? (
            <div className={s.toolImages}>
              {tool.images!.map((image, index) => (
                <MessageImage
                  key={`${image.url ?? image.name ?? image.alt ?? "image"}-${index}`}
                  image={image}
                />
              ))}
            </div>
          ) : null}
          {tool.arguments ? (
            <pre>{JSON.stringify(tool.arguments, null, 2)}</pre>
          ) : null}
          {body ? <pre data-error={tool.status === "error"}>{body}</pre> : null}
        </div>
      ) : null}
    </div>
  );
}

function ToolGroupCard({ tools }: { tools: ChatToolItem[] }) {
  const [open, setOpen] = useState(false);
  const head = tools[0];
  const elapsedLabel = formatToolElapsed(groupElapsedMs(tools));

  return (
    <div className={s.toolCard} data-status="done">
      <button
        type="button"
        className={s.toolHeader}
        onClick={() => setOpen((value) => !value)}
        data-open={open}
      >
        <span className={s.toolStatusDot} data-status="done" />
        <span className={s.toolName}>{head.name}</span>
        {head.context ? (
          <span className={s.toolContext} title={head.context}>
            {truncateMiddle(head.context)}
          </span>
        ) : null}
        <span className={s.toolBadge}>×{tools.length}</span>
        {elapsedLabel ? <span className={s.toolElapsed}>{elapsedLabel}</span> : null}
      </button>
      {open ? (
        <div className={s.toolGroupBody}>
          {tools.map((tool, index) => (
            <ToolCard key={`${tool.tool_id}-${index}`} tool={tool} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

const MAX_COLLAPSED_ERRORS = 3;

/** 折叠摘要里的一项：工具调用或中间推理，按出现顺序展开。 */
type ActivityEntry =
  | { kind: "tool"; tool: ChatToolItem }
  | { kind: "reasoning"; text: string; streaming: boolean };

function ActivityDetails({ entries }: { entries: ActivityEntry[] }) {
  const nodes: ReactNode[] = [];
  let run: ChatToolItem[] = [];
  const flush = (key: string) => {
    if (run.length === 0) return;
    groupConsecutiveTools(run).forEach((entry, index) => {
      nodes.push(
        entry.kind === "group" ? (
          <ToolGroupCard key={`${key}-${entry.key}`} tools={entry.tools} />
        ) : (
          <ToolCard key={`${key}-${entry.tool.tool_id}-${index}`} tool={entry.tool} />
        ),
      );
    });
    run = [];
  };
  entries.forEach((entry, index) => {
    if (entry.kind === "tool") {
      run.push(entry.tool);
      return;
    }
    flush(`tools-${index}`);
    nodes.push(
      <div key={`reasoning-${index}`} className={s.activityReasoning}>
        <pre className={s.reasoningBody}>{entry.text}</pre>
      </div>,
    );
  });
  flush("tools-last");
  return <div className={s.toolActivityDetails}>{nodes}</div>;
}

/**
 * 一段连续的「技术细节」（工具调用 + 中间推理）折叠成一行摘要，点开才看
 * 明细（对照 Claude Desktop）。默认只露出摘要；失败的工具即使折叠也逐条
 * 显示错误，不会被藏起来。需要用户确认的审批 / 补充信息卡片不在这里，
 * 由时间线底部单独渲染，始终可见。
 */
function ToolActivity({ entries }: { entries: ActivityEntry[] }) {
  const tools = useMemo(
    () => entries.flatMap((entry) => (entry.kind === "tool" ? [entry.tool] : [])),
    [entries],
  );
  const hasRunning = tools.some((tool) => tool.status === "running");
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!hasRunning) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 500);
    return () => window.clearInterval(timer);
  }, [hasRunning]);

  const summary = useMemo(() => summarizeToolActivity(tools, now), [now, tools]);
  const elapsedLabel = formatToolElapsed(summary.elapsedMs);
  const shownErrors = summary.errors.slice(0, MAX_COLLAPSED_ERRORS);
  const hiddenErrorCount = summary.errors.length - shownErrors.length;

  return (
    <div className={s.toolActivity} data-status={summary.status}>
      <button
        type="button"
        className={s.toolActivitySummary}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        data-open={open}
      >
        <ChevronRight
          className={s.toolActivityChevron}
          size={16}
          strokeWidth={2.25}
          aria-hidden="true"
        />
        <span className={s.toolStatusDot} data-status={summary.status} />
        <span className={s.toolActivityLabel}>{summary.label}</span>
        {summary.meta ? <span className={s.toolActivityMeta}>{summary.meta}</span> : null}
        {elapsedLabel ? <span className={s.toolElapsed}>{elapsedLabel}</span> : null}
      </button>
      {!open && shownErrors.length ? (
        <div className={s.toolActivityErrors} role="alert">
          {shownErrors.map((item, index) => (
            <div key={index} className={s.toolActivityError}>
              <span className={s.toolActivityErrorName}>{item.name}</span>
              {item.error}
            </div>
          ))}
          {hiddenErrorCount > 0 ? (
            <div className={s.toolActivityError}>{`另有 ${hiddenErrorCount} 个失败，展开查看`}</div>
          ) : null}
        </div>
      ) : null}
      {open ? <ActivityDetails entries={entries} /> : null}
    </div>
  );
}

function ToolChain({ tools }: { tools: ChatToolItem[] }) {
  const entries = useMemo<ActivityEntry[]>(
    () => tools.map((tool) => ({ kind: "tool", tool })),
    [tools],
  );
  if (tools.length === 0) return null;
  return (
    <div className={s.toolChain}>
      <ToolActivity entries={entries} />
    </div>
  );
}

function SteerBubble({ text }: { text: string }) {
  return (
    <div className={s.steerBubble} data-role="user">
      <div className={s.steerLabel}>回复途中补充</div>
      <MessageText text={text} />
    </div>
  );
}

interface MessageBlocksProps {
  message: ChatMessage;
  streaming: boolean;
  turnStartedAt?: number;
  sessionUsage?: SessionUsageResult | null;
  progressModel?: string;
}

function MessageBlocks({ message, streaming, turnStartedAt, sessionUsage, progressModel }: MessageBlocksProps) {
  const showReasoning = useAtomValue(showReasoningAtom);
  const cliDelegations = useAtomValue(cliDelegationsByToolIdAtom);
  const blocks = message.blocks ?? [];
  const items: ReactNode[] = [];
  // 一段连续的工具调用 + 中间推理。正文、图片、委派卡、中途补充都会切断它。
  let pending: ActivityEntry[] = [];

  const flushActivity = (key: string) => {
    if (pending.length === 0) return;
    const segment = pending;
    pending = [];
    if (segment.some((entry) => entry.kind === "tool")) {
      items.push(
        <div key={key} className={s.toolChain}>
          <ToolActivity entries={segment} />
        </div>,
      );
      return;
    }
    // 只有推理、没有工具：保持原来的「推理过程」折叠块。
    segment.forEach((entry, offset) => {
      if (entry.kind !== "reasoning") return;
      items.push(
        <ReasoningBlock key={`${key}-reasoning-${offset}`} text={entry.text} streaming={entry.streaming} />,
      );
    });
  };

  blocks.forEach((block, index) => {
    if (block.type === "tool") {
      // CLI 委派（Claude Code / Codex）升级为品牌化卡片：live store 命中
      // 优先（P-047 事件或旧内核回退），历史重载走渲染时按需重建。委派卡
      // 不进折叠摘要——它是多 Agent 协作的一等公民，不该被折叠进
      // "运行了 N 个工具"。
      const delegation = cliDelegations.get(block.tool.tool_id) ?? entryFromChatTool(block.tool);
      if (delegation) {
        flushActivity(`tools-${index}`);
        items.push(<CliDelegationCard key={`cli-delegation-${index}`} entry={delegation} />);
        return;
      }
      pending.push({ kind: "tool", tool: block.tool });
      return;
    }

    if (block.type === "progress") {
      return;
    }

    if (block.type === "reasoning") {
      if (showReasoning) {
        pending.push({
          kind: "reasoning",
          text: block.text,
          streaming: streaming && index === blocks.length - 1,
        });
      }
      return;
    }

    flushActivity(`tools-${index}`);

    if (block.type === "text") {
      items.push(
        <div key={`text-${index}`} className={s.turnText}>
          <MessageText text={block.text} streaming={streaming && index === blocks.length - 1} />
        </div>,
      );
      return;
    }

    if (block.type === "steer") {
      items.push(<SteerBubble key={`steer-${index}`} text={block.text} />);
      return;
    }

    if (block.type === "image") {
      items.push(
        <div key={`image-${index}`} className={s.imageBlock}>
          <MessageImage image={block.image} />
        </div>,
      );
      return;
    }

    if (block.type === "moa_reference") {
      // MoA 参考模型输出块——不受 showReasoning 门控：它是委员会成员的
      // 实际回答（MoA 的核心卖点），不是模型的内心独白；默认折叠不扰。
      items.push(
        <MoaReferenceBlock
          key={`moa-ref-${index}`}
          label={block.label}
          text={block.text}
          index={block.index}
          count={block.count}
        />,
      );
    }
  });

  flushActivity("tools-last");

  if (streaming) {
    const progressPart = blocks?.find((b) => b.type === "progress");
    const lastContent = blocks?.filter((b) => b.type !== "progress").at(-1);
    items.push(
      <ProgressBlock
        key="tail-progress"
        turnStartedAt={turnStartedAt}
        sessionUsage={sessionUsage}
        progressModel={progressModel}
        progressText={progressPart?.type === "progress" ? progressPart.text : undefined}
        replying={lastContent?.type === "text" && Boolean(lastContent.text.trim())}
      />,
    );
  }

  return <>{items}</>;
}

function getCopyableText(message: ChatMessage): string | undefined {
  if (message.blocks?.length) {
    const text = message.blocks
      .filter((block) => block.type === "text" || block.type === "reasoning")
      .map((block) => block.text)
      .join("\n\n")
      .trim();
    return text || undefined;
  }
  return message.text || message.reasoning;
}

function getReadableText(message: ChatMessage): string | undefined {
  if (message.blocks?.length) {
    const text = message.blocks
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n\n")
      .trim();
    return text || undefined;
  }
  return message.text?.trim() || undefined;
}

const FINISH_REASON_LABEL: Record<string, string> = {
  stop: "正常",
  end_turn: "正常",
  length: "达到长度上限",
  tool_use: "调用工具",
  tool_calls: "调用工具",
  error: "出错",
  interrupted: "已中断",
  content_filter: "被内容审核拦截",
};

function finishReasonRisk(reason: string | undefined): "warn" | "err" | undefined {
  if (!reason) return undefined;
  if (reason === "length" || reason === "content_filter") return "warn";
  if (reason === "error") return "err";
  return undefined;
}

function sessionUsageFallbackStats(
  message: ChatMessage,
  sessionUsage: SessionUsageResult | null | undefined,
): AssistantMessageStats | undefined {
  if (message.role !== "assistant" || message.status === "streaming" || message.status === "error") return undefined;
  if (!sessionUsage) return undefined;

  const stats: AssistantMessageStats = {};
  const tokensInput = sessionUsage.input ?? sessionUsage.prompt;
  const tokensOutput = sessionUsage.output ?? sessionUsage.completion;
  const tokensTotal = sessionUsage.total ?? (
    typeof tokensInput === "number" || typeof tokensOutput === "number"
      ? (tokensInput ?? 0) + (tokensOutput ?? 0)
      : undefined
  );

  if (typeof tokensInput === "number") stats.tokensInput = tokensInput;
  if (typeof tokensOutput === "number") stats.tokensOutput = tokensOutput;
  if (typeof tokensTotal === "number") stats.tokensTotal = tokensTotal;
  if (typeof sessionUsage.cache_read === "number") stats.cacheRead = sessionUsage.cache_read;
  if (typeof sessionUsage.cache_write === "number") stats.cacheWrite = sessionUsage.cache_write;
  if (typeof sessionUsage.calls === "number") stats.apiCalls = sessionUsage.calls;
  if (typeof sessionUsage.model === "string" && sessionUsage.model) stats.model = sessionUsage.model;

  const costStatus = typeof sessionUsage.cost_status === "string"
    ? sessionUsage.cost_status.toLowerCase()
    : undefined;
  if (
    typeof sessionUsage.cost_usd === "number" &&
    Number.isFinite(sessionUsage.cost_usd) &&
    costStatus !== "stale_pricing" &&
    costStatus !== "unknown"
  ) {
    stats.costUsd = sessionUsage.cost_usd;
  }

  return Object.keys(stats).length > 0 ? stats : undefined;
}

function MessageStatsFooter({ stats }: { stats: AssistantMessageStats }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (event: MouseEvent) => {
      if (!wrapRef.current) return;
      if (wrapRef.current.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const inlineParts: string[] = [];
  if (stats.ttftMs !== undefined) inlineParts.push(`TTFT ${formatDurationMs(stats.ttftMs)}`);
  if (stats.durationMs !== undefined) inlineParts.push(formatDurationMs(stats.durationMs));
  if (stats.tokensTotal !== undefined) inlineParts.push(formatTokens(stats.tokensTotal));
  if (stats.tokPerSec !== undefined) inlineParts.push(`${formatTokPerSec(stats.tokPerSec)} tok/s`);

  if (inlineParts.length === 0) return null;

  const risk = finishReasonRisk(stats.finishReason);
  // P2-2：TTFT / 耗时 / tokens / tok/s 默认不铺在每条回复下面，收进「统计」
  // 弹层；只有回复被截断等需要注意的情况才直接露出来。
  const inline = risk !== undefined;

  return (
    <span ref={wrapRef} className={s.messageStats} data-risk={risk}>
      {inline ? (
        <span className={s.messageStatsInline}>
          {inlineParts.map((part, idx) => (
            <span key={idx}>{part}</span>
          ))}
        </span>
      ) : null}
      <button
        type="button"
        className={s.messageStatsToggle}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label="查看详细统计"
        title="详细统计"
      >
        <Info size={12} strokeWidth={2} aria-hidden="true" />
      </button>
      {open ? (
        <div className={s.messageStatsPopover} role="dialog">
          <dl>
            {stats.ttftMs !== undefined ? (
              <>
                <dt>首字</dt>
                <dd>{formatDurationMs(stats.ttftMs)}</dd>
              </>
            ) : null}
            {stats.durationMs !== undefined ? (
              <>
                <dt>耗时</dt>
                <dd>{formatDurationMs(stats.durationMs)}</dd>
              </>
            ) : null}
            {stats.tokPerSec !== undefined ? (
              <>
                <dt>速度</dt>
                <dd>{formatTokPerSec(stats.tokPerSec)} tok/s</dd>
              </>
            ) : null}
            {stats.model ? (
              <>
                <dt>模型</dt>
                <dd className={s.messageStatsModel}>{stats.model}</dd>
              </>
            ) : null}
            {stats.tokensInput !== undefined ? (
              <>
                <dt>输入</dt>
                <dd>{formatTokens(stats.tokensInput)}</dd>
              </>
            ) : null}
            {stats.tokensOutput !== undefined ? (
              <>
                <dt>输出</dt>
                <dd>{formatTokens(stats.tokensOutput)}</dd>
              </>
            ) : null}
            {stats.cacheRead !== undefined || stats.cacheWrite !== undefined ? (
              <>
                <dt>缓存</dt>
                <dd>
                  读 {formatTokens(stats.cacheRead)} / 写 {formatTokens(stats.cacheWrite)}
                </dd>
              </>
            ) : null}
            {stats.apiCalls !== undefined ? (
              <>
                <dt>API</dt>
                <dd>{stats.apiCalls} 次调用</dd>
              </>
            ) : null}
            {stats.finishReason ? (
              <>
                <dt>结束</dt>
                <dd data-risk={risk}>
                  {FINISH_REASON_LABEL[stats.finishReason] ?? stats.finishReason}
                </dd>
              </>
            ) : null}
          </dl>
        </div>
      ) : null}
    </span>
  );
}

interface MessageBubbleProps {
  message: ChatMessage;
  messageIndex: number;
  turnStartedAt?: number;
  sessionUsage?: SessionUsageResult | null;
  progressModel?: string;
  speech?: SpeechPlaybackControls;
  onRetry?: () => void;
  actionPlan?: MessageActionPlan;
  actions?: TimelineMessageActionsProps;
  editing?: boolean;
  onStartEdit?: (messageId: string) => void;
  onCancelEdit?: (messageId: string) => void;
}

function ErrorNotice({ text, onRetry }: { text: string; onRetry?: () => void }) {
  const shown = presentError(text);
  return (
    <>
      <div className={s.systemNoticeTitle}>{shown.title}</div>
      <div className={s.systemNoticeText}>{shown.hint}</div>
      {shown.detail && shown.detail !== shown.title ? (
        <details className={s.errorDetail}>
          <summary>详情</summary>
          <pre>{shown.detail}</pre>
        </details>
      ) : null}
      {onRetry && shown.retryable ? (
        <div className={s.errorActions}>
          <button type="button" onClick={onRetry}>
            <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
            重试
          </button>
        </div>
      ) : null}
    </>
  );
}

function InlineUserEditBox({
  initialText,
  disabled,
  onSave,
  onCancel,
}: {
  initialText: string;
  disabled: boolean;
  onSave: (nextText: string, keepOriginal: boolean) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initialText);
  const [keepOriginal, setKeepOriginal] = useState(false);
  const imeComposingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const canSubmit = draft.trim().length > 0 && !disabled;

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (imeComposingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && canSubmit) {
      event.preventDefault();
      void onSave(draft.trim(), keepOriginal);
    }
  };

  return (
    <div className={s.inlineEditBox} data-find-ignore="true">
      <textarea
        ref={textareaRef}
        className={s.inlineEditTextarea}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => { imeComposingRef.current = true; }}
        onCompositionEnd={() => { imeComposingRef.current = false; }}
        disabled={disabled}
        aria-label="编辑消息内容"
      />
      <div className={s.inlineEditFooter}>
        <label className={s.inlineEditOption}>
          <input
            type="checkbox"
            checked={keepOriginal}
            onChange={(event) => setKeepOriginal(event.target.checked)}
            disabled={disabled}
          />
          <span>保留原对话为新分叉</span>
        </label>
        <div className={s.inlineEditButtons}>
          <button
            type="button"
            className={s.inlineEditCancel}
            onClick={onCancel}
            disabled={disabled}
          >
            取消
          </button>
          <button
            type="button"
            className={s.inlineEditSubmit}
            onClick={() => void onSave(draft.trim(), keepOriginal)}
            disabled={!canSubmit}
          >
            {disabled ? "发送中…" : "保存并重发"}
          </button>
        </div>
      </div>
    </div>
  );
}

const MessageBubble = memo(function MessageBubble({
  message,
  messageIndex,
  turnStartedAt,
  sessionUsage,
  progressModel,
  speech,
  onRetry,
  actionPlan,
  actions,
  editing = false,
  onStartEdit,
  onCancelEdit,
}: MessageBubbleProps) {
  const showReasoning = useAtomValue(showReasoningAtom);
  const identity = useContext(AssistantIdentityContext);
  const globalDisplayName = useAtomValue(assistantDisplayNameAtom);
  const globalAvatarDataUrl = useAtomValue(assistantAvatarEffectiveAtom);
  const assistantDisplayName = identity?.name ?? globalDisplayName;
  const assistantAvatarDataUrl = identity?.avatarUrl ?? globalAvatarDataUrl;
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
  const copyable = getCopyableText(message);
  const readable = !isUser && !isSystem && !isToolOnly && !streaming && message.status !== "error"
    ? getReadableText(message)
    : undefined;
  const speechStatus = speech?.state.messageId === message.id ? speech.state.status : "idle";
  const speechBusy = speechStatus === "preparing" || speechStatus === "speaking";
  const hasBlocks = !isUser && Boolean(message.blocks?.length);
  const hasSkillInvocation = isSkillInvocationText(message.text);
  const messageStats = message.stats ?? sessionUsageFallbackStats(message, sessionUsage);
  const avatarTrigger = (
    <button
      type="button"
      className={s.avatarButton}
      title={`查看 ${assistantDisplayName} 资料`}
      aria-label={`查看 ${assistantDisplayName} 资料`}
    >
      <img className={s.rowAvatar} src={assistantAvatarDataUrl} alt="" />
    </button>
  );

  if (teammate) {
    return (
      <div className={s.messageRow} data-role="teammate" data-teammate={teammate.kind}>
        <TeammateCard message={teammate} />
      </div>
    );
  }

  if (hasSkillInvocation) {
    return (
      <div className={s.messageRow} data-role="system" data-system-kind="skill-invocation">
        <div
          className={s.systemNotice}
          data-kind="skill-invocation"
          role="status"
        >
          <Info
            className={s.systemNoticeIcon}
            size={16}
            strokeWidth={1.75}
            aria-hidden="true"
          />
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
      <div className={s.messageRow} data-role="assistant">
        {/* 与带头像的行保持左缘对齐的占位列。 */}
        <div className={s.avatarCol} aria-hidden />
        <div className={s.messageContent}>
          <ToolChain tools={message.tools ?? []} />
        </div>
      </div>
    );
  }

  if (isSystem) {
    const text = message.text || message.reasoning || "";
    return (
      <div className={s.messageRow} data-role="system">
        <div
          className={s.systemNotice}
          data-error={message.error ? "true" : undefined}
          role={message.error ? "alert" : "status"}
        >
          <AlertTriangle
            className={s.systemNoticeIcon}
            size={16}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <div className={s.systemNoticeBody}>
            {message.error ? (
              <ErrorNotice text={text} onRetry={onRetry} />
            ) : (
              <SystemNoticeText text={text} />
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={s.messageRow} data-role={isUser ? "user" : "assistant"}>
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
              avatar={<img className={profileCard.bigAvatar} src={assistantAvatarDataUrl} alt={`${assistantDisplayName} 头像`} />}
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
          </div>
        ) : null}
        <div
          className={s.bubble}
          data-role={isUser ? "user" : "assistant"}
          data-find-searchable={editing ? undefined : "true"}
          data-streaming={streaming ? "true" : undefined}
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
            <MessageBlocks
              message={message}
              streaming={streaming}
              turnStartedAt={turnStartedAt}
              sessionUsage={sessionUsage}
              progressModel={progressModel}
            />
          ) : (
            <>
              {message.text ? <MessageText text={message.text} streaming={streaming} /> : null}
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
                <ReasoningBlock text={message.reasoning} streaming={streaming && !message.text} />
              ) : null}
              {message.tools?.length ? <ToolChain tools={message.tools} /> : null}
              {streaming ? <ProgressBlock progressModel={progressModel} /> : null}
            </>
          )}
        </div>
        <div className={s.messageActions} data-find-ignore="true">
          <span className={s.messageActionsControls}>
            <span>{formatTime(message.createdAt)}</span>
            {copyable ? (
              <CopyButton text={copyable} showStatusIcon={false}>
                复制
              </CopyButton>
            ) : null}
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
                  <VolumeX aria-hidden="true" />
                ) : (
                  <Volume2 aria-hidden="true" />
                )}
                <span>{speechBusy ? "停止" : "朗读"}</span>
              </button>
            ) : null}
            {actionPlan && actions && !editing ? (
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
                    <Pencil size={12} aria-hidden="true" />
                    <span>编辑重发</span>
                  </button>
                ) : null}
                {actionPlan.canRegenerate && actions.onRegenerate ? (
                  <button
                    type="button"
                    className={s.messageActionButton}
                    onClick={() => void actions.onRegenerate!(message, actionPlan)}
                    disabled={Boolean(actions.busyMessageId)}
                    title="重新生成回复"
                  >
                    <RefreshCw size={12} aria-hidden="true" />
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
                    <GitFork size={12} aria-hidden="true" />
                    <span>从此分叉</span>
                  </button>
                ) : null}
                {actionPlan.canRewind && actions.onRewind ? (
                  <button
                    type="button"
                    className={s.messageActionButton}
                    onClick={() => void actions.onRewind!(message, actionPlan)}
                    disabled={Boolean(actions.busyMessageId)}
                    title={actionPlan.rewindKeepsCurrentTurn ? "回溯到此条回复并移除后续轮次" : "撤回最近一轮对话"}
                  >
                    <Undo2 size={12} aria-hidden="true" />
                    <span>{actionPlan.rewindLabel}</span>
                  </button>
                ) : null}
              </span>
            ) : null}
            {speech?.error?.messageId === message.id ? (
              <span className={s.messageSpeechError}>{speech.error.message}</span>
            ) : null}
          </span>
          {messageStats ? <MessageStatsFooter stats={messageStats} /> : null}
        </div>
      </div>
    </div>
  );
});

export function MessageTimeline({
  jumpRef,
  messages,
  deliveryNotices,
  loading = false,
  statusMessage,
  pendingApproval,
  turnStartedAt,
  sessionUsage,
  progressModel,
  autoTts = false,
  onRetryError,
  findOpen = false,
  findFocusNonce = 0,
  onCloseFind,
  messageActions,
}: MessageTimelineProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const turnAnchorRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const autoTtsSeenRef = useRef<Set<string>>(new Set());
  const autoTtsSessionKeyRef = useRef<string | undefined>(undefined);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [findQuery, setFindQuery] = useState("");
  const [findActiveIndex, setFindActiveIndex] = useState(0);
  const [findMatchCount, setFindMatchCount] = useState(0);
  const findMarksRef = useRef<HTMLElement[]>([]);
  const { controls: speechControls, play: playSpeech } = useSpeechPlayback();
  const visibleMessages = useMemo(
    () =>
      messages.filter(
        (message) =>
          message.text ||
          message.reasoning ||
          message.images?.length ||
          message.tools?.length ||
          message.blocks?.length,
      ),
    [messages],
  );
  const turnAnchors = useMemo<TurnAnchor[]>(() => {
    const anchors: TurnAnchor[] = [];
    for (const message of visibleMessages) {
      if (message.role !== "user" || isSkillInvocationText(message.text)) continue;
      const index = anchors.length;
      anchors.push({
        id: message.id,
        index,
        title: turnAnchorTitle(message, index),
      });
    }
    return anchors;
  }, [visibleMessages]);
  const showTurnRail = turnAnchors.length > 1;
  const actionPlans = useMemo(
    () =>
      messageActions
        ? planTimelineMessageActions(visibleMessages, messageActions.capabilities, {
            busy: messageActions.busy,
            isBotChat: messageActions.isBotChat,
          })
        : null,
    [messageActions, visibleMessages],
  );

  useEffect(() => {
    if (messageActions?.busy) setEditingMessageId(null);
  }, [messageActions?.busy]);

  const { mode, current: scrollMode, navigationTarget, jumpToLatest, scrollToPosition, onScroll, onWheel } =
    useTimelineScroll(containerRef, messagesRef, messages.at(-1));

  const lastTurnId = turnAnchors.at(-1)?.id ?? null;
  const showLatestTurn = useCallback(() => {
    jumpToLatest();
    setActiveTurnId(lastTurnId);
  }, [jumpToLatest, lastTurnId]);

  useImperativeHandle(jumpRef, () => showLatestTurn, [showLatestTurn]);

  useEffect(() => {
    const completed = messages.filter((message) =>
      message.role === "assistant" &&
      message.status === "complete" &&
      Boolean(getReadableText(message)),
    );
    const sessionKey = messages[0]?.id;
    if (autoTtsSessionKeyRef.current !== sessionKey) {
      autoTtsSessionKeyRef.current = sessionKey;
      autoTtsSeenRef.current = new Set(completed.map((message) => message.id));
      return;
    }

    const fresh = completed.filter((message) => !autoTtsSeenRef.current.has(message.id));
    for (const message of completed) autoTtsSeenRef.current.add(message.id);
    if (!autoTts || fresh.length === 0) return;

    const target = fresh[fresh.length - 1];
    const text = target ? getReadableText(target) : undefined;
    if (target && text) void playSpeech(target.id, text);
  }, [autoTts, messages, playSpeech]);


  const setTurnAnchorNode = useCallback((id: string, node: HTMLDivElement | null) => {
    if (node) {
      turnAnchorRefs.current.set(id, node);
    } else {
      turnAnchorRefs.current.delete(id);
    }
  }, []);

  const updateActiveTurnFromScroll = useCallback(() => {
    const container = containerRef.current;
    if (!container || turnAnchors.length < 2) return;

    const containerRect = container.getBoundingClientRect();
    const thresholdY = containerRect.top + Math.min(container.clientHeight * 0.35, 180);
    let currentId = turnAnchors[0]?.id ?? null;

    for (const turn of turnAnchors) {
      const node = turnAnchorRefs.current.get(turn.id);
      if (!node) continue;
      if (node.getBoundingClientRect().top <= thresholdY) {
        currentId = turn.id;
      } else {
        break;
      }
    }

    if (currentId) {
      setActiveTurnId((previous) => previous === currentId ? previous : currentId);
    }
  }, [turnAnchors]);

  const scrollTurnRafRef = useRef<number | null>(null);
  const scheduleUpdateActiveTurnFromScroll = useCallback(() => {
    if (scrollTurnRafRef.current !== null) return;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      updateActiveTurnFromScroll();
      return;
    }
    scrollTurnRafRef.current = window.requestAnimationFrame(() => {
      scrollTurnRafRef.current = null;
      updateActiveTurnFromScroll();
    });
  }, [updateActiveTurnFromScroll]);

  useEffect(() => () => {
    if (scrollTurnRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(scrollTurnRafRef.current);
      scrollTurnRafRef.current = null;
    }
  }, []);

  const scrollToTurn = useCallback((id: string, behavior: ScrollBehavior = "smooth") => {
    const container = containerRef.current;
    const node = turnAnchorRefs.current.get(id);
    if (!container || !node) return;

    const containerRect = container.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    const top = container.scrollTop + nodeRect.top - containerRect.top - 12;
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const targetTop = Math.min(Math.max(0, top), maxTop);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scrollToPosition(targetTop, reducedMotion ? "instant" : behavior, false);
    setActiveTurnId(id);
  }, [scrollToPosition]);

  useEffect(() => {
    const knownIds = new Set(turnAnchors.map((turn) => turn.id));
    for (const id of Array.from(turnAnchorRefs.current.keys())) {
      if (!knownIds.has(id)) turnAnchorRefs.current.delete(id);
    }
  }, [turnAnchors]);

  useEffect(() => {
    if (turnAnchors.length < 2) {
      setActiveTurnId((previous) => previous === null ? previous : null);
      return;
    }

    const hasActive = activeTurnId != null && turnAnchors.some((turn) => turn.id === activeTurnId);
    if (hasActive && scrollMode.current !== "following") return;

    const lastId = turnAnchors[turnAnchors.length - 1]?.id ?? null;
    setActiveTurnId((previous) => previous === lastId ? previous : lastId);
  }, [activeTurnId, scrollMode, turnAnchors]);

  // 会话内查找：仅在查找栏打开时计算签名与高亮，关闭时跳过 DOM 扫描。
  const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
  const searchableSignature = useMemo(
    () =>
      findOpen && findQuery.trim()
        ? visibleMessages
            .map((message) => `${message.id}:${message.status ?? ""}:${message.text?.length ?? 0}:${message.blocks?.length ?? 0}`)
            .join("|")
        : "",
    [findOpen, findQuery, visibleMessages],
  );

  useIsomorphicLayoutEffect(() => {
    const root = messagesRef.current;
    if (!findOpen || !findQuery.trim()) {
      if (findMarksRef.current.length > 0) {
        clearFindMarks(root);
        findMarksRef.current = [];
      }
      setFindMatchCount((prev) => (prev === 0 ? prev : 0));
      setFindActiveIndex((prev) => (prev === 0 ? prev : 0));
      return;
    }

    const marks = applyFindMarks(root, findQuery, s.findMatch);
    findMarksRef.current = marks;
    setFindMatchCount(marks.length);
    setFindActiveIndex((previous) => {
      if (marks.length === 0) return 0;
      return previous >= marks.length ? 0 : previous;
    });

    return () => {
      clearFindMarks(root);
      findMarksRef.current = [];
    };
  }, [findOpen, findQuery, searchableSignature]);

  useEffect(() => {
    if (!findOpen || findMatchCount === 0) return;
    const clamped = Math.min(Math.max(findActiveIndex, 0), findMatchCount - 1);
    const activeMark = setActiveFindMark(findMarksRef.current, clamped);
    scrollFindMarkToCenter(activeMark, containerRef.current, scrollToPosition);
  }, [findActiveIndex, findMatchCount, findOpen, findQuery, scrollToPosition]);

  const handleFindQueryChange = useCallback((next: string) => {
    setFindQuery(next);
    setFindActiveIndex(0);
  }, []);

  const handleFindNext = useCallback(() => {
    setFindActiveIndex((current) => stepFindIndex(current, findMatchCount, "next"));
  }, [findMatchCount]);

  const handleFindPrevious = useCallback(() => {
    setFindActiveIndex((current) => stepFindIndex(current, findMatchCount, "previous"));
  }, [findMatchCount]);

  const handleCloseFind = useCallback(() => {
    clearFindMarks(messagesRef.current);
    findMarksRef.current = [];
    setFindMatchCount(0);
    onCloseFind?.();
  }, [onCloseFind]);

  const handleStartEdit = useCallback((messageId: string) => {
    setEditingMessageId(messageId);
  }, []);

  const handleCancelEdit = useCallback((messageId: string) => {
    setEditingMessageId((current) => (current === messageId ? null : current));
  }, []);

  return (
    <div className={s.timelineFrame}>
      <FindBar
        open={findOpen}
        query={findQuery}
        activeIndex={findActiveIndex}
        totalMatches={findMatchCount}
        focusNonce={findFocusNonce}
        onQueryChange={handleFindQueryChange}
        onNext={handleFindNext}
        onPrevious={handleFindPrevious}
        onClose={handleCloseFind}
      />
      <div
        ref={containerRef}
        className={s.scroll}
        onWheel={onWheel}
        onScroll={() => { onScroll(); scheduleUpdateActiveTurnFromScroll(); }}
        onPointerDownCapture={() => { navigationTarget.current = null; }}
        onKeyDownCapture={event => {
          navigationTarget.current = null;
          if (event.target !== event.currentTarget || event.key !== "End" ||
              event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          showLatestTurn();
        }}
        tabIndex={-1}
        role="log"
        aria-live="polite"
      >
        {showTurnRail ? (
          <div className={s.turnRailWrap}>
            <nav className={s.turnRail} aria-label="对话轮次定位">
              {turnAnchors.map((turn) => {
                const active = turn.id === activeTurnId;
                return (
                  <button
                    key={turn.id}
                    type="button"
                    className={s.turnDot}
                    data-active={active ? "true" : undefined}
                    aria-current={active ? "step" : undefined}
                    aria-label={`定位到第 ${turn.index + 1} 轮对话`}
                    title={turn.title}
                    onClick={() => scrollToTurn(turn.id)}
                  />
                );
              })}
            </nav>
          </div>
        ) : null}
        <div ref={messagesRef} className={s.messages}>
          {loading ? <MessageSkeleton /> : null}
          {!loading && visibleMessages.length === 0 && !statusMessage && !pendingApproval ? (
            <div className={s.empty}>
              <div className={s.emptyTitle}>还没有消息</div>
              <div className={s.emptySub}>发一条消息，继续这个对话。</div>
            </div>
          ) : null}

          {visibleMessages.map((message, index) => {
            const previous = visibleMessages[index - 1];
            const showDate = !previous || formatDay(previous.createdAt) !== formatDay(message.createdAt);
            const isLast = index === visibleMessages.length - 1;
            // 只有最后一条错误给「重试」：更早的错误之后已经有新的回合了。
            const retry = isLast && message.role === "system" && message.error ? onRetryError : undefined;
            const isUserTurn = message.role === "user" && !isSkillInvocationText(message.text);
            return (
              <div
                key={message.id}
                ref={isUserTurn ? (node) => setTurnAnchorNode(message.id, node) : undefined}
                data-turn-anchor={isUserTurn ? "true" : undefined}
              >
                {showDate ? <div className={s.dateSeparator}>{formatDay(message.createdAt)}</div> : null}
                <MessageBubble
                  message={message}
                  messageIndex={index}
                  turnStartedAt={isLast ? turnStartedAt : undefined}
                  sessionUsage={isLast ? sessionUsage : undefined}
                  progressModel={isLast ? progressModel : undefined}
                  speech={speechControls}
                  onRetry={retry}
                  actionPlan={actionPlans?.get(message.id)}
                  actions={messageActions}
                  editing={editingMessageId === message.id}
                  onStartEdit={handleStartEdit}
                  onCancelEdit={handleCancelEdit}
                />
                {deliveryNotices?.filter((notice) => notice.messageId === message.id).map((notice) => (
                  <PromptActions key={notice.messageId} notice={notice} />
                ))}
              </div>
            );
          })}

          {deliveryNotices?.filter((notice) => !visibleMessages.some((message) => message.id === notice.messageId)).map((notice) => (
            <div key={notice.messageId}><span>{notice.text}</span><PromptActions notice={notice} /></div>
          ))}
          {statusMessage ? <div className={s.statusMessage}>{statusMessage}</div> : null}
          {pendingApproval}
        </div>
      </div>
      {mode !== "following" && (
        <button type="button" className={s.jumpToLatest} onClick={() => { showLatestTurn(); containerRef.current?.focus({ preventScroll: true }); }}>
          <ArrowDown size={16} aria-hidden="true" />
          {mode === "unread" ? "有新消息 · 回到底部" : "回到底部"}
        </button>
      )}
    </div>
  );
}
