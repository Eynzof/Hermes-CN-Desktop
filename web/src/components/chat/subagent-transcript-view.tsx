import { useMemo, useState } from "react";
import type { SubagentTranscriptRow } from "@hermes/protocol";
import { AiReasoningIcon } from "@hermes/icons";
import { LoadingIndicator } from "@hermes/shared-ui";
import { CollapsibleChevron } from "@/components/ui/collapsible";
import type { SubagentTranscriptState } from "@/hooks/use-subagent-transcript";
import { useThinkingHeadline } from "@/lib/thinking-headline";
import type { SubagentProgress } from "@/stores/subagents";
import type { ChatToolItem } from "./chat-types";
import { MarkdownText } from "./markdown-renderer";
import { formatSubagentSummary, prepareSubagentTrace } from "./subagent-trace-format";
import { formatToolCallDetail } from "./tool-detail";
import { ToolChain } from "./tool-trace";
import s from "./subagent-transcript-view.module.css";

export interface SubagentTranscriptViewProps {
  subagent: SubagentProgress;
  transcript: SubagentTranscriptState;
  onLoadMore?: () => Promise<void> | void;
  onQuoteToMain?: (promptText: string) => void;
  onClose?: () => void;
}

function coerceRowText(row: SubagentTranscriptRow): string {
  if (typeof row.text === "string") return row.text;
  if (typeof row.content === "string") return row.content;
  if (Array.isArray(row.content)) {
    return row.content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (row.content && typeof row.content === "object") {
    try {
      return JSON.stringify(row.content, null, 2);
    } catch {
      return String(row.content);
    }
  }
  return "";
}

function extractReasoning(row: SubagentTranscriptRow): string {
  const direct = typeof row.reasoning === "string" ? row.reasoning.trim() : "";
  if (direct) return direct;
  const legacy = (row as Record<string, unknown>).reasoning_content;
  return typeof legacy === "string" ? legacy.trim() : "";
}

function resolveUserBubbleTag(row: SubagentTranscriptRow): {
  isBubble: boolean;
  label: string;
} {
  const kind = (row.display_kind ?? "").trim().toLowerCase();
  const meta =
    row.display_metadata && typeof row.display_metadata === "object"
      ? (row.display_metadata as Record<string, unknown>)
      : null;
  const metaKind = typeof meta?.kind === "string" ? meta.kind.trim().toLowerCase() : "";

  if (kind === "continue" || kind === "subagent_continue" || metaKind === "continue") {
    return { isBubble: true, label: "用户续聊" };
  }
  if (kind === "steer" || kind === "subagent_steer" || metaKind === "steer") {
    return { isBubble: true, label: "用户插话" };
  }
  return { isBubble: false, label: "用户补充" };
}

function CollapsibleThinkingBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const headline = useThinkingHeadline(text, false);

  return (
    <div className={s.thinkingBox} data-testid="drilldown-thinking-block">
      <button
        type="button"
        className={s.thinkingToggle}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <CollapsibleChevron open={open} size={12} speed="fast" />
        <AiReasoningIcon size={12} aria-hidden="true" />
        <span className={s.thinkingLabel}>思考过程</span>
        {headline ? (
          <span className={s.thinkingPreview} title={headline}>
            {headline}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className={s.thinkingBody} data-testid="drilldown-thinking-body">
          {text}
        </div>
      ) : null}
    </div>
  );
}

function CollapsibleUserContext({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={s.userContextCard}>
      <button
        type="button"
        className={s.userContextToggle}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <CollapsibleChevron open={open} size={12} speed="fast" />
        <span>{open ? "收起初始委托上下文" : "展开初始委托上下文"}</span>
      </button>
      {open ? <pre className={s.userContextBody}>{text}</pre> : null}
    </div>
  );
}

