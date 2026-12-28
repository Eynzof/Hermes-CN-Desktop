import type { SessionCompressResult } from "@hermes/protocol";

function formatTokens(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

function reportLines(...lines: unknown[]): string {
  return lines.filter((line) => typeof line === "string" && line.trim()).join("\n");
}

/** Prefer localized numeric deltas when present. Canonical mutations may
 * supply only a structured summary, including the reason for a refusal. */
export function formatCompressNotice(result: SessionCompressResult, focus = ""): string {
  if (result.status === "preview") {
    const lines = Array.isArray(result.lines) ? result.lines : [];
    return reportLines("上下文压缩预览（未更改对话）", ...lines);
  }
  const summary = result.summary && typeof result.summary === "object"
    ? result.summary as Record<string, unknown> : {};
  // A policy block also sets aborted. Show the more specific refusal first.
  const refusal = summary.blocked_by_data_policy === true ? "数据策略阻止了上下文压缩。"
    : summary.refused_would_grow === true ? "压缩后的摘要更大，已保留原对话。"
    : summary.aborted === true ? "上下文压缩失败，已保留原对话。"
    : "";
  if (refusal) return reportLines(refusal, summary.headline, summary.note);

  const before = result.before_messages;
  const after = result.after_messages;
  const beforeTok = result.before_tokens;
  const afterTok = result.after_tokens;
  const focusText = focus.trim();
  const focusSuffix = focusText ? `（聚焦：${focusText}）` : "";

  const noChange =
    result.status === "noop" || summary.noop === true ||
    result.removed === 0 ||
    (typeof before === "number" && typeof after === "number" && before === after);

  if (noChange) {
    const size = typeof beforeTok === "number" ? `约 ${formatTokens(beforeTok)} Token` : "";
    const count = typeof before === "number" ? `${before} 条消息` : "";
    const detail = [count, size].filter(Boolean).join("、");
    return `上下文无需压缩${focusSuffix}${detail ? `：当前${detail}` : ""}。`;
  }

  const msgPart =
    typeof before === "number" && typeof after === "number" ? `${before} → ${after} 条消息` : "";
  const tokPart =
    typeof beforeTok === "number" && typeof afterTok === "number"
      ? `约 ${formatTokens(beforeTok)} → ${formatTokens(afterTok)} Token`
      : "";
  const detail = [msgPart, tokPart].filter(Boolean).join("，");
  return reportLines(
    `已压缩上下文${focusSuffix}${detail ? `：${detail}` : ""}。`,
    !msgPart && summary.headline,
    !tokPart && summary.token_line,
    summary.note,
  );
}
