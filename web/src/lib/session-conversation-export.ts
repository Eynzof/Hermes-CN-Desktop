import {
  MessagesResponse,
  type HermesMessagePart,
  type HermesUIMessage,
  type SessionDetail,
  type SessionSummary,
} from "@hermes/protocol";
import { messagesResponseToHermesUIMessages } from "@/components/chat/message-adapter";
import { captureConnectionFence, isConnectionFenceValid } from "@/lib/connection-fence";
import {
  canLoadOlderSessionMessages,
  fetchOlderSessionMessagesPage,
} from "@/lib/session-messages-tail";
import { explicitProfile, withProfileQuery } from "@/lib/session-profile";
import { getSourceMeta } from "@/lib/source-meta";
import { fetchJSON } from "@/lib/transport";
import { recordFeatureUsed } from "@/lib/telemetry-features";

export type ConversationExportFormat = "markdown" | "json";

export const EXPORT_PAGE_LIMIT = 200;
export const EXPORT_PAGE_MAX_BYTES = 2 * 1024 * 1024;
export const MAX_EXPORT_PAGES = 100;
export const MAX_EXPORT_MESSAGES = 10_000;
const MAX_TOOL_SUMMARY_CHARS = 500;

const WINDOWS_RESERVED_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

const SENSITIVE_KEY_RE =
  /(?:^|[_-])(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth(?:orization)?|secret|password|passwd|session[_-]?token|gateway[_-]?ticket|cookie|private[_-]?key|token)(?:$|[_-])/i;

function sanitizeFileSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "_")
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/\.+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[_.-]+|[_.-]+$/g, "");
  return cleaned;
}

/**
 * Produces a safe cross-platform filename for Markdown or JSON conversation export:
 * strips path separators, control characters, and Windows reserved device names.
 */
export function buildConversationExportFileName(
  title: string | null | undefined,
  sessionId: string,
  format: ConversationExportFormat,
): string {
  const ext = format === "markdown" ? ".md" : ".json";
  const safeId = sanitizeFileSegment(sessionId).slice(0, 48) || "export";
  const baseFromTitle = sanitizeFileSegment(title ?? "").slice(0, 80);
  const usableTitle =
    baseFromTitle && !WINDOWS_RESERVED_NAMES.has(baseFromTitle.toUpperCase())
      ? baseFromTitle
      : "";
  const stem = usableTitle || `hermes-session-${safeId}`;
  return `${stem}${ext}`;
}

const TS_TYPE_VALUE_RE =
  /^(?:string|number|boolean|unknown|any|null|undefined|never|void|object|bigint|symbol|true|false)(?:\[\])?$/i;

/**
 * Strips known authentication headers (`Authorization`, `Cookie`, `Set-Cookie`,
 * `X-Hermes-*`), Bearer tokens, OpenAI/Anthropic-style secret key prefixes, and
 * secret assignments from exported text without damaging TypeScript type signatures.
 */
export function redactExportText(input: string): string {
  return input
    .replace(/(X-Hermes-(?:Gateway-Ticket|Session-Token)\s*:\s*)[^\s\r\n,;}"']+/gi, "$1[REDACTED]")
    .replace(/(^|[\r\n])((?:Set-)?Cookie\s*:\s*)([^\r\n]+)/gim, "$1$2[REDACTED]")
    .replace(/(?<![A-Za-z0-9_-])((?:Set-)?Cookie\s*:\s*)(?=[A-Za-z0-9_.-]+=)([^\r\n"'}]+)/gi, "$1[REDACTED]")
    .replace(
      /(Authorization\s*:\s*(?:(?:Bearer|Basic|Token|Digest|ApiKey|OAuth)\s+)?)([^\s\r\n,;}"']+)/gi,
      "$1[REDACTED]",
    )
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g, "$1[REDACTED]")
    .replace(/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]")
    .replace(
      /\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?token|gateway[_-]?ticket|client[_-]?secret|private[_-]?key|secret|password|passwd)\??\s*["']?\s*[:=]\s*)(["']?)([^\s"',}\r\n]{6,})/gi,
      (full, prefix: string, quote: string, rawValue: string) => {
        if (!quote) {
          const trailing = /[;,]$/.exec(rawValue)?.[0] ?? "";
          const bare = trailing ? rawValue.slice(0, -trailing.length) : rawValue;
          if (!bare || TS_TYPE_VALUE_RE.test(bare)) {
            return full;
          }
          return `${prefix}[REDACTED]${trailing}`;
        }
        return `${prefix}${quote}[REDACTED]`;
      },
    );
}

/**
 * Closes any unbalanced CommonMark fenced code block (``` or ~~~) in a message
 * body so a malformed message cannot swallow subsequent Markdown turn headings.
 */
function closeUnbalancedCodeFences(text: string): string {
  let openChar: "`" | "~" | null = null;
  let openLen = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!openChar) {
      const openMatch = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (openMatch) {
        const fence = openMatch[1]!;
        const rest = openMatch[2] ?? "";
        // CommonMark: backtick fence info strings cannot contain backticks.
        if (fence[0] === "`" && rest.includes("`")) continue;
        openChar = fence[0] as "`" | "~";
        openLen = fence.length;
      }
    } else {
      const closeMatch = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (closeMatch && closeMatch[1]![0] === openChar && closeMatch[1]!.length >= openLen) {
        openChar = null;
        openLen = 0;
      }
    }
  }
  if (!openChar) return text;
  return `${text.trimEnd()}\n${openChar.repeat(openLen)}`;
}

