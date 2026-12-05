import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { useAtomValue } from "jotai";
import { AlertTriangle, ArrowDown, ChevronRight, GitBranch, Info, ListTree, MoreHorizontal, Pencil, RefreshCw, RotateCcw, Undo2, Volume2, VolumeX } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { LoadingIndicator, Popover } from "@hermes/shared-ui";
import { assistantAvatarEffectiveAtom, assistantDisplayNameAtom, showReasoningAtom } from "@/stores/ui";
import type { ChatMessage, ChatToolItem } from "./chat-types";
import { AssistantProfileCard } from "./assistant-profile-card";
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
import { sanitizeTextForSpeech, speakText, voiceErrorMessage } from "@/lib/voice";
import { isSkillInvocationText } from "@/lib/skill-invocation";
import { presentError } from "@/lib/error-presentation";
import { TurnSummaryLink } from "./activity-slot";
import { formatElapsedTimer } from "@/lib/format";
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
  /**
   * 执行历史面板模式（规格 §7）：聊天只放对话。工具、推理和边干边说的叙述都
   * 收进右侧面板；回复进行中底部只显示 `line` 一行，回合结束后最终回复下面
   * 显示一行摘要，点开面板。
   */
  activity?: TimelineActivity;
  /**
   * P2-6 对话操作（悬停在消息上出现）。回复进行中由调用方传 undefined，操作全部隐藏。
   * 只有已经落库（有 rowId）的消息才显示操作。
   */
  messageActions?: MessageActionHandlers;
}

export interface MessageActionHandlers {
  /** 用户消息：就地编辑后重新发送。 */
  onEdit?: (message: ChatMessage, text: string) => void;
  /** 最后一条回复：丢掉这一轮，用同一条提问重新生成。 */
  onRegenerate?: (lastUser: ChatMessage) => void;
  /** 回复：把对话到这一轮为止复制成新会话。 */
  onBranch?: (message: ChatMessage) => void;
  /** 最后一条回复的「更多」菜单：撤销最后一轮（调用方负责确认）。 */
  onUndo?: () => void;
}

export interface TimelineActivity {
  /** 回合摘要，按回合最后一条 assistant 消息的 id 索引。 */
  summaries: ReadonlyMap<string, { text: string; focusId: string }>;
  /** 回复进行中替代进度块的那一行（<ActivityLine>）。 */
  line?: ReactNode;
  onOpen: (focusId?: string) => void;
}

/** 最终回复从哪一块开始：最后一个工具、委派卡或补充之后。 */
export function finalBlockStart(blocks: readonly NonNullable<ChatMessage["blocks"]>[number][]): number {
  let start = 0;
  blocks.forEach((block, index) => {
    if (block.type === "tool" || block.type === "steer") start = index + 1;
  });
  return start;
}

interface TurnAnchor {
  id: string;
  index: number;
  title: string;
  /** 大纲里显示的一行用户提问。 */
  preview: string;
  createdAt: number;
}

type SpeechPlaybackStatus = "idle" | "preparing" | "speaking";

interface SpeechPlaybackState {
  messageId: string | null;
  status: SpeechPlaybackStatus;
}

interface SpeechPlaybackError {
  message: string;
  messageId: string;
}

interface SpeechPlaybackControls {
  error: SpeechPlaybackError | null;
  onSpeak: (messageId: string, text: string) => void;
  onStop: () => void;
  state: SpeechPlaybackState;
}

function formatDay(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  if (date.toDateString() === now.toDateString()) return "今天";
  if (date.toDateString() === yesterday.toDateString()) return "昨天";
  return date.toLocaleDateString("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
  });
}

/** 消息头里的相对时间（§3）：刚刚 / N 分钟前 / 今天 HH:mm / 昨天 HH:mm / M月D日 HH:mm。 */
export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const diff = now - timestamp;
  if (diff < 60_000) return "刚刚";
  if (diff < 60 * 60_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const date = new Date(timestamp);
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  const clock = formatTime(timestamp);
  if (date.toDateString() === today.toDateString()) return clock;
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${clock}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
}

function formatFullTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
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

  const model = progressModel || sessionUsage?.model;

  return (
    <div className={s.progressBlock} role="status" aria-live="polite">
      <span className={s.thinkingDot} />
      <span className={s.thinkingLabel}>
        {label}{showLongHint ? "（耗时较长）" : ""}
      </span>
      {model ? (
        <span className={s.thinkingMeta}>
          <span className={s.thinkingModel}>{truncateMiddle(model, 24)}</span>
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
  /** 面板模式：只留最终回复、补充、图片和委派卡。 */
  conversationOnly?: boolean;
  activityLine?: ReactNode;
  turnStartedAt?: number;
  sessionUsage?: SessionUsageResult | null;
  progressModel?: string;
}

function MessageBlocks({
  message,
  streaming,
  turnStartedAt,
  sessionUsage,
  progressModel,
  conversationOnly = false,
  activityLine,
}: MessageBlocksProps) {
  const showReasoning = useAtomValue(showReasoningAtom);
  const cliDelegations = useAtomValue(cliDelegationsByToolIdAtom);
  const blocks = message.blocks ?? [];
  const finalStart = conversationOnly ? finalBlockStart(blocks) : 0;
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
      if (conversationOnly) return;
      pending.push({ kind: "tool", tool: block.tool });
      return;
    }

    if (block.type === "progress") {
      return;
    }

    if (block.type === "reasoning") {
      if (showReasoning && !conversationOnly) {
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
      // 面板模式下，最后一个工具之前的叙述只在执行历史里出现。
      if (index < finalStart) return;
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

  if (streaming && conversationOnly) {
    if (activityLine) items.push(<div key="tail-activity">{activityLine}</div>);
  } else if (streaming) {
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



interface MessageBubbleProps {
  message: ChatMessage;
  turnStartedAt?: number;
  sessionUsage?: SessionUsageResult | null;
  progressModel?: string;
  speech?: SpeechPlaybackControls;
  onRetry?: () => void;
  activity?: TimelineActivity;
  actions?: MessageActionHandlers;
  /** 这是最后一条回复：只有它显示「重新生成」和「撤销最后一轮」。 */
  isLastAssistant?: boolean;
  /** 最后一条用户提问（重新生成时用）。 */
  lastUser?: ChatMessage;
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

function MessageBubble({ message, turnStartedAt, sessionUsage, progressModel, speech, onRetry, activity, actions, isLastAssistant, lastUser }: MessageBubbleProps) {
  const [editing, setEditing] = useState(false);
  const showReasoning = useAtomValue(showReasoningAtom);
  const assistantDisplayName = useAtomValue(assistantDisplayNameAtom);
  const assistantAvatarDataUrl = useAtomValue(assistantAvatarEffectiveAtom);
  const isUser = message.role === "user";
  const isToolOnly = message.role === "tool";
  const isSystem = message.role === "system";
  const streaming = message.status === "streaming";
  const copyable = getCopyableText(message);
  const readable = !isUser && !isSystem && !isToolOnly && !streaming && message.status !== "error"
    ? getReadableText(message)
    : undefined;
  const speechStatus = speech?.state.messageId === message.id ? speech.state.status : "idle";
  const speechBusy = speechStatus === "preparing" || speechStatus === "speaking";
  const hasBlocks = !isUser && Boolean(message.blocks?.length);
  const hasSkillInvocation = isSkillInvocationText(message.text);
  // §2.3：用量统计放在执行历史的「详情」里，不再挂在每条回复下面；
  // 只有回复被截断 / 过滤 / 出错这种需要注意的结束原因才在消息下露一句。
  const finishRisk = finishReasonRisk(message.stats?.finishReason);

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
    if (activity) return null;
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
          <AssistantProfileCard
            model={progressModel || sessionUsage?.model}
            trigger={
              <button type="button" className={s.avatarButton} title={`查看 ${assistantDisplayName} 资料`}>
                <img
                  className={s.rowAvatar}
                  src={assistantAvatarDataUrl}
                  alt={`${assistantDisplayName} 头像`}
                />
              </button>
            }
          />
        </div>
      ) : null}
      <div className={s.messageContent}>
        {!isUser ? (
          <div className={s.assistantName}>
            <span className={s.assistantNameText}>{assistantDisplayName}</span>
            <time
              className={s.messageTime}
              dateTime={new Date(message.createdAt).toISOString()}
              title={formatFullTime(message.createdAt)}
            >
              {formatRelativeTime(message.createdAt)}
            </time>
          </div>
        ) : null}
        {isUser && editing && actions?.onEdit ? (
          <MessageEditor
            initial={message.text ?? ""}
            onCancel={() => setEditing(false)}
            onSubmit={(text) => {
              setEditing(false);
              actions.onEdit?.(message, text);
            }}
          />
        ) : (
        <div className={s.bubble} data-role={isUser ? "user" : "assistant"}>
          {hasBlocks ? (
            <MessageBlocks
              message={message}
              streaming={streaming}
              turnStartedAt={turnStartedAt}
              sessionUsage={sessionUsage}
              progressModel={progressModel}
              conversationOnly={Boolean(activity)}
              activityLine={activity?.line}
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
              {message.tools?.length && !activity ? <ToolChain tools={message.tools} /> : null}
              {streaming && activity ? activity.line : null}
              {streaming && !activity ? <ProgressBlock progressModel={progressModel} /> : null}
            </>
          )}
        </div>
        )}
        {activity && !isUser ? (
          (() => {
            const summary = activity.summaries.get(message.id);
            return summary ? (
              <TurnSummaryLink text={summary.text} onOpen={() => activity.onOpen(summary.focusId)} />
            ) : null;
          })()
        ) : null}
        <div className={s.messageActions}>
          <span className={s.messageActionsControls}>
            {isUser ? (
              <time dateTime={new Date(message.createdAt).toISOString()} title={formatFullTime(message.createdAt)}>
                {formatRelativeTime(message.createdAt)}
              </time>
            ) : null}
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
            {speech?.error?.messageId === message.id ? (
              <span className={s.messageSpeechError}>{speech.error.message}</span>
            ) : null}
            {!editing ? (
              <MessageActionButtons
                message={message}
                actions={actions}
                isLastAssistant={isLastAssistant}
                lastUser={lastUser}
                onStartEdit={() => setEditing(true)}
              />
            ) : null}
          </span>
          {finishRisk && message.stats?.finishReason ? (
            <span className={s.messageStats} data-risk={finishRisk}>
              <span className={s.messageStatsInline}>
                <span>{FINISH_REASON_LABEL[message.stats.finishReason] ?? message.stats.finishReason}</span>
              </span>
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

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
  activity,
  messageActions,
}: MessageTimelineProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const turnAnchorRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const speechAudioRef = useRef<HTMLAudioElement | null>(null);
  const speechStopRef = useRef<(() => void) | null>(null);
  const speechSequenceRef = useRef(0);
  const autoTtsSeenRef = useRef<Set<string>>(new Set());
  const autoTtsSessionKeyRef = useRef<string | undefined>(undefined);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [speechState, setSpeechState] = useState<SpeechPlaybackState>({
    messageId: null,
    status: "idle",
  });
  const [speechError, setSpeechError] = useState<SpeechPlaybackError | null>(null);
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
        preview: getCopyableText(message)?.replace(/\s+/g, " ").trim() || `第 ${index + 1} 轮`,
        createdAt: message.createdAt,
      });
    }
    return anchors;
  }, [visibleMessages]);
  const showTurnRail = turnAnchors.length > 1;
  // P2-6：「重新生成」「撤销最后一轮」只挂在最后一条回复上，且它必须在最后一条用户提问之后。
  const { lastAssistantId, lastUserMessage } = useMemo(() => {
    let lastUser: ChatMessage | undefined;
    let lastAssistant: ChatMessage | undefined;
    for (const message of visibleMessages) {
      if (message.role === "user" && !isSkillInvocationText(message.text)) {
        lastUser = message;
        lastAssistant = undefined;
      } else if (message.role === "assistant") {
        lastAssistant = message;
      }
    }
    const last = visibleMessages.at(-1);
    return {
      lastAssistantId: lastAssistant && last?.id === lastAssistant.id ? lastAssistant.id : undefined,
      lastUserMessage: lastUser,
    };
  }, [visibleMessages]);

  const { mode, current: scrollMode, navigationTarget, jumpToLatest, scrollToPosition, onScroll, onWheel } =
    useTimelineScroll(containerRef, messagesRef, messages.at(-1));

  const lastTurnId = turnAnchors.at(-1)?.id ?? null;
  const showLatestTurn = useCallback(() => {
    jumpToLatest();
    setActiveTurnId(lastTurnId);
  }, [jumpToLatest, lastTurnId]);

  useImperativeHandle(jumpRef, () => showLatestTurn, [showLatestTurn]);

  const stopSpeech = useCallback(() => {
    speechSequenceRef.current += 1;
    speechStopRef.current?.();
    speechStopRef.current = null;
    if (speechAudioRef.current) {
      speechAudioRef.current.pause();
      speechAudioRef.current.src = "";
      speechAudioRef.current.load();
      speechAudioRef.current = null;
    }
    setSpeechState({ messageId: null, status: "idle" });
  }, []);

  const playSpeech = useCallback(async (messageId: string, text: string) => {
    const speakableText = sanitizeTextForSpeech(text);
    if (!speakableText) {
      setSpeechError({ messageId, message: "这条消息没有可以朗读的文字。" });
      return;
    }

    stopSpeech();
    const ownSequence = speechSequenceRef.current;
    setSpeechError(null);
    setSpeechState({ messageId, status: "preparing" });

    try {
      const response = await speakText(speakableText);
      if (speechSequenceRef.current !== ownSequence) return;

      const audio = new Audio(response.data_url);
      speechAudioRef.current = audio;
      setSpeechState({ messageId, status: "speaking" });

      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          audio.removeEventListener("ended", onEnded);
          audio.removeEventListener("error", onError);
          if (speechStopRef.current === onStop) speechStopRef.current = null;
        };
        const onEnded = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error("音频播放失败"));
        };
        const onStop = () => {
          cleanup();
          resolve();
        };
        speechStopRef.current = onStop;
        audio.addEventListener("ended", onEnded, { once: true });
        audio.addEventListener("error", onError, { once: true });
        void audio.play().catch(reject);
      });

      if (speechSequenceRef.current !== ownSequence) return;
      speechAudioRef.current = null;
      setSpeechState({ messageId: null, status: "idle" });
    } catch (error) {
      if (speechSequenceRef.current !== ownSequence) return;
      speechAudioRef.current = null;
      speechStopRef.current = null;
      setSpeechState({ messageId: null, status: "idle" });
      setSpeechError({ messageId, message: voiceErrorMessage(error, "朗读失败") });
    }
  }, [stopSpeech]);

  useEffect(() => () => {
    speechSequenceRef.current += 1;
    speechStopRef.current?.();
    speechStopRef.current = null;
    if (speechAudioRef.current) {
      speechAudioRef.current.pause();
      speechAudioRef.current.src = "";
      speechAudioRef.current.load();
      speechAudioRef.current = null;
    }
  }, []);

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

  const speechControls = useMemo<SpeechPlaybackControls>(() => ({
    error: speechError,
    onSpeak: (messageId, text) => void playSpeech(messageId, text),
    onStop: stopSpeech,
    state: speechState,
  }), [playSpeech, speechError, speechState, stopSpeech]);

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

  return (
    <div className={s.timelineFrame}>
      <div
        ref={containerRef}
        className={s.scroll}
        onWheel={onWheel}
        onScroll={() => { onScroll(); updateActiveTurnFromScroll(); }}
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
                data-message-id={message.id}
                ref={isUserTurn ? (node) => setTurnAnchorNode(message.id, node) : undefined}
                data-turn-anchor={isUserTurn ? "true" : undefined}
              >
                {showDate ? <div className={s.dateSeparator}>{formatDay(message.createdAt)}</div> : null}
                <MessageBubble
                  message={message}
                  turnStartedAt={isLast ? turnStartedAt : undefined}
                  sessionUsage={isLast ? sessionUsage : undefined}
                  progressModel={isLast ? progressModel : undefined}
                  speech={speechControls}
                  onRetry={retry}
                  activity={activity}
                  actions={messageActions}
                  isLastAssistant={message.id === lastAssistantId}
                  lastUser={message.id === lastAssistantId ? lastUserMessage : undefined}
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
      <div className={s.floatingControls}>
      {showTurnRail ? (
        <TurnOutline
          turns={turnAnchors}
          activeId={activeTurnId}
          onSelect={(id) => {
            scrollToTurn(id);
            containerRef.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
      {mode !== "following" && (
        <button
          type="button"
          className={s.jumpToLatest}
          data-unread={mode === "unread" ? "true" : undefined}
          title={mode === "unread" ? "有新消息 · 回到底部" : "回到底部"}
          aria-label={mode === "unread" ? "有新消息，回到底部" : "回到底部"}
          onClick={() => { showLatestTurn(); containerRef.current?.focus({ preventScroll: true }); }}
        >
          <ArrowDown size={16} aria-hidden="true" />
        </button>
      )}
      </div>
    </div>
  );
}

/**
 * 对话大纲（§3）：右下角的圆钮，点开列出每一轮的用户提问（一行）和时间，点一条跳到那一轮。
 * 弹出层打开时焦点落在当前轮；↑/↓ 在条目间移动，Home/End 到首尾，Esc 关闭。
 */
function TurnOutline({
  turns,
  activeId,
  onSelect,
}: {
  turns: TurnAnchor[];
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);

  const focusItem = (index: number) => {
    const items = listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-turn-id]");
    if (!items?.length) return;
    items[Math.max(0, Math.min(items.length - 1, index))]?.focus();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLOListElement>) => {
    const items = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-turn-id]") ?? []);
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | null = null;
    if (event.key === "ArrowDown") next = current + 1;
    else if (event.key === "ArrowUp") next = current - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    if (next === null) return;
    event.preventDefault();
    focusItem(next);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={s.outlineButton}
          title="对话大纲"
          aria-label="对话大纲"
          aria-haspopup="dialog"
          aria-expanded={open}
          data-state={open ? "open" : undefined}
        >
          <ListTree size={16} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={s.outlineMenu}
          side="left"
          align="end"
          sideOffset={8}
          aria-label="对话大纲"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            const activeIndex = turns.findIndex((turn) => turn.id === activeId);
            requestAnimationFrame(() => focusItem(activeIndex >= 0 ? activeIndex : turns.length - 1));
          }}
        >
          <div className={s.outlineTitle}>对话大纲 · {turns.length} 轮</div>
          <ol ref={listRef} className={s.outlineList} onKeyDown={onKeyDown}>
            {turns.map((turn) => {
              const active = turn.id === activeId;
              return (
                <li key={turn.id}>
                  <button
                    type="button"
                    className={s.outlineItem}
                    data-turn-id={turn.id}
                    data-active={active ? "true" : undefined}
                    aria-current={active ? "step" : undefined}
                    title={turn.preview}
                    onClick={() => {
                      setOpen(false);
                      onSelect(turn.id);
                    }}
                  >
                    <span className={s.outlineText}>{turn.preview}</span>
                    <time className={s.outlineTime} dateTime={new Date(turn.createdAt).toISOString()}>
                      {formatRelativeTime(turn.createdAt)}
                    </time>
                  </button>
                </li>
              );
            })}
          </ol>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** P2-6：消息悬停操作。用户消息「编辑」；回复「重新生成」（仅最后一条）「从这里分叉」，最后一条的「更多」里有「撤销最后一轮」。 */
function MessageActionButtons({
  message,
  actions,
  isLastAssistant,
  lastUser,
  onStartEdit,
}: {
  message: ChatMessage;
  actions?: MessageActionHandlers;
  isLastAssistant?: boolean;
  lastUser?: ChatMessage;
  onStartEdit: () => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  if (!actions || typeof message.rowId !== "number" || message.status === "streaming") return null;
  if (message.role === "user") {
    if (!actions.onEdit || !message.text?.trim() || isSkillInvocationText(message.text)) return null;
    return (
      <button type="button" data-action="edit" onClick={onStartEdit} title="编辑后重新发送">
        <Pencil aria-hidden="true" />
        <span>编辑</span>
      </button>
    );
  }
  if (message.role !== "assistant") return null;
  const canRegenerate = Boolean(isLastAssistant && actions.onRegenerate && lastUser && typeof lastUser.rowId === "number");
  const canUndo = Boolean(isLastAssistant && actions.onUndo);
  return (
    <>
      {canRegenerate ? (
        <button type="button" data-action="regenerate" onClick={() => actions.onRegenerate?.(lastUser!)} title="重新生成这条回复">
          <RefreshCw aria-hidden="true" />
          <span>重新生成</span>
        </button>
      ) : null}
      {actions.onBranch ? (
        <button type="button" data-action="branch" onClick={() => actions.onBranch?.(message)} title="把对话到这里为止复制成一个新对话">
          <GitBranch aria-hidden="true" />
          <span>从这里分叉</span>
        </button>
      ) : null}
      {canUndo ? (
        <Popover.Root open={moreOpen} onOpenChange={setMoreOpen}>
          <Popover.Trigger asChild>
            <button type="button" data-action="more" aria-label="更多操作" title="更多" aria-expanded={moreOpen}>
              <MoreHorizontal aria-hidden="true" />
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className={s.actionMenu} side="bottom" align="start" sideOffset={4}>
              <button
                type="button"
                className={s.actionMenuItem}
                onClick={() => {
                  setMoreOpen(false);
                  actions.onUndo?.();
                }}
              >
                <Undo2 aria-hidden="true" />
                <span>撤销最后一轮</span>
              </button>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      ) : null}
    </>
  );
}

/** 用户消息就地编辑：Enter 发送、Shift+Enter 换行、Esc 取消。 */
function MessageEditor({
  initial,
  onCancel,
  onSubmit,
}: {
  initial: string;
  onCancel: () => void;
  onSubmit: (text: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }, []);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight}px`;
  }, [value]);
  const canSubmit = value.trim().length > 0 && value.trim() !== initial.trim();
  return (
    <div className={s.messageEditor}>
      <textarea
        ref={ref}
        className={s.messageEditorInput}
        value={value}
        aria-label="编辑消息"
        rows={1}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (canSubmit) onSubmit(value.trim());
          }
        }}
      />
      <div className={s.messageEditorActions}>
        <span className={s.messageEditorHint}>后面的对话会被替换</span>
        <button type="button" className={s.messageEditorCancel} onClick={onCancel}>取消</button>
        <button type="button" className={s.messageEditorSubmit} disabled={!canSubmit} onClick={() => onSubmit(value.trim())}>
          发送
        </button>
      </div>
    </div>
  );
}
