const CLI_THINKING_VERBS = [
  "analyzing",
  "brainstorming",
  "cogitating",
  "computing",
  "contemplating",
  "deliberating",
  "decrypting",
  "forging",
  "formulating",
  "hammering plans",
  "jacking in",
  "mulling",
  "musing",
  "plotting",
  "pondering",
  "processing",
  "reasoning",
  "reflecting",
  "ruminating",
  "synthesizing",
  "uploading",
].sort((a, b) => b.length - a.length);

const ANSI_SGR_PATTERN = new RegExp("\\x1b\\[[0-9;]*m", "g");

// Core `agent/chat_completion_wait_notice.py::wait_notice_text`、流式监控与重试逻辑
// 发出的等待/重连提示。旧版 Core 通过 `thinking_callback` 发送，不可视作模型推理首字节。
const CORE_PROVIDER_WAIT_RE =
  /^(?:(?:⏳|⚠|⚠️|↻|⚙|⚙️)\s*(?:(?:still\s+)?waiting on\b|loading\b|processing prompt\b|no (?:output|response)\b|model (?:returned|stuck)\b|rate limited\b|provider (?:overloaded|temporarily unavailable)\b)|(?:仍在|正在)等待\s*\S+.*响应)/i;

const CORE_PROVIDER_RETRY_RE =
  /^(?:⚠|⚠️|↻)|reconnecting|retrying|switching to fallback|rate limited|provider (?:overloaded|temporarily unavailable)/i;

function normalize(value: string): string {
  return value.replace(ANSI_SGR_PATTERN, "").replace(/\s+/g, " ").trim();
}

export function isProviderWaitNotice(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const normalized = normalize(value);
  if (!normalized) return false;
  return CORE_PROVIDER_WAIT_RE.test(normalized);
}

export function normalizeProviderWaitNotice(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = normalize(value);
  return isProviderWaitNotice(text) ? text : "";
}

export function providerWaitStatusKind(text: string): "provider_wait" | "provider_retry" {
  return CORE_PROVIDER_RETRY_RE.test(text) ? "provider_retry" : "provider_wait";
}

export function localizeProviderWaitNotice(value: string): string {
  const text = normalize(value);
  if (!text) return "";

  const firstWait =
    /^⏳\s*(still\s+)?waiting on\s+.+?\s+[—-]\s+(\d+)s\s+waiting for the first (?:stream chunk|provider event)/i.exec(
      text,
    );
  if (firstWait) {
    const lead = firstWait[1] ? "仍在等待" : "等待";
    return `${lead}模型响应中（已 ${firstWait[2]} 秒，可能正在排队）…`;
  }

  const streamWait =
    /^⏳\s*(?:still\s+)?waiting on\s+.+?\s+[—-]\s+(?:provider\s+)?stream (?:open|active);\s*(\d+)s\b/i.exec(
      text,
    );
  if (streamWait) {
    return `等待模型继续输出（已 ${streamWait[1]} 秒）…`;
  }

  const prefill = /^⚙(?:️)?\s*processing prompt(?:\s+[—-]\s+(\d{1,3})%)?/i.exec(text);
  if (prefill) {
    return prefill[1] ? `正在处理上下文（${prefill[1]}%）…` : "正在处理上下文…";
  }

  const loading = /^⏳\s*loading\s+.+?\s+into memory\s+[—-]\s+(\d{1,3})%/i.exec(text);
  if (loading) {
    return `正在加载模型（${loading[1]}%）…`;
  }

  const reconnect =
    /^⚠(?:️)?\s*no (?:output|response) from provider (?:for|in)\s+(\d+)s\s+[—-]\s+reconnecting/i.exec(
      text,
    );
  if (reconnect) {
    return `模型 ${reconnect[1]} 秒无响应，正在自动重连…`;
  }

  if (/^⏳\s*rate limited\b/i.test(text)) {
    return "请求触发限流，正在等待自动重试…";
  }
  if (/^⏳\s*provider (?:overloaded|temporarily unavailable)\b/i.test(text)) {
    return "模型服务繁忙，正在等待自动重试…";
  }
  if (/^⏳\s*waiting on provider\s+[—-]\s+retrying/i.test(text)) {
    return "正在等待模型服务自动重试…";
  }
  if (/^↻\s*model stuck on internal reasoning/i.test(text)) {
    return "模型推理卡住，正在切换备用服务…";
  }

  return text;
}

function isSpinnerSegment(segment: string): boolean {
  const normalized = normalize(segment).toLowerCase();
  if (!normalized) return true;

  for (const verb of CLI_THINKING_VERBS) {
    if (!normalized.endsWith(verb)) continue;
    const prefix = normalized.slice(0, -verb.length).trim();
    return prefix.length > 0 && /[^a-z0-9_\s]/i.test(prefix);
  }

  return false;
}

export function isCliThinkingPlaceholder(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const normalized = normalize(value);
  if (!normalized) return false;

  const segments = normalized
    .split(/(?:\.\.\.|…)/)
    .map((segment) => segment.trim())
    .filter(Boolean);
  return segments.length > 0 && segments.every(isSpinnerSegment);
}

export function normalizeCliThinkingProgress(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = normalize(value);
  return isCliThinkingPlaceholder(text) ? text : "";
}

export function normalizeReasoningText(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  return text && !isCliThinkingPlaceholder(text) && !isProviderWaitNotice(text) ? text : "";
}
