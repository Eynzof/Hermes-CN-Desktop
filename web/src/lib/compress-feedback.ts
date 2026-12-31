import type { SessionCompressResult } from "@hermes/protocol";

function formatTokens(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

const CJK_RE = /[\u4e00-\u9fff]/;

function localizeCompressLine(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (CJK_RE.test(trimmed)) return trimmed;

  if (/^Preview\s*[—–-]+\s*no changes made\.?$/i.test(trimmed)) {
    return "预览模式，未修改当前对话。";
  }
  const wouldCompressOf =
    /^Would compress\s+(\d+)\s+of\s+(\d+)\s+message(?:\(s\)|s)?\.?$/i.exec(trimmed);
  if (wouldCompressOf) {
    return `预计将压缩 ${wouldCompressOf[2]} 条消息中的 ${wouldCompressOf[1]} 条。`;
  }
  const compressedRange =
    /^Compressed:?\s+(\d+)\s*(?:→|->|to)\s*(\d+)\s+message(?:\(s\)|s)?\.?$/i.exec(trimmed);
  if (compressedRange) {
    return `已压缩 ${compressedRange[1]} → ${compressedRange[2]} 条消息。`;
  }
  const compressedMsgRange =
    /^Compressed\s+(\d+)\s+messages?\s*(?:→|->|to)\s*(\d+)\s+messages?(.*)$/i.exec(trimmed);
  if (compressedMsgRange) {
    return `已压缩 ${compressedMsgRange[1]} → ${compressedMsgRange[2]} 条消息。`;
  }
  const wouldCompress =
    /^Would compress\s+(\d+)\s+messages?\s*(?:→|->|to)\s*(\d+)\s+messages?/i.exec(trimmed);
  if (wouldCompress) {
    return `预计压缩 ${wouldCompress[1]} → ${wouldCompress[2]} 条消息。`;
  }
  const approxSize =
    /^Approx(?:imate)?\s+request\s+size:\s*~?([0-9.,kKmM]+)\s*(?:→|->|to)\s*~?([0-9.,kKmM]+)\s*tokens?\.?$/i.exec(
      trimmed,
    );
  if (approxSize) {
    return `预计请求体积：约 ${approxSize[1]} → ${approxSize[2]} Token`;
  }
  const keepingRecent = /^Keeping\s+(?:the\s+)?(?:last|recent)\s+(\d+)\s+(?:turns?|messages?)/i.exec(trimmed);
  if (keepingRecent) {
    return `保留最近 ${keepingRecent[1]} 轮对话内容。`;
  }
  const summarizingCount = /^Summarizing\s+(\d+)\s+(?:earlier\s+)?messages?/i.exec(trimmed);
  if (summarizingCount) {
    return `将汇总较早的 ${summarizingCount[1]} 条消息。`;
  }
  const tokensEst = /^(?:Estimated\s+)?tokens?:\s*([0-9.,kKmM]+)\s*(?:→|->|to)\s*([0-9.,kKmM]+)/i.exec(trimmed);
  if (tokensEst) {
    return `预计 Token：${tokensEst[1]} → ${tokensEst[2]}`;
  }
  if (/^No messages were removed\.?$/i.test(trimmed)) {
    return "未移除任何消息。";
  }
  if (/^Nothing to compress|not enough messages|too few messages/i.test(trimmed)) {
    return "当前消息较少，无需压缩。";
  }
  if (/would grow|larger than original/i.test(trimmed)) {
    return "压缩后体积反而更大，已跳过并保留原对话。";
  }
  if (/^Compression skipped\.?$/i.test(trimmed)) {
    return "已跳过压缩。";
  }
  if (/data policy|blocked/i.test(trimmed)) {
    return "受当前数据策略限制，已跳过压缩。";
  }
  if (/^Compression failed|aborted/i.test(trimmed)) {
    return "上下文压缩未能完成，已保留原对话。";
  }
  return trimmed
    .replace(/\bmessage\(s\)/gi, "条消息")
    .replace(/\bmessages\b/gi, "条消息")
    .replace(/\bmessage\b/gi, "条消息")
    .replace(/\btokens\b/gi, "Token")
    .replace(/\bturns\b/gi, "轮");
}

function reportLines(...lines: unknown[]): string {
  return lines
    .map((line) => localizeCompressLine(line))
    .filter((line) => line.length > 0)
    .join("\n");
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