function CompactionRow({ row }: { row: SubagentTranscriptRow }) {
  const [open, setOpen] = useState(false);
  const summary = coerceRowText(row).trim();
  const countLabel =
    typeof row.compacted_messages === "number" && row.compacted_messages > 0
      ? `已压缩 ${row.compacted_messages} 条早期消息`
      : "上下文压缩点";

  return (
    <div className={s.compactionRow} data-testid="drilldown-compaction-row">
      <button
        type="button"
        className={s.compactionToggle}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{countLabel}</span>
        {summary ? <span>{open ? "收起摘要 ▴" : "查看摘要 ▾"}</span> : null}
      </button>
      {open && summary ? <div className={s.compactionBody}>{summary}</div> : null}
    </div>
  );
}

function transcriptRowToChatToolItem(
  row: SubagentTranscriptRow,
  index: number,
): ChatToolItem {
  const raw = row as Record<string, unknown>;
  const toolName = (row.name ?? "tool").trim() || "tool";
  const rawBody = coerceRowText(row);
  const startedAt = typeof row.timestamp === "number" ? row.timestamp * 1000 : Number.NaN;
  const durationS =
    typeof raw.duration_s === "number" && Number.isFinite(raw.duration_s)
      ? raw.duration_s
      : undefined;
  const completedAt =
    Number.isFinite(startedAt) && durationS !== undefined && durationS >= 0
      ? startedAt + durationS * 1000
      : undefined;
  const explicitError =
    typeof raw.error === "string" && raw.error.trim() ? raw.error.trim() : undefined;

  const baseItem: ChatToolItem = {
    tool_id: row.tool_call_id ?? `row-${row.row_id ?? index}`,
    name: toolName,
    arguments: row.args ?? undefined,
    context: row.context ?? undefined,
    summary: rawBody || undefined,
    error: explicitError,
    status: "done",
    startedAt,
    completedAt,
  };
  const formatted = formatToolCallDetail(baseItem);
  const isError = Boolean(
    raw.is_error === true ||
      explicitError ||
      formatted.errorMessage ||
      (formatted.exitCode !== undefined && formatted.exitCode !== 0),
  );
  if (!isError) return baseItem;
  return {
    ...baseItem,
    status: "error",
    error: explicitError ?? formatted.errorMessage,
  };
}

type TranscriptSegment =
  | { kind: "tool_group"; tools: ChatToolItem[] }
  | { kind: "row"; row: SubagentTranscriptRow; index: number };

function segmentTranscriptRows(rows: readonly SubagentTranscriptRow[]): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  let currentTools: ChatToolItem[] = [];

  const flushTools = () => {
    if (currentTools.length === 0) return;
    segments.push({ kind: "tool_group", tools: currentTools });
    currentTools = [];
  };

  rows.forEach((row, index) => {
    if (row.role === "tool" && row.row_kind !== "compaction") {
      currentTools.push(transcriptRowToChatToolItem(row, index));
      return;
    }
    flushTools();
    segments.push({ kind: "row", row, index });
  });
  flushTools();
  return segments;
}

/**
 * Full-fidelity structured transcript view for Layer 3 Subagent Drill-Down:
 * renders brief card, pagination (`加载更早记录`), user/steer/continue bubbles,
 * collapsible thinking blocks, Markdown assistant prose, main-chat `<ToolChain>`
 * tool traces with H250 `ToolDiffView`, graceful live-stream/`subagent.tail`
 * fallback on older Core, live status bar, non-dead-end failure card, and
 * completed deliverable summary card.
 */