function formatBlockquoteLines(prefix: string, body: string): string {
  const balanced = closeUnbalancedCodeFences(body);
  const lines = balanced.split(/\r?\n/);
  return lines
    .map((line, index) => (index === 0 ? `> ${prefix}${line}` : `> ${line}`))
    .join("\n");
}

function sanitizeSingleLine(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").trim();
}

function redactUnknownValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[TRUNCATED]";
  if (typeof value === "string") return redactExportText(value);
  if (Array.isArray(value)) return value.map((item) => redactUnknownValue(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = redactUnknownValue(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function summarizeToolOutput(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  let text: string;
  if (typeof raw === "string") {
    text = redactExportText(raw).trim();
  } else {
    try {
      text = redactExportText(JSON.stringify(redactUnknownValue(raw))).trim();
    } catch {
      text = redactExportText(String(raw)).trim();
    }
  }
  if (!text) return undefined;
  if (text.length <= MAX_TOOL_SUMMARY_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_SUMMARY_CHARS)}…`;
}

function formatTimestamp(msOrSec: number | null | undefined): string | null {
  if (typeof msOrSec !== "number" || !Number.isFinite(msOrSec) || msOrSec <= 0) return null;
  const ms = msOrSec > 100_000_000_000 ? msOrSec : msOrSec * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function extractMessageTextAndTools(message: HermesUIMessage): {
  text: string;
  tools: Array<{
    id: string;
    name: string;
    status: "running" | "done" | "error";
    summary?: string;
    error?: string;
  }>;
  images: string[];
} {
  const textChunks: string[] = [];
  const tools: Array<{
    id: string;
    name: string;
    status: "running" | "done" | "error";
    summary?: string;
    error?: string;
  }> = [];
  const images: string[] = [];

  for (const part of message.parts as HermesMessagePart[]) {
    if (part.type === "text" || part.type === "notice") {
      const cleaned = redactExportText(part.text).trim();
      if (cleaned) textChunks.push(closeUnbalancedCodeFences(cleaned));
    } else if (part.type === "steer") {
      const cleaned = redactExportText(part.text).trim();
      if (cleaned) textChunks.push(formatBlockquoteLines("补充指令：", cleaned));
    } else if (part.type === "image") {
      const label = part.alt || part.name || part.title || "图片";
      images.push(label);
    } else if (part.type === "tool") {
      tools.push({
        id: part.toolCallId,
        name: part.name,
        status: part.state,
        ...(part.output !== undefined ? { summary: summarizeToolOutput(part.output) } : {}),
        ...(part.errorText ? { error: redactExportText(part.errorText).trim() } : {}),
      });
    }
  }

  return {
    text: textChunks.join("\n\n"),
    tools,
    images,
  };
}

export interface FetchExportMessagesResult {
  messages: HermesUIMessage[];
  rawCount: number;
  truncated: boolean;
  aborted: boolean;
}

/**
 * Paginates backward through ALL server pages for `(connection, profile, session_id)`
 * with bounded caps, AbortSignal support, and connection-fence verification on every page.
 */
export async function fetchAllSessionMessagesForExport(
  sessionId: string,
  ownerProfile: string | null | undefined,
  options?: { signal?: AbortSignal; maxPages?: number; maxMessages?: number },
): Promise<FetchExportMessagesResult> {
  const profile = explicitProfile(ownerProfile);
  const fence = captureConnectionFence();
  const maxPages = options?.maxPages ?? MAX_EXPORT_PAGES;
  const maxMessages = options?.maxMessages ?? MAX_EXPORT_MESSAGES;

  const isAborted = () =>
    Boolean(options?.signal?.aborted) ||
    !isConnectionFenceValid(fence, { checkAttachmentGen: true });

  if (isAborted()) {
    return { messages: [], rawCount: 0, truncated: false, aborted: true };
  }

  const firstPagePath = withProfileQuery(
    `/api/sessions/${encodeURIComponent(sessionId)}/messages?order=latest&tail=1&limit=${EXPORT_PAGE_LIMIT}`,
    profile,
  );
  let accumulated: MessagesResponse = await fetchJSON(
    firstPagePath,
    { signal: options?.signal },
    MessagesResponse,
  );

  if (isAborted()) {
    return { messages: [], rawCount: 0, truncated: false, aborted: true };
  }

  let pagesLoaded = 1;
  let truncated = false;

  while (canLoadOlderSessionMessages(accumulated)) {
    if (isAborted()) {
      return { messages: [], rawCount: 0, truncated: false, aborted: true };
    }
    if (pagesLoaded >= maxPages || accumulated.messages.length >= maxMessages) {
      truncated = true;
      break;
    }
    const prevCount = accumulated.messages.length;
    const next = await fetchOlderSessionMessagesPage(sessionId, accumulated, {
      profile,
      signal: options?.signal,
      limit: EXPORT_PAGE_LIMIT,
    });
    pagesLoaded += 1;
    if (isAborted()) {
      return { messages: [], rawCount: 0, truncated: false, aborted: true };
    }
    accumulated = next;
    if (next.messages.length <= prevCount) {
      break;
    }
  }

  if (accumulated.messages.length > maxMessages) {
    truncated = true;
  }

  const adapted = messagesResponseToHermesUIMessages(accumulated);
  return {
    messages: adapted,
    rawCount: accumulated.messages.length,
    truncated,
    aborted: false,
  };
}

export interface FormatSessionExportInput {
  sessionId: string;
  ownerProfile: string;
  title: string;
  session?: SessionDetail | SessionSummary | null;
  messages: readonly HermesUIMessage[];
  exportedAt?: Date;
  truncated?: boolean;
}

export function formatSessionMarkdown(input: FormatSessionExportInput): string {
  const exportedAt = (input.exportedAt ?? new Date()).toISOString();
  const profile = explicitProfile(input.ownerProfile);
  const sourceMeta = getSourceMeta(input.session?.source);
  const model = input.session?.model?.trim() || "未记录";
  const provider = input.session?.provider?.trim();
  const modelLine = provider ? `${model} (${provider})` : model;
  const safeTitle = sanitizeSingleLine(redactExportText(input.title)) || "未命名对话";
  const lines: string[] = [
    `# ${safeTitle}`,
    "",
    `- 导出时间：${exportedAt}`,
    `- 所属档案：${sanitizeSingleLine(profile)}`,
    `- 会话 ID：\`${sanitizeSingleLine(input.sessionId)}\``,
    `- 来源渠道：${sourceMeta.label}`,
    `- 模型：${sanitizeSingleLine(modelLine)}`,
    `- 消息数：${input.messages.length}${input.truncated ? "（已达到单次导出上限，部分更早历史未包含）" : ""}`,
    "",
    "---",
    "",
  ];

  let turnIndex = 0;
  for (const msg of input.messages) {
    const { text, tools, images } = extractMessageTextAndTools(msg);
    if (!text && tools.length === 0 && images.length === 0) continue;

    if (msg.role === "user") {
      turnIndex += 1;
      lines.push(`## 第 ${turnIndex} 轮`, "");
    }
    const ts = formatTimestamp(msg.createdAt);
    const roleLabel = msg.role === "user" ? "用户" : msg.role === "assistant" ? "助手" : "系统提示";
    const msgModel = msg.role === "assistant" && msg.metadata?.model ? ` · ${msg.metadata.model}` : "";
    lines.push(`### ${roleLabel}${msgModel}${ts ? `（${ts}）` : ""}`, "");

    if (text) {
      lines.push(text, "");
    }
    if (images.length > 0) {
      lines.push(images.map((label) => `[附件图片：${label}]`).join(" "), "");
    }
    if (tools.length > 0) {
      for (const tool of tools) {
        const statusLabel =
          tool.status === "error" ? "失败" : tool.status === "running" ? "执行中" : "完成";
        lines.push(`> 工具调用：\`${tool.name}\`（${statusLabel}）`);
        if (tool.error) {
          lines.push(formatBlockquoteLines("错误：", tool.error));
        } else if (tool.summary) {
          lines.push(`> 摘要：${tool.summary.replace(/\r?\n/g, " ")}`);
        }
        lines.push("");
      }
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function formatSessionExportJson(input: FormatSessionExportInput): string {
  const exportedAt = (input.exportedAt ?? new Date()).toISOString();
  const profile = explicitProfile(input.ownerProfile);
  const sourceMeta = getSourceMeta(input.session?.source);

  const payload = {
    schema: "hermes.session-export.v1",
    exported_at: exportedAt,
    session: {
      id: input.sessionId,
      title: redactExportText(input.title.trim() || "未命名对话"),
      profile,
      source: input.session?.source ?? "local",
      source_label: sourceMeta.label,
      model: input.session?.model?.trim() || null,
      provider: input.session?.provider?.trim() || null,
      started_at: formatTimestamp(input.session?.started_at),
      ended_at: formatTimestamp(input.session?.ended_at),
      message_count: input.session?.message_count ?? input.messages.length,
      exported_message_count: input.messages.length,
      truncated: Boolean(input.truncated),
    },
    messages: input.messages.map((msg, index) => {
      const { text, tools, images } = extractMessageTextAndTools(msg);
      return {
        index: index + 1,
        role: msg.role,
        created_at: formatTimestamp(msg.createdAt),
        text,
        ...(images.length > 0 ? { images } : {}),
        ...(tools.length > 0 ? { tools } : {}),
        ...(msg.metadata?.model ? { model: msg.metadata.model } : {}),
        ...(msg.metadata?.finishReason ? { finish_reason: msg.metadata.finishReason } : {}),
      };
    }),
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

function utf8ToBase64(content: string): string {
  const bytes = new TextEncoder().encode(content);
  const chunkSize = 8192;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function downloadTextInBrowser(fileName: string, content: string, mimeType: string): number {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  // Defer revocation so Safari / WKWebView can finish initiating the download.
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
  return blob.size;
}

export interface ConversationExportOutcome {
  ok: boolean;
  canceled: boolean;
  fileName: string;
  bytes: number;
  path?: string;
  truncated: boolean;
}

export interface ExportSessionConversationInput {
  sessionId: string;
  ownerProfile: string;
  title: string;
  session?: SessionDetail | SessionSummary | null;
  format: ConversationExportFormat;
  signal?: AbortSignal;
}

/**
 * End-to-end single-session export (GitHub #475):
 * 1. Fetches full paginated history with fence + AbortSignal cancellation.
 * 2. Formats sanitized Markdown or JSON with zero credential leakage.
 * 3. Saves via existing Tauri native save dialogs (`exportSessionJson` / `saveDownloadFile`)
 *    or browser Blob download (zero new Rust commands).
 */
export async function exportSessionConversation(
  input: ExportSessionConversationInput,
): Promise<ConversationExportOutcome> {
  const fileName = buildConversationExportFileName(input.title, input.sessionId, input.format);
  const fence = captureConnectionFence();
  const fetched = await fetchAllSessionMessagesForExport(input.sessionId, input.ownerProfile, {
    signal: input.signal,
  });

  if (
    fetched.aborted ||
    input.signal?.aborted ||
    !isConnectionFenceValid(fence, { checkAttachmentGen: true })
  ) {
    return { ok: false, canceled: true, fileName, bytes: 0, truncated: fetched.truncated };
  }

  const content =
    input.format === "markdown"
      ? formatSessionMarkdown({
          sessionId: input.sessionId,
          ownerProfile: input.ownerProfile,
          title: input.title,
          session: input.session,
          messages: fetched.messages,
          truncated: fetched.truncated,
        })
      : formatSessionExportJson({
          sessionId: input.sessionId,
          ownerProfile: input.ownerProfile,
          title: input.title,
          session: input.session,
          messages: fetched.messages,
          truncated: fetched.truncated,
        });

  if (input.signal?.aborted || !isConnectionFenceValid(fence, { checkAttachmentGen: true })) {
    return { ok: false, canceled: true, fileName, bytes: 0, truncated: fetched.truncated };
  }

  const desktop = typeof window !== "undefined" ? window.hermesDesktop : undefined;
  if (input.format === "json" && desktop?.exportSessionJson) {
    const result = await desktop.exportSessionJson({ fileName, content });
    if (!result.ok && !result.canceled) {
      throw new Error(result.error || "无法写入 JSON 导出文件");
    }
    if (result.ok && !result.canceled) recordFeatureUsed("chat_export");
    return {
      ok: result.ok,
      canceled: result.canceled,
      fileName,
      bytes: result.bytes,
      path: result.path,
      truncated: fetched.truncated,
    };
  }

  if (desktop?.saveDownloadFile) {
    const result = await desktop.saveDownloadFile({
      fileName,
      contentBase64: utf8ToBase64(content),
    });
    if (!result.ok && !result.canceled) {
      throw new Error(result.error || "无法写入对话导出文件");
    }
    if (result.ok && !result.canceled) recordFeatureUsed("chat_export");
    return {
      ok: result.ok,
      canceled: result.canceled,
      fileName,
      bytes: result.bytes,
      path: result.path,
      truncated: fetched.truncated,
    };
  }

  const mime =
    input.format === "markdown"
      ? "text/markdown;charset=utf-8"
      : "application/json;charset=utf-8";
  const bytes = downloadTextInBrowser(fileName, content, mime);
  recordFeatureUsed("chat_export");
  return {
    ok: true,
    canceled: false,
    fileName,
    bytes,
    truncated: fetched.truncated,
  };
}
