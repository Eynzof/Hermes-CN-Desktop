import { useContext, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { atom, useAtomValue } from "jotai";
import type { SessionUsageResult } from "@hermes/protocol";
import { gwConnectionAtom } from "@/stores/chat";
import { showReasoningAtom } from "@/stores/ui";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import type { RetryWaitState } from "@/stores/chat-runtime/types";
import {
  formatRetryWaitLabel,
  retryWaitRemainingSeconds,
} from "@/stores/chat-runtime/retry-wait";
import { formatElapsedTimer, formatTokens } from "@/lib/format";
import { isProviderWaitNotice } from "@/lib/reasoning-filter";
import { buildAssistantRichCopySource, copyRichContentToClipboard } from "@/lib/rich-copy";
import { isImeComposingKeyEvent, useEscDiscard } from "@/lib/use-esc-discard";
import type { ChatMessage } from "../chat-types";
import { CliDelegationCard, entryFromChatTool } from "../cli-delegation-card";
import { MediaProfileContext, MessageImage } from "../message-image";
import { MessageText } from "../message-text";
import { stripDecorativeNoise } from "../subagent-trace-format";
import { ReasoningBlock, SmoothCollapse, ToolActivity, type ActivityEntry } from "../tool-trace";
import { MoaTurnPanel, type MoaReferenceBlockItem } from "./moa-turn-panel";
import { ProgressRetrySwitchControl, type RetryModelSwitchAction } from "./retry-model-switch-button";
export type { RetryModelSwitchAction };
import s from "../message-timeline.module.css";
import b from "./message-bubble.module.css";

// 收敛 CLI 娱乐动词（含英/中文 skin 词表）为平直工程状态词，剥离一切颜文字装饰。
const PROGRESS_TRANSLATIONS: Record<string, string> = {
  analyzing: "分析中", brainstorming: "思考中", cogitating: "思考中", computing: "处理中",
  contemplating: "思考中", deliberating: "思考中", decrypting: "处理中", forging: "处理中",
  formulating: "思考中", "hammering plans": "规划中", "jacking in": "连接中", mulling: "思考中",
  musing: "思考中", plotting: "思考中", pondering: "思考中", processing: "处理中",
  reasoning: "推理中", reflecting: "思考中", ruminating: "思考中", synthesizing: "综合分析中",
  thinking: "思考中", uploading: "上传中",
  头脑风暴: "思考中", 头脑风暴中: "思考中", 思索: "思考中", 思索中: "思考中",
  琢磨: "思考中", 琢磨中: "思考中", 沉思: "思考中", 沉思中: "思考中",
  推敲: "思考中", 推敲中: "思考中", 斟酌: "思考中", 斟酌中: "思考中",
  权衡: "思考中", 权衡中: "思考中", 盘算: "思考中", 盘算中: "思考中",
  遐想: "思考中", 遐想中: "思考中", 谋划: "思考中", 谋划中: "思考中",
  反思: "思考中", 反思中: "思考中", 构思: "思考中", 构思中: "思考中",
  深思: "思考中", 深思中: "思考中", 计算: "处理中", 计算中: "处理中",
  处理: "处理中", 处理中: "处理中", 分析: "分析中", 分析中: "分析中",
  推理: "推理中", 推理中: "推理中", 归纳: "综合分析中", 归纳中: "综合分析中",
};

export function localizeProgressLabel(text?: string): string {
  if (!text) return "思考中";
  const cleaned = stripDecorativeNoise(text);
  if (!cleaned) return "思考中";
  const base = cleaned.replace(/\.{2,}|…/g, "").trim();
  if (!base) return "思考中";
  const lower = base.toLowerCase();
  const exact = PROGRESS_TRANSLATIONS[lower];
  if (exact) return exact;
  for (const [term, zh] of Object.entries(PROGRESS_TRANSLATIONS)) {
    if (lower.endsWith(` ${term}`)) {
      const prefix = stripDecorativeNoise(base.slice(0, base.length - term.length));
      return prefix ? `${prefix} ${zh}` : zh;
    }
  }
  return cleaned;
}

/** Early first-token queue hint threshold (25s) while waiting for initial output. */
export const LONG_THINKING_THRESHOLD_S = 25;
/** Monoid dual-threshold stuck detection: model silence warns/marks stuck at 5 min (300s). */
export const STUCK_MODEL_THRESHOLD_S = 300;
/** Monoid dual-threshold stuck detection: active tool/command execution relaxes to 15 min (900s). */
export const STUCK_TOOL_THRESHOLD_S = 900;
/** Show dual clock (`当前步骤耗时 / 本轮总耗时`) once a single step exceeds 60s. */
export const STEP_DUAL_CLOCK_THRESHOLD_S = 60;

export function formatClockHHMM(timestampMs: number): string {
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export interface ProgressClockEval {
  timerText: string;
  isStuck: boolean;
  stuckMinutes: number;
  isDualClock: boolean;
  isOffline: boolean;
}

export function evaluateProgressClock(input: {
  turnStartedAt?: number;
  stepStartedAt?: number;
  lastProgressAt?: number;
  hasRunningTool?: boolean;
  offline?: boolean;
  nowMs: number;
}): ProgressClockEval {
  const { turnStartedAt, stepStartedAt, lastProgressAt, hasRunningTool, offline, nowMs } = input;
  const turnMs = turnStartedAt ? Math.max(0, nowMs - turnStartedAt) : 0;

  if (offline) {
    const anchorMs = lastProgressAt ?? stepStartedAt ?? turnStartedAt;
    return {
      timerText: anchorMs ? `上次进展 ${formatClockHHMM(anchorMs)}` : "连接已断开",
      isStuck: false,
      stuckMinutes: 0,
      isDualClock: false,
      isOffline: true,
    };
  }

  const rawOrigin = lastProgressAt ?? stepStartedAt ?? turnStartedAt;
  const silenceOrigin =
    rawOrigin !== undefined && turnStartedAt !== undefined
      ? Math.max(rawOrigin, turnStartedAt)
      : rawOrigin;
  const silenceSec = silenceOrigin !== undefined ? Math.max(0, (nowMs - silenceOrigin) / 1000) : 0;
  const stuckThresholdS = hasRunningTool ? STUCK_TOOL_THRESHOLD_S : STUCK_MODEL_THRESHOLD_S;
  const isStuck = silenceSec >= stuckThresholdS;
  const stuckMinutes = isStuck ? Math.floor(silenceSec / 60) : 0;

  const stepMs = stepStartedAt !== undefined ? Math.max(0, nowMs - stepStartedAt) : 0;
  const isDualClock =
    !isStuck &&
    turnStartedAt !== undefined &&
    stepStartedAt !== undefined &&
    stepMs >= STEP_DUAL_CLOCK_THRESHOLD_S * 1000;

  const timerText = isDualClock
    ? `${formatElapsedTimer(stepMs)} / ${formatElapsedTimer(turnMs)}`
    : formatElapsedTimer(turnMs);

  return { timerText, isStuck, stuckMinutes, isDualClock, isOffline: false };
}

const EXPLICIT_WAIT_PROGRESS_RE =
  /^(?:(?:仍在|正在)?等待|模型.*(?:无响应|重连)|正在(?:加载模型|处理上下文)|请求触发限流|模型服务繁忙|模型推理卡住)|排队中/;

function isExplicitWaitProgress(text?: string): boolean {
  if (!text) return false;
  const normalized = text.replace(/\s+/g, " ").trim();
  return EXPLICIT_WAIT_PROGRESS_RE.test(normalized) || isProviderWaitNotice(normalized);
}

export type RetryNowResult = { ok: boolean; woke: boolean; unsupported?: boolean };

export interface ProgressBlockProps {
  turnStartedAt?: number;
  sessionUsage?: SessionUsageResult | null;
  progressModel?: string;
  progressText?: string;
  /** Transient runtime status phrase (e.g. `正在准备调用 delegate_task...`) folded into the status line. */
  statusText?: string;
  /** Structured API retry backoff wait state driving 1s countdown & immediate-retry button (H175). */
  retryWait?: RetryWaitState;
  /** Invoke `session.retry_now` to wake backoff sleep, or interrupt retry to switch model (H319). */
  onRetryNow?: () => Promise<RetryNowResult | void> | RetryNowResult | void; retryModelSwitch?: RetryModelSwitchAction;
  /** 正文已经开始输出（最后一块是正文）：显示「回复中」而不是「思考中」。 */
  replying?: boolean;
  /** 本轮尚未产生正文、推理或工具块：超过等待阈值后切换为明确的等待响应/排队提示。 */
  awaitingFirstOutput?: boolean;
  /** Whether a tool or shell command is actively running (relaxes stuck threshold 5m -> 15m). */
  hasRunningTool?: boolean;
  /** Epoch ms when the current step/tool started (enables dual clock past 60s). */
  stepStartedAt?: number;
  /** Epoch ms of the most recent observed progress (anchors stuck check & offline frozen clock). */
  lastProgressAt?: number;
  /** Explicit offline override; defaults to gateway connection state (`closed` / `error`). */
  offline?: boolean;
}

export function ProgressBlock({
  turnStartedAt,
  sessionUsage,
  progressText,
  statusText,
  retryWait, onRetryNow, retryModelSwitch, replying,
  awaitingFirstOutput,
  hasRunningTool = false,
  stepStartedAt,
  lastProgressAt,
  offline: offlineOverride,
}: ProgressBlockProps) {
  const gwConnection = useAtomValue(gwConnectionAtom);
  const offline = offlineOverride ?? (gwConnection === "closed" || gwConnection === "error" || gwConnection === "connecting");
  const [nowMs, setNowMs] = useState<number | null>(null);
  const [retryingNow, setRetryingNow] = useState(false);
  const [retryUnsupported, setRetryUnsupported] = useState(false);
  const [retryFeedback, setRetryFeedback] = useState<string | null>(null);
  const retryAttemptSeqRef = useRef(0);
  const trackedProgressAtRef = useRef<number | undefined>(lastProgressAt ?? stepStartedAt ?? turnStartedAt);
  const prevSigRef = useRef<string>(`${progressText ?? ""}\0${statusText ?? ""}\0${Boolean(replying)}\0${hasRunningTool}`);

  const nextSig = `${progressText ?? ""}\0${statusText ?? ""}\0${Boolean(replying)}\0${hasRunningTool}`;
  if (lastProgressAt !== undefined) {
    trackedProgressAtRef.current = lastProgressAt;
  } else if (nextSig !== prevSigRef.current) {
    trackedProgressAtRef.current = Date.now();
  } else if (trackedProgressAtRef.current === undefined) {
    trackedProgressAtRef.current = stepStartedAt ?? turnStartedAt;
  }
  prevSigRef.current = nextSig;

  useEffect(() => {
    if (offline || (!turnStartedAt && !retryWait)) return;
    const syncClock = () => setNowMs(Date.now());
    syncClock();
    const timer = window.setInterval(syncClock, 1000);
    return () => window.clearInterval(timer);
  }, [offline, retryWait, turnStartedAt]);

  useEffect(() => {
    retryAttemptSeqRef.current += 1;
    setRetryingNow(false);
    setRetryFeedback(null);
    if (!retryWait) {
      setRetryUnsupported(false);
    }
  }, [retryWait?.retryAtMs, retryWait?.attempt, Boolean(retryWait)]);

  useEffect(() => () => {
    retryAttemptSeqRef.current += 1;
  }, []);

  const effectiveLastProgressAt = lastProgressAt ?? trackedProgressAtRef.current;
  const effectiveNowMs = nowMs ?? turnStartedAt ?? Date.now();
  const clockEval = evaluateProgressClock({
    turnStartedAt,
    stepStartedAt: offline || nowMs !== null ? stepStartedAt : undefined,
    lastProgressAt: offline || nowMs !== null ? effectiveLastProgressAt : turnStartedAt,
    hasRunningTool,
    offline,
    nowMs: effectiveNowMs,
  });

  const trimmedStatus = statusText?.replace(/\s+/g, " ").trim();
  const elapsedSeconds = nowMs !== null && turnStartedAt ? Math.floor(Math.max(0, nowMs - turnStartedAt) / 1000) : 0;
  const isAwaitingFirstOutput = awaitingFirstOutput ?? !replying;
  const retryRemainingSeconds = retryWait ? retryWaitRemainingSeconds(retryWait, nowMs ?? Date.now()) : 0;
  const explicitWait =
    Boolean(retryWait) ||
    isExplicitWaitProgress(trimmedStatus) ||
    isExplicitWaitProgress(progressText);
  const showSlowWait =
    !offline &&
    !clockEval.isStuck &&
    !retryWait &&
    !trimmedStatus &&
    !replying &&
    !explicitWait &&
    isAwaitingFirstOutput &&
    elapsedSeconds >= LONG_THINKING_THRESHOLD_S;

  const baseLabel = retryWait
    ? formatRetryWaitLabel(retryWait, retryRemainingSeconds, retryingNow, effectiveNowMs)
    : trimmedStatus
      ? localizeProgressLabel(trimmedStatus)
      : explicitWait
        ? localizeProgressLabel(progressText)
        : showSlowWait
          ? "等待模型响应中（可能正在排队）"
          : replying
            ? "回复中"
            : localizeProgressLabel(progressText);

  const label = offline
    ? "网关连接已断开"
    : !retryWait && clockEval.isStuck
      ? `可能已卡住（已 ${clockEval.stuckMinutes} 分钟无进展）`
      : baseLabel;

  const showRetryNowButton = Boolean(
    !offline && retryWait?.canRetryNow && !retryUnsupported && onRetryNow && (retryingNow || retryRemainingSeconds > 0),
  );

  const handleRetryNow = () => {
    if (!onRetryNow || retryingNow) return;
    const seq = (retryAttemptSeqRef.current += 1);
    setRetryingNow(true);
    setRetryFeedback(null);
    let outcome: Promise<RetryNowResult | void> | RetryNowResult | void;
    try { outcome = onRetryNow(); } catch {
      if (retryAttemptSeqRef.current === seq) { setRetryingNow(false); setRetryFeedback("立即重试失败，可稍后再试"); }
      return;
    }
    void Promise.resolve(outcome)
      .then((result) => {
        if (retryAttemptSeqRef.current !== seq) return;
        if (result && typeof result === "object") {
          if (result.unsupported) { setRetryUnsupported(true); setRetryingNow(false); setRetryFeedback(null); }
          else if (!result.woke) { setRetryingNow(false); setRetryFeedback("未能立即触发重试，将继续按倒计时等待"); }
        }
      })
      .catch(() => {
        if (retryAttemptSeqRef.current !== seq) return;
        setRetryingNow(false);
        setRetryFeedback("立即重试失败，可稍后再试");
      });
  };

  const tokenValue =
    typeof sessionUsage?.context_used === "number" && Number.isFinite(sessionUsage.context_used) && sessionUsage.context_used > 0
      ? sessionUsage.context_used : undefined;

  return (
    <div
      className={s.progressBlock} role="status" aria-live="polite"
      data-stuck={clockEval.isStuck && !retryWait ? "true" : undefined}
      data-clock-state={clockEval.isOffline ? "offline" : clockEval.isStuck ? "stuck" : "live"}
    >
      <span className={s.thinkingDot} />
      <span className={s.thinkingLabel}>{label}</span>
      {showRetryNowButton ? (
        <button type="button" className={b.retryNowButton} disabled={retryingNow} onClick={handleRetryNow}>
          {retryingNow ? "正在重试…" : "立即重试"}
        </button>
      ) : null}
      <ProgressRetrySwitchControl offline={offline} retryWait={retryWait} action={retryModelSwitch} />
      {retryWait && retryFeedback && !retryingNow ? (
        <span className={b.retryNowFeedback}>{retryFeedback}</span>
      ) : null}
      {tokenValue ? (
        <span className={s.thinkingMeta}>
          <span>{formatTokens(tokenValue)} 词元</span>
        </span>
      ) : null}
      {clockEval.isDualClock || clockEval.isOffline ? (
        <span
          className={s.progressClock}
          data-dual-clock={clockEval.isDualClock ? "true" : undefined}
          data-clock-state={clockEval.isOffline ? "offline" : "live"}
          title={clockEval.isDualClock ? "当前步骤耗时 / 本轮总耗时" : undefined}
        >
          {clockEval.timerText}
        </span>
      ) : null}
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

export function SystemNoticeText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (text.length <= SYSTEM_NOTICE_COLLAPSE_THRESHOLD) return <div className={s.systemNoticeText}>{text}</div>;
  const newlineIndex = text.indexOf("\n");
  const firstLine = newlineIndex >= 0 ? text.slice(0, newlineIndex) : text;
  const firstLineFits = firstLine.length <= SYSTEM_NOTICE_SUMMARY_MAX;
  const leadText = firstLineFits
    ? firstLine
    : open ? text.slice(0, SYSTEM_NOTICE_SUMMARY_MAX) : `${firstLine.slice(0, SYSTEM_NOTICE_SUMMARY_MAX)}…`;
  const remainder = firstLineFits
    ? newlineIndex >= 0 ? text.slice(newlineIndex + 1) : ""
    : text.slice(SYSTEM_NOTICE_SUMMARY_MAX);
  return (
    <>
      <div className={s.systemNoticeText}>{leadText}</div>
      {remainder ? (
        <SmoothCollapse open={open}>
          <div className={firstLineFits ? `${s.systemNoticeText} ${b.noticeExtraText}` : s.systemNoticeText}>{remainder}</div>
        </SmoothCollapse>
      ) : null}
      <button type="button" className={s.systemNoticeToggle} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? "收起" : `展开全文（${formatNoticeLength(text.length)}）`}
      </button>
    </>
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

export interface MessageBlocksProps {
  sessionId?: string;
  profile?: string;
  message: ChatMessage;
  streaming: boolean;
  turnStartedAt?: number;
  sessionUsage?: SessionUsageResult | null;
  progressModel?: string;
  liveStatusMessage?: string;
  retryWait?: RetryWaitState;
  onRetryNow?: () => Promise<RetryNowResult | void> | RetryNowResult | void; retryModelSwitch?: RetryModelSwitchAction;
}

export function MessageBlocks({
  sessionId, profile = "default", message, streaming, turnStartedAt, sessionUsage,
  progressModel, liveStatusMessage, retryWait, onRetryNow, retryModelSwitch,
}: MessageBlocksProps) {
  const showReasoning = useAtomValue(showReasoningAtom);
  const sessionDelegations = useMemo(() => atom((get) =>
    sessionId ? get(cliDelegationsBySessionAtom)[sessionId] : undefined,
  ), [sessionId]);
  const cliDelegations = useAtomValue(sessionDelegations);
  const blocks = message.blocks ?? [];
  const items: ReactNode[] = [];
  let lastSubstantiveIndex = -1;
  let runningToolStart: number | undefined;
  let latestToolStamp = 0;
  let textChars = 0;
  let reasoningChars = 0;
  const toolSigParts: string[] = [];
  for (let idx = 0; idx < blocks.length; idx += 1) {
    const block = blocks[idx]!;
    if (block.type === "progress") continue;
    lastSubstantiveIndex = idx;
    if (block.type === "tool") {
      if (block.tool.status === "running") runningToolStart = block.tool.startedAt;
      if (block.tool.completedAt && block.tool.completedAt > latestToolStamp) latestToolStamp = block.tool.completedAt;
      if (block.tool.startedAt > latestToolStamp) latestToolStamp = block.tool.startedAt;
      toolSigParts.push(`${block.tool.tool_id}:${block.tool.status}`);
    } else if (block.type === "text") {
      textChars += block.text.length;
    } else if (block.type === "reasoning") {
      reasoningChars += block.text.length;
    }
  }
  const hasRunningTool = runningToolStart !== undefined;
  const progressBlock = blocks.find((block) => block.type === "progress");
  const lastSubstantive = lastSubstantiveIndex >= 0 ? blocks[lastSubstantiveIndex] : undefined;
  const progressSignature = `${blocks.length}:${lastSubstantiveIndex}:${lastSubstantive?.type ?? ""}:${textChars}:${reasoningChars}:${toolSigParts.join(",")}:${progressBlock?.type === "progress" ? progressBlock.text : ""}:${liveStatusMessage ?? ""}`;
  const lastProgressRef = useRef<{ msgId: string; sig: string; at: number | undefined }>({
    msgId: message.id,
    sig: progressSignature,
    at: runningToolStart ?? turnStartedAt,
  });
  if (lastProgressRef.current.msgId !== message.id) {
    lastProgressRef.current = { msgId: message.id, sig: progressSignature, at: runningToolStart ?? turnStartedAt };
  } else if (lastProgressRef.current.sig !== progressSignature) {
    lastProgressRef.current = { msgId: message.id, sig: progressSignature, at: Math.max(Date.now(), latestToolStamp) };
  }
  // 一段连续的工具调用 + 中间推理。正文、图片、委派卡、中途补充都会切断它。
  let pending: ActivityEntry[] = [];
  // 一段连续的 MoA 参考输出块，聚合渲染为一个 MoaTurnPanel。
  let pendingMoaRefs: MoaReferenceBlockItem[] = [];
  let renderedMoaPanel = false;

  const hasAggregatorOutput = blocks.some(
    (block) =>
      block.type === "tool" ||
      block.type === "image" ||
      (block.type === "text" && Boolean(block.text.trim())),
  );

  const flushMoaRefs = (key: string, hasFollowingOutput: boolean) => {
    if (pendingMoaRefs.length === 0) return;
    const refs = pendingMoaRefs;
    pendingMoaRefs = [];
    renderedMoaPanel = true;
    items.push(
      <MoaTurnPanel key={key} references={refs} meta={message.moa} streaming={streaming} hasAggregatorOutput={hasFollowingOutput} turnStartedAt={turnStartedAt} />,
    );
  };

  const flushActivity = (key: string) => {
    if (pending.length === 0) return;
    const segment = pending;
    pending = [];
    if (segment.some((entry) => entry.kind === "tool")) {
      items.push(<div key={key} className={s.toolChain}><ToolActivity entries={segment} /></div>);
      return;
    }
    segment.forEach((entry, offset) => {
      if (entry.kind !== "reasoning") return;
      items.push(<ReasoningBlock key={`${key}-reasoning-${offset}`} className={s.reasoning} text={entry.text} streaming={entry.streaming} />);
    });
  };

  blocks.forEach((block, index) => {
    if (block.type === "moa_reference") {
      flushActivity(`tools-before-moa-${index}`);
      pendingMoaRefs.push(block);
      return;
    }

    if (block.type === "progress") {
      return;
    }

    flushMoaRefs(
      `moa-turn-${index}`,
      blocks
        .slice(index)
        .some(
          (later) =>
            later.type === "tool" ||
            later.type === "image" ||
            (later.type === "text" && Boolean(later.text.trim())),
        ),
    );

    if (block.type === "tool") {
      // CLI 委派（Claude Code / Codex）升级为品牌化卡片：live store 命中
      // 优先（P-047 事件或旧内核回退），历史重载走渲染时按需重建。委派卡
      // 不进折叠摘要——它是多 Agent 协作的一等公民，不该被折叠进
      // "运行了 N 个工具"。
      const delegation = block.tool.name === "terminal"
        ? cliDelegations?.find((entry) => (entry.profile ?? "default") === profile && entry.id === block.tool.tool_id)
          ?? entryFromChatTool(block.tool)
        : null;
      if (delegation) {
        flushActivity(`tools-${index}`);
        items.push(<CliDelegationCard key={`cli-delegation-${index}`} entry={delegation} />);
        return;
      }
      pending.push({ kind: "tool", tool: block.tool });
      return;
    }

    if (block.type === "reasoning") {
      if (showReasoning) {
        pending.push({
          kind: "reasoning",
          text: block.text,
          streaming: streaming && index === lastSubstantiveIndex,
        });
      }
      return;
    }

    flushActivity(`tools-${index}`);

    if (block.type === "text") {
      items.push(
        <div key={`text-${index}`} className={s.turnText} data-rich-copy-surface="reply">
          <MessageText text={block.text} streaming={streaming && index === lastSubstantiveIndex} />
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
  });

  flushMoaRefs("moa-turn-last", false);
  flushActivity("tools-last");

  // 实时并行期（例如已收到 moa.started / moa.progress 但尚未收到任何 moa.reference）
  // 直接展示 live MoaTurnPanel，消除并行等待盲区。
  if (!renderedMoaPanel && message.moa) {
    items.unshift(
      <MoaTurnPanel
        key="moa-turn-meta"
        references={[]}
        meta={message.moa}
        streaming={streaming}
        hasAggregatorOutput={hasAggregatorOutput}
        turnStartedAt={turnStartedAt}
      />,
    );
    renderedMoaPanel = true;
  }

  const moaLivePanelActive = Boolean(
    streaming && renderedMoaPanel && !hasAggregatorOutput && message.moa?.phase !== "done",
  );

  if (streaming && !moaLivePanelActive) {
    const nonProgressBlocks = blocks.filter((b) => b.type !== "progress");
    const lastContent = nonProgressBlocks.at(-1);
    items.push(
      <ProgressBlock
        key="tail-progress"
        turnStartedAt={turnStartedAt}
        sessionUsage={sessionUsage}
        progressModel={progressModel}
        progressText={progressBlock?.type === "progress" ? progressBlock.text : undefined}
        statusText={liveStatusMessage}
        retryWait={retryWait} onRetryNow={onRetryNow} retryModelSwitch={retryModelSwitch}
        replying={lastContent?.type === "text" && Boolean(lastContent.text.trim())}
        awaitingFirstOutput={nonProgressBlocks.length === 0}
        hasRunningTool={hasRunningTool}
        stepStartedAt={runningToolStart}
        lastProgressAt={lastProgressRef.current.at}
      />,
    );
  }

  return <>{items}</>;
}

function trimOuterBlankLines(value: string): string {
  return value.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, "");
}
function hasVisibleCopyText(value: string): boolean { return !/^[ \t\n\r\f]*$/.test(value); }

export function getCopyableText(message: ChatMessage): string | undefined {
  if (message.blocks?.length) {
    const parts = message.blocks
      .filter((block): block is Extract<typeof block, { type: "text" }> => block.type === "text")
      .map((block) => trimOuterBlankLines(block.text))
      .filter(hasVisibleCopyText);
    return parts.length > 0 ? parts.join("\n\n") : undefined;
  }
  if (!message.text) return undefined;
  const cleaned = trimOuterBlankLines(message.text);
  return hasVisibleCopyText(cleaned) ? cleaned : undefined;
}

export function getReadableText(message: ChatMessage): string | undefined {
  if (message.blocks?.length) {
    const text = message.blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n\n").trim();
    return text || undefined;
  }
  return message.text?.trim() || undefined;
}

export function RichCopyButton({ message, collapsible = false }: { message: ChatMessage; collapsible?: boolean }) {
  const mediaProfile = useContext(MediaProfileContext);
  const [state, setState] = useState<"idle" | "copying" | "copied" | "error">("idle");
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const cancelInFlight = () => {
    reqSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; cancelInFlight(); };
  }, []);
  useEffect(() => { cancelInFlight(); setState("idle"); setStatusNote(null); }, [mediaProfile, message.id]);

  const scheduleReset = (ms: number, seq: number) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      setState("idle");
      setStatusNote(null);
    }, ms);
  };

  const handleClick = async () => {
    if (state === "copying") return;
    const seq = (reqSeqRef.current += 1);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState("copying");
    setStatusNote(null);
    try {
      const { html, plainText } = buildAssistantRichCopySource(message);
      const result = await copyRichContentToClipboard({
        html, plainText, mediaProfile, signal: controller.signal,
        shouldCommit: () => mountedRef.current && reqSeqRef.current === seq,
      });
      if (!mountedRef.current || reqSeqRef.current !== seq || result.aborted) return;
      if (result.ok) {
        setState("copied");
        const missing = result.missingImages ?? 0;
        setStatusNote(missing > 0 ? `${missing} 张图片未能内联` : null);
        scheduleReset(missing > 0 ? 3200 : 1800, seq);
      } else {
        setState("error");
        setStatusNote(result.error ?? "当前环境不支持富文本剪贴板");
        scheduleReset(3200, seq);
      }
    } catch {
      if (!mountedRef.current || reqSeqRef.current !== seq) return;
      setState("error");
      setStatusNote("富文本复制发生异常");
      scheduleReset(3200, seq);
    }
  };

  const label = state === "copying" ? "复制中…" : state === "copied" ? "已复制富文本" : state === "error" ? "富文本不可用" : "复制富文本";
  const content = (
    <>
      <button
        type="button" data-testid="message-rich-copy-btn" data-copy-state={state}
        aria-label="复制富文本（公众号/小红书）" title={statusNote ?? "复制富文本（适配公众号 / 小红书）"}
        disabled={state === "copying"} onClick={() => void handleClick()}
      >{label}</button>
      {statusNote && (state === "error" || state === "copied") ? (
        <span className={state === "error" ? b.richCopyError : b.richCopyWarn} role="status" aria-live="polite">{statusNote}</span>
      ) : null}
    </>
  );
  if (!collapsible) return content;
  return (
    <span className={b.richCopyReveal} data-testid="message-rich-copy-reveal" data-active={state !== "idle" || statusNote ? "true" : undefined}>
      {content}
    </span>
  );
}