export function SubagentTranscriptView({
  subagent,
  transcript,
  onLoadMore,
  onQuoteToMain,
  onClose,
}: SubagentTranscriptViewProps) {
  const isRunning = subagent.status === "running" || subagent.status === "queued";
  const isFailed = subagent.status === "failed";
  const isCompleted = subagent.status === "completed";

  const preparedTrace = useMemo(
    () => prepareSubagentTrace(subagent.stream, subagent.status, subagent.currentTool),
    [subagent.currentTool, subagent.status, subagent.stream],
  );

  const segments = useMemo(
    () =>
      transcript.source === "transcript" ? segmentTranscriptRows(transcript.rows) : [],
    [transcript.rows, transcript.source],
  );

  const summaryText = useMemo(() => {
    const raw = preparedTrace.summaries.at(-1)?.text || subagent.summary || "";
    return formatSubagentSummary(raw);
  }, [preparedTrace.summaries, subagent.summary]);

  const errorReason = useMemo(() => {
    const errSummary = preparedTrace.summaries.at(-1)?.text || subagent.summary || "";
    return errSummary.trim() || "子任务执行中止，可在下方直接续聊或将错误带回主会话处理。";
  }, [preparedTrace.summaries, subagent.summary]);

  const liveActivityText =
    preparedTrace.live?.text ||
    (subagent.lastTool ? `正在调用 ${subagent.lastTool}…` : "子任务运行中…");

  const handleBringErrorToMain = () => {
    const prompt = `子任务「${subagent.goal}」执行失败，错误信息：${errorReason}\n请帮我分析原因并给出处理方案：`;
    onClose?.();
    onQuoteToMain?.(prompt);
  };

  const handleQuoteSummaryToMain = () => {
    const excerpt = summaryText.length > 400 ? `${summaryText.slice(0, 399)}…` : summaryText;
    const prompt = `按子任务「${subagent.goal}」的结论继续处理：\n${excerpt}`;
    onClose?.();
    onQuoteToMain?.(prompt);
  };

  const hasStructuredRows = transcript.source === "transcript" && transcript.rows.length > 0;
  const hasTailFallback = transcript.source === "tail" && Boolean(transcript.tailText.trim());
  const hasStreamFallback = preparedTrace.items.length > 0;
  const showEmptyFallback =
    !hasStructuredRows && !transcript.loading && !hasStreamFallback && !hasTailFallback && !summaryText && !isRunning;
  const triggerLoadMore = () => {
    if (onLoadMore) void onLoadMore();
    else void transcript.loadMore();
  };

  return (
    <div className={s.root} data-testid="subagent-transcript-view">
      {transcript.hasMore ? (
        <div className={s.loadMoreRow}>
          <button
            type="button"
            className={s.loadMoreBtn}
            data-testid="drilldown-load-more"
            disabled={transcript.loadingMore}
            onClick={triggerLoadMore}
          >
            {transcript.loadingMore ? "加载更早记录中…" : "加载更早记录"}
          </button>
        </div>
      ) : null}

      {transcript.error && !showEmptyFallback ? (
        <div className={s.inlineErrorBar} data-testid="drilldown-transcript-error" role="alert">
          <span>{`加载对话记录失败：${transcript.error}`}</span>
          <button
            type="button"
            className={s.actionBtn}
            onClick={transcript.loadMoreError ? triggerLoadMore : () => void transcript.refresh()}
          >
            重试
          </button>
        </div>
      ) : null}

      <div className={s.briefCard} data-testid="drilldown-brief-card">
        <div className={s.briefLabel}>
          <span>子任务委托书</span>
          <span className={s.briefId}>{subagent.id}</span>
        </div>
        <div className={s.briefGoal}>{subagent.goal}</div>
      </div>

      {transcript.loading && !hasStructuredRows && !hasTailFallback && !hasStreamFallback ? (
        <div className={s.loadingBar} role="status">
          <LoadingIndicator size="xs" />
          <span>正在加载子会话完整记录…</span>
        </div>
      ) : null}

      {hasStructuredRows ? (
        segments.map((segment, segIdx) => {
          if (segment.kind === "tool_group") {
            return (
              <div
                key={`tools-${segment.tools[0]?.tool_id ?? segIdx}`}
                className={s.toolTraceWrap}
                data-testid="drilldown-tool-rail"
              >
                <ToolChain tools={segment.tools} />
              </div>
            );
          }

          const { row, index } = segment;
          if (row.row_kind === "compaction") {
            return <CompactionRow key={`compaction-${row.row_id ?? index}`} row={row} />;
          }

          if (row.role === "user") {
            const text = coerceRowText(row).trim();
            if (!text) return null;
            const bubbleMeta = resolveUserBubbleTag(row);
            const isTrueFirstRow = index === 0 && !transcript.hasMore;
            if (isTrueFirstRow && !bubbleMeta.isBubble) {
              if (text === subagent.goal.trim()) return null;
              if (text.startsWith("CONTEXT:") && text.length > 220) {
                return <CollapsibleUserContext key={`ctx-${row.row_id ?? index}`} text={text} />;
              }
            }
            return (
              <div
                key={`user-${row.row_id ?? index}`}
                className={s.steerBubbleWrap}
                data-testid="drilldown-steer-bubble"
              >
                <div className={s.steerBubble}>
                  <div className={s.steerTag}>
                    {bubbleMeta.isBubble
                      ? bubbleMeta.label
                      : isTrueFirstRow
                        ? "委托输入"
                        : "用户补充"}
                  </div>
                  <div className={s.steerText}>{text}</div>
                </div>
              </div>
            );
          }

          if (row.role === "assistant") {
            const reasoning = extractReasoning(row);
            const prose = coerceRowText(row).trim();
            if (!reasoning && !prose) return null;
            return (
              <div key={`assistant-${row.row_id ?? index}`} className={s.assistantProse}>
                {reasoning ? <CollapsibleThinkingBlock text={reasoning} /> : null}
                {prose ? <MarkdownText text={prose} /> : null}
              </div>
            );
          }

          const fallbackText = coerceRowText(row).trim();
          if (!fallbackText) return null;
          return (
            <div key={`other-${row.row_id ?? index}`} className={s.assistantProse}>
              <MarkdownText text={fallbackText} />
            </div>
          );
        })
      ) : (
        <>
          {hasStreamFallback ? (
            <div
              className={s.toolRail}
              data-testid="drilldown-stream-fallback"
              data-error={isFailed ? "true" : undefined}
            >
              {preparedTrace.items.map((item) => (
                <div
                  key={item.id}
                  className={s.streamStepRow}
                  data-error={item.isError ? "true" : undefined}
                >
                  <span className={s.streamVerb}>{item.verb}</span>
                  {item.detail ? <span className={s.streamDetail}>{item.detail}</span> : null}
                  {item.repeatCount > 1 ? <span>{`×${item.repeatCount}`}</span> : null}
                </div>
              ))}
            </div>
          ) : null}

          {hasTailFallback ? (
            <div className={s.tailCard} data-testid="drilldown-tail-fallback">
              <div className={s.tailHead}>
                <span>实时输出日志</span>
                {transcript.tailTruncated ? (
                  <span className={s.tailBadge}>已截断至最新 16KB</span>
                ) : null}
              </div>
              <pre className={s.tailPre}>{transcript.tailText}</pre>
            </div>
          ) : null}

          {!transcript.loading && !hasStreamFallback && !hasTailFallback && !summaryText && !isRunning ? (
            <div className={s.emptyNote}>
              <span>
                {transcript.error
                  ? `加载完整记录失败：${transcript.error}`
                  : "暂无更多结构化对话记录。"}
              </span>
              <button
                type="button"
                className={s.actionBtn}
                onClick={() => void transcript.refresh()}
              >
                重试
              </button>
            </div>
          ) : null}
        </>
      )}

      {isRunning ? (
        <div className={s.liveBar} data-testid="drilldown-live-bar" role="status">
          <LoadingIndicator size="xs" />
          <span>{liveActivityText}</span>
        </div>
      ) : null}

      {isFailed ? (
        <div className={s.errorCard} data-testid="drilldown-failure-card" role="alert">
          <div className={s.errorTitle}>子任务异常中止</div>
          <div className={s.errorDesc}>{errorReason}</div>
          {onQuoteToMain ? (
            <div className={s.errorActions}>
              <button
                type="button"
                className={`${s.actionBtn} ${s.actionBtnPrimary}`}
                onClick={handleBringErrorToMain}
              >
                将错误带回主会话
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {isCompleted && summaryText ? (
        <div className={s.summaryCard} data-testid="drilldown-summary-card">
          <div className={s.summaryHead}>
            <span>已回流主会话的交付总结</span>
            {onQuoteToMain ? (
              <button
                type="button"
                className={s.actionBtn}
                onClick={handleQuoteSummaryToMain}
              >
                在主会话引用此结论
              </button>
            ) : null}
          </div>
          <div className={s.assistantProse}>
            <MarkdownText text={summaryText} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
