import type { ReactNode } from "react";
import {
  CtrlChevronRightIcon,
  NavExternalIcon,
  SysFailIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { formatCostCny, formatCostUsd, formatDurationMs, formatTokPerSec, formatTokens } from "@/lib/format";
import {
  formatExactMs,
  formatTimestampMs,
  type TraceSessionView,
  type TraceSpan,
  type TraceSpanKind,
  type TraceSpanStatus,
} from "@/lib/trace-model";
import s from "./trace-inspector.module.css";

export interface InspectorTabDef {
  id: string;
  label: string;
}

export function tabsForSpanKind(kind: TraceSpanKind): InspectorTabDef[] {
  switch (kind) {
    case "tool":
      return [
        { id: "overview", label: "概述" },
        { id: "args", label: "参数" },
        { id: "result", label: "结果" },
        { id: "schema", label: "Schema" },
        { id: "timing", label: "计时" },
      ];
    case "generation":
      return [
        { id: "overview", label: "概述" },
        { id: "context", label: "上下文" },
        { id: "reasoning", label: "推理与输出" },
        { id: "tokens", label: "Token/缓存" },
        { id: "timing", label: "计时" },
      ];
    case "subagent":
      return [
        { id: "overview", label: "概述" },
        { id: "task", label: "任务" },
        { id: "subtrace", label: "子轨迹" },
        { id: "tokens", label: "Token/成本" },
        { id: "timing", label: "计时" },
      ];
    case "context_inject":
      return [
        { id: "overview", label: "概述" },
        { id: "groups", label: "分项清单" },
        { id: "raw", label: "原文" },
        { id: "cache", label: "缓存前缀" },
        { id: "timing", label: "计时" },
      ];
    default:
      return [
        { id: "overview", label: "概述" },
        { id: "input", label: "输入" },
        { id: "turn", label: "本轮明细" },
        { id: "timing", label: "计时" },
      ];
  }
}

export function statusLabel(status: TraceSpanStatus): string {
  switch (status) {
    case "ok": return "已完成";
    case "error": return "失败";
    case "running": return "运行中";
    case "interrupted": return "已中断";
  }
}

export function StatusIndicator({ status, suffix }: { status: TraceSpanStatus; suffix?: string }) {
  return (
    <span className={s.statusBadge} data-status={status}>
      {status === "ok" ? (
        <SysSuccessIcon size={12} className={s.statusIcon} aria-hidden="true" />
      ) : status === "error" ? (
        <SysFailIcon size={12} className={s.statusIcon} aria-hidden="true" />
      ) : (
        <SysWarnIcon size={12} className={s.statusIcon} aria-hidden="true" />
      )}
      <span className={s.statusText}>{statusLabel(status)}</span>
      {suffix ? (
        <span className={s.statusSuffix} title={suffix}>
          {suffix}
        </span>
      ) : null}
    </span>
  );
}

const JSON_TOKEN_RE = /("(?:\\.|[^"\\])*"(?=\s*:))|("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false)\b|\b(null)\b/g;