export function InlineUserEditBox({
  initialText, disabled, onSave, onCancel,
}: {
  initialText: string; disabled: boolean; onSave: (nextText: string, keepOriginal: boolean) => Promise<void>; onCancel: () => void;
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
  const escDiscard = useEscDiscard({ isDirty: draft !== initialText, onDiscard: onCancel });
  useEffect(() => { escDiscard.reset(); }, [disabled, escDiscard.reset]);
  const submitDraft = () => {
    if (!canSubmit) return;
    escDiscard.reset();
    void Promise.resolve(onSave(draft.trim(), keepOriginal)).finally(() => escDiscard.reset());
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposingKeyEvent(event, imeComposingRef.current)) return;
    if (event.key === "Escape") { escDiscard.handleEscapeKeyDown(event, imeComposingRef.current); return; }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && canSubmit) { event.preventDefault(); submitDraft(); }
  };
  return (
    <div className={s.inlineEditBox} data-find-ignore="true" data-inline-editor="true">
      <textarea
        ref={textareaRef} className={s.inlineEditTextarea} value={draft}
        onChange={(event) => { setDraft(event.target.value); escDiscard.reset(); }}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => { imeComposingRef.current = true; }}
        onCompositionEnd={() => { imeComposingRef.current = false; }}
        disabled={disabled} aria-label="编辑消息内容"
      />
      <div className={s.inlineEditFooter}>
        <label className={s.inlineEditOption}>
          <input type="checkbox" checked={keepOriginal} onChange={(e) => setKeepOriginal(e.target.checked)} disabled={disabled} />
          <span>保留原对话为新分叉</span>
        </label>
        <div className={s.inlineEditButtons}>
          {escDiscard.hintText ? (
            <span className={b.inlineEditEscHint} role="status" aria-live="polite" data-testid="inline-edit-esc-hint">{escDiscard.hintText}</span>
          ) : null}
          <button type="button" className={s.inlineEditCancel} onClick={onCancel} disabled={disabled}>取消</button>
          <button type="button" className={s.inlineEditSubmit} onClick={submitDraft} disabled={!canSubmit}>
            {disabled ? "发送中…" : "保存并重发"}
          </button>
        </div>
      </div>
    </div>
  );
}