export function JsonSyntaxBlock({ text, tall = false }: { text: string; tall?: boolean }) {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let keyIdx = 0;
  for (const match of text.matchAll(JSON_TOKEN_RE)) {
    const start = match.index ?? 0;
    if (start > cursor) nodes.push(text.slice(cursor, start));
    const [full, keyTok, strTok, numTok, boolTok, nullTok] = match;
    const cls = keyTok
      ? s.jsonKey
      : strTok
        ? s.jsonStr
        : numTok
          ? s.jsonNum
          : boolTok
            ? s.jsonBool
            : nullTok
              ? s.jsonNull
              : undefined;
    nodes.push(
      cls ? (
        <span key={keyIdx++} className={cls}>
          {full}
        </span>
      ) : (
        full
      ),
    );
    cursor = start + full.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return (
    <pre className={`${s.codeBlock} ${tall ? s.codeBlockTall : ""} ${s.selectable}`} tabIndex={0}>
      {nodes}
    </pre>
  );
}

export function SectionHeader({
  title,
  meta,
  onJump,
}: {
  title: string;
  meta?: string;
  onJump?: () => void;
}) {
  return (
    <div className={s.sectionHead}>
      {onJump ? (
        <button type="button" className={s.sectionJumpBtn} onClick={onJump}>
          <span>{title}</span>
          <CtrlChevronRightIcon size={12} aria-hidden="true" />
        </button>
      ) : (
        <span className={s.sectionJumpBtn}>{title}</span>
      )}
      {meta ? <span className={s.sectionMeta}>{meta}</span> : null}
    </div>
  );
}

export function TokenBreakdownBar({ span }: { span: TraceSpan }) {
  const cacheRead = span.cacheRead ?? 0;
  const cacheWrite = span.cacheWrite ?? 0;
  const rawInput = span.tokensInput ?? 0;
  const uncachedInput = rawInput >= cacheRead ? rawInput - cacheRead : rawInput;
  const reasoning = span.reasoningTokens ?? 0;
  const output = span.tokensOutput ?? 0;
  const total = Math.max(1, cacheRead + uncachedInput + cacheWrite + reasoning + output);
  const pct = (v: number) => `${Math.max(0, (v / total) * 100).toFixed(2)}%`;

  return (
    <>
      <div className={s.tokenBar} aria-label="Token 占比条">
        {cacheRead > 0 ? <span className={s.tokenSegCacheRead} style={{ width: pct(cacheRead) }} /> : null}
        {uncachedInput > 0 ? <span className={s.tokenSegInput} style={{ width: pct(uncachedInput) }} /> : null}
        {cacheWrite > 0 ? <span className={s.tokenSegCacheWrite} style={{ width: pct(cacheWrite) }} /> : null}
        {reasoning > 0 ? <span className={s.tokenSegReasoning} style={{ width: pct(reasoning) }} /> : null}
        {output > 0 ? <span className={s.tokenSegOutput} style={{ width: pct(output) }} /> : null}
      </div>
      <div className={s.legendRow}>
        {cacheRead > 0 ? (
          <span className={s.legendItem}>
            <span className={`${s.legendDot} ${s.tokenSegCacheRead}`} />
            Cache Read {formatTokens(cacheRead)}
          </span>
        ) : null}
        {uncachedInput > 0 ? (
          <span className={s.legendItem}>
            <span className={`${s.legendDot} ${s.tokenSegInput}`} />
            Input {formatTokens(uncachedInput)}
          </span>
        ) : null}
        {cacheWrite > 0 ? (
          <span className={s.legendItem}>
            <span className={`${s.legendDot} ${s.tokenSegCacheWrite}`} />
            Cache Write {formatTokens(cacheWrite)}
          </span>
        ) : null}
        {reasoning > 0 ? (
          <span className={s.legendItem}>
            <span className={`${s.legendDot} ${s.tokenSegReasoning}`} />
            Reasoning {formatTokens(reasoning)}
          </span>
        ) : null}
        {output > 0 ? (
          <span className={s.legendItem}>
            <span className={`${s.legendDot} ${s.tokenSegOutput}`} />
            Output {formatTokens(output)}
          </span>
        ) : null}
      </div>
    </>
  );
}

export function TimingDetailView({
  span,
  view,
}: {
  span: TraceSpan;
  view: TraceSessionView;
}) {
  const turn = view.turns.find((t) => t.turnIndex === span.turnIndex);
  const offsetMs = turn ? Math.max(0, span.startedAtMs - turn.startedAtMs) : 0;
  const sharePct =
    turn && turn.durationMs > 0
      ? Math.min(100, Math.round((span.durationMs / turn.durationMs) * 1000) / 10)
      : undefined;
  const genMs =
    span.ttftMs !== undefined && span.durationMs >= span.ttftMs
      ? span.durationMs - span.ttftMs
      : undefined;

  return (
    <>
      <div className={s.timingStrip}>
        <div className={s.timingCell}>
          <span className={s.timingLabel}>开始时间</span>
          <span className={s.timingValue}>{formatTimestampMs(span.startedAtMs, true)}</span>
        </div>
        {span.ttftMs !== undefined ? (
          <div className={s.timingCell}>
            <span className={s.timingLabel}>首字延迟 (TTFT)</span>
            <span className={s.timingValue}>{formatExactMs(span.ttftMs)}</span>
          </div>
        ) : null}
        <div className={s.timingCell}>
          <span className={s.timingLabel}>总时长</span>
          <span className={s.timingValue}>
            {formatExactMs(span.durationMs)}
            {span.timingEstimated ? "（估算）" : ""}
          </span>
        </div>
        {span.tokPerSec !== undefined ? (
          <div className={s.timingCell}>
            <span className={s.timingLabel}>生成速率</span>
            <span className={s.timingValue}>{formatTokPerSec(span.tokPerSec)} tok/s</span>
          </div>
        ) : (
          <div className={s.timingCell}>
            <span className={s.timingLabel}>计时来源</span>
            <span className={s.timingValue}>{span.timingEstimated ? "估算" : "本地单调时钟"}</span>
          </div>
        )}
      </div>

      <dl className={s.kvTable}>
        <dt>开始时间戳</dt>
        <dd>{formatTimestampMs(span.startedAtMs)}</dd>
        {span.firstTokenAtMs !== undefined ? (
          <>
            <dt>首 Token 时间</dt>
            <dd>{formatTimestampMs(span.firstTokenAtMs)}</dd>
          </>
        ) : null}
        <dt>结束时间戳</dt>
        <dd>{formatTimestampMs(span.endedAtMs)}</dd>
        <dt>耗时</dt>
        <dd>
          {formatExactMs(span.durationMs)}（{formatDurationMs(span.durationMs)}）
        </dd>
        {genMs !== undefined ? (
          <>
            <dt>流式生成耗时</dt>
            <dd>{formatExactMs(genMs)}</dd>
          </>
        ) : null}
        {turn ? (
          <>
            <dt>相对本轮起点偏移</dt>
            <dd>+{formatExactMs(offsetMs)}</dd>
          </>
        ) : null}
        {sharePct !== undefined ? (
          <>
            <dt>占本轮耗时比例</dt>
            <dd>{sharePct}%</dd>
          </>
        ) : null}
        <dt>精度标注</dt>
        <dd>{span.timingEstimated ? "估算（历史回放由相邻时间戳推导）" : "精确毫秒计时"}</dd>
      </dl>
    </>
  );
}

export function GenerationTokensView({ span }: { span: TraceSpan }) {
  const hasAny =
    span.tokensInput !== undefined ||
    span.tokensOutput !== undefined ||
    span.tokensTotal !== undefined ||
    span.cacheRead !== undefined ||
    span.cacheWrite !== undefined;
  const hitPct =
    span.cacheRead && span.cacheRead > 0 && (span.tokensInput ?? 0) + span.cacheRead > 0
      ? Math.round(
          (span.cacheRead /
            ((span.tokensInput ?? 0) >= span.cacheRead
              ? (span.tokensInput ?? 0)
              : (span.tokensInput ?? 0) + span.cacheRead + (span.cacheWrite ?? 0))) *
            1000,
        ) / 10
      : undefined;

  if (!hasAny) {
    return (
      <p className={s.noteText}>
        当前节点暂未记录单步 Token 拆解；若为多步回合，Token 统计汇总在回合最终助手回复节点上。
      </p>
    );
  }

  return (
    <>
      <div className={s.sectionCard}>
        <SectionHeader
          title="Token 与缓存分布"
          meta={[hitPct !== undefined ? `缓存命中 ${hitPct}%` : "", span.costUsd !== undefined ? formatCostUsd(span.costUsd) : ""]
            .filter(Boolean)
            .join(" · ")}
        />
        <TokenBreakdownBar span={span} />
      </div>
      <dl className={s.kvTable}>
        <dt>输入 Token</dt>
        <dd>{formatTokens(span.tokensInput)}</dd>
        <dt>输出 Token</dt>
        <dd>{formatTokens(span.tokensOutput)}</dd>
        <dt>总计 Token</dt>
        <dd>{formatTokens(span.tokensTotal)}</dd>
        <dt>缓存命中 (Cache Read)</dt>
        <dd>{formatTokens(span.cacheRead)}</dd>
        <dt>缓存写入 (Cache Write)</dt>
        <dd>{formatTokens(span.cacheWrite)}</dd>
        {span.reasoningTokens !== undefined ? (
          <>
            <dt>推理 Token</dt>
            <dd>{formatTokens(span.reasoningTokens)}</dd>
          </>
        ) : null}
        {hitPct !== undefined ? (
          <>
            <dt>缓存命中率</dt>
            <dd>{hitPct}%</dd>
          </>
        ) : null}
        {span.costUsd !== undefined ? (
          <>
            <dt>估算费用</dt>
            <dd>
              {formatCostUsd(span.costUsd)}（{formatCostCny(span.costUsd)}）
            </dd>
          </>
        ) : null}
      </dl>
    </>
  );
}

export function SubagentConsoleButton({ onOpenSubagents }: { onOpenSubagents?: () => void }) {
  if (!onOpenSubagents) return null;
  return (
    <button
      type="button"
      className={s.smallBtn}
      data-testid="trace-goto-subagent-console"
      onClick={onOpenSubagents}
    >
      <span>前往子 Agent 控制台</span>
      <NavExternalIcon size={12} aria-hidden="true" />
    </button>
  );
}
