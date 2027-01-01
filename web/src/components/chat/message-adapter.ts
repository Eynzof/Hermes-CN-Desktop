import { toolResultError } from "@/lib/tool-result";
import type {
  GatewayEvent,
  HermesMessageMetadata,
  HermesMessagePart,
  HermesUIMessage,
  MessagesResponse,
  SessionMessage,
} from "@hermes/protocol";
import {
  normalizeCliThinkingProgress,
  normalizeReasoningText,
} from "@/lib/reasoning-filter";
import {
  extractImagePartsFromUnknown,
} from "@/lib/message-images";
import { isSkillInvocationText } from "@/lib/skill-invocation";
import { parseExecutedRoute, parseFallbackFrom } from "@/lib/session-route";
import { normalizeProcessNotificationText } from "./system-notifications";
import type { AssistantTurnBlock } from "@/stores/chat";
import { foldTurns, sanitizeSteerMessages, turnIdOf } from "./turn-merge";
import type { AssistantMessageStats, ChatImageItem, ChatMessage, ChatNoticeAction, ChatToolItem } from "./chat-types";
import {
  extractUserMessageAttachments,
  readMetadataStringList,
  readMetadataUserAttachments,
  resolveDisplayedUserAttachments,
} from "@/lib/user-attachments";
import {
  assistantTextFromParts,
  imagePartToEntry,
  imagesFromParts,
  mergeAssistantMessages,
  mergeParts,
  moaReferencePartToBlock,
  normalizeAssistantText,
  normalizeContent,
  noticeTextFromParts,
  rawTextFromParts,
  reasoningFromParts,
  splitSteerInjections,
  textFromParts,
  type HermesToolPart,
} from "./adapter/part-helpers";
import {
  imagePartsFromMessageImages,
  parseJsonContent,
  textAndImagesFromStructuredContent,
} from "./adapter/structured-content";
import { expandPersistedSteers, mergeHermesUIMessages } from "./adapter/merge-messages";
import { isInterruptedActiveAssistant, resolveActiveAssistantFallbackBlocks, type ChatMessageProjectionOptions } from "./adapter/active-progress";
import {
  isHiddenDisplayKind,
  isInterruptPlaceholderText,
  localizeReplyInlineSuffix,
  resolveSystemBoundaryNotice,
} from "./adapter/system-boundary";
import { attachTurnStatsMetadata } from "./adapter/turn-stats";

export { attachTurnStatsMetadata, expandPersistedSteers, mergeHermesUIMessages, splitSteerInjections };
export { ACTIVE_ASSISTANT_FALLBACK_PROGRESS, chatMessageProjectionOptionsFromRuntime, type ChatMessageProjectionOptions, type RuntimeProjectionContext } from "./adapter/active-progress";


export interface HermesUIMessageUpdate {
  sessionId: string;
  eventType: GatewayEvent["type"];
  messageId?: string;
  toolCallId?: string;
}

export function gatewayEventToHermesUIMessageUpdate(event: GatewayEvent): HermesUIMessageUpdate | null {
  if (!event.session_id) return null;
  const payload = event.payload && typeof event.payload === "object"
    ? event.payload as Record<string, unknown>
    : {};
  const messageId = typeof payload.message_id === "string" ? payload.message_id : undefined;
  const toolCallId = typeof payload.tool_id === "string" ? payload.tool_id : undefined;
  return {
    sessionId: event.session_id,
    eventType: event.type,
    messageId,
    toolCallId,
  };
}

function displayUnknown(value: unknown): string | undefined {
  if (typeof value === "string") return normalizeContent(value);
  if (value == null) return undefined;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

import { dedupeImageParts } from "@/lib/message-images";

function normalizeAssistantBlocks(
  blocks: AssistantTurnBlock[] | undefined,
  options: { includeProgress?: boolean } = {},
): AssistantTurnBlock[] | undefined {
  if (!blocks?.length) return undefined;

  const normalized: AssistantTurnBlock[] = [];
  for (const block of blocks) {
    if (block.type === "progress") {
      if (options.includeProgress) normalized.push(block);
      continue;
    }

    if (block.type !== "reasoning") {
      normalized.push(block);
      continue;
    }

    const progress = normalizeContent(normalizeCliThinkingProgress(block.text));
    if (progress && options.includeProgress) {
      normalized.push({ type: "progress", text: progress });
      continue;
    }

    const text = normalizeContent(normalizeReasoningText(block.text));
    if (text) normalized.push({ type: "reasoning", text });
  }

  return normalized.length ? normalized : undefined;
}

function summarizeArgs(args: Record<string, unknown>): string | undefined {
  const preferredKeys = ["context", "command", "cmd", "path", "file", "query", "url"];
  for (const key of preferredKeys) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }

  const first = Object.entries(args).find(([, value]) => {
    return typeof value === "string" || typeof value === "number";
  });
  if (!first) return undefined;
  return `${first[0]}=${String(first[1])}`;
}

function parseToolInput(value: unknown): {
  context?: string;
  arguments?: Record<string, unknown>;
} {
  if (typeof value === "string") return { context: value };
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const args = value as Record<string, unknown>;
  return {
    context: summarizeArgs(args),
    arguments: args,
  };
}

function parseToolCalls(value: unknown, startedAt: number): HermesToolPart[] {
  if (!Array.isArray(value)) return [];

  return value.map((call, index) => {
    const fn = call?.function ?? {};
    let args: Record<string, unknown> | undefined;
    if (typeof fn.arguments === "string") {
      try {
        const parsed = JSON.parse(fn.arguments);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        }
      } catch {
        args = { raw: fn.arguments };
      }
    } else if (fn.arguments && typeof fn.arguments === "object") {
      args = fn.arguments as Record<string, unknown>;
    }

    return {
      type: "tool",
      toolCallId: String(call?.id ?? `tool-call-${index}`),
      name: String(fn.name ?? call?.name ?? "tool"),
      state: "running",
      input: args,
      startedAt,
    };
  });
}

// 服务端会话历史（SessionMessage）只持久化 token_count / finish_reason，
// 没有任何 timing 字段（startedAt / firstTokenAt / model 都没有）——所以
// 纯历史回放的消息最多只能在统计栏显示 tokens，TTFT/耗时只能靠本机
// ui-store 的回合统计补回（attachTurnStatsMetadata）。非本机流式过的会话
// （IM 通道、其他设备、旧版本产生的）这些数据不存在，也无从推算；彻底
// 解决需要 Core 侧把 timing 元数据写进会话历史（候选新 P-NNN 补丁）。
function legacyMetadata(msg: SessionMessage): HermesMessageMetadata | undefined {
  const metadata: HermesMessageMetadata = {
    persistedId: msg.id,
  };
  if (typeof msg.turn_id === "string" && msg.turn_id) metadata.gatewayTurnId = msg.turn_id;
  const identity = msg as { message_id?: unknown; client_message_id?: unknown; turn_open?: unknown; display_kind?: unknown };
  if (typeof identity.message_id === "string" && identity.message_id) metadata.messageId = identity.message_id;
  if (typeof identity.client_message_id === "string" && identity.client_message_id) metadata.clientMessageId = identity.client_message_id;
  const submission = msg.display_metadata?.submission_id;
  if (msg.role === "user" && typeof submission === "string" && submission) metadata.clientMessageId ??= submission;
  if (identity.turn_open === true) metadata.turnOpen = true;
  if (typeof identity.display_kind === "string" && identity.display_kind) metadata.displayKind = identity.display_kind;
  const checkpoint = msg.display_metadata?.checkpoint ?? msg.checkpoint ?? undefined;
  if (msg.display_metadata) {
    metadata.displayMetadata = msg.display_metadata;
    const dm = msg.display_metadata as Record<string, unknown>;
    const executedRoute = parseExecutedRoute(dm.executed_route);
    if (executedRoute) metadata.executedRoute = executedRoute;
    const fallbackFrom = parseFallbackFrom(dm.fallback_from);
    if (fallbackFrom) metadata.fallbackFrom = fallbackFrom;
  }
  if (checkpoint?.hash) metadata.checkpoint = checkpoint;
  if (msg.compacted === true || msg.compacted === 1 || msg.active === false || msg.active === 0) {
    metadata.compacted = true;
  }
  if (msg._compressed_summary === true || identity.display_kind === "compression_summary") {
    metadata.compressedSummary = true;
  }
  if (typeof msg.finish_reason === "string" && msg.finish_reason) {
    metadata.finishReason = msg.finish_reason;
  }
  if (typeof msg.token_count === "number") {
    metadata.usage = { tokensTotal: msg.token_count };
  }
  if (typeof msg.client_kind === "string" && msg.client_kind.trim()) {
    metadata.clientKind = msg.client_kind.trim();
  }
  return metadata;
}

// Roles we know how to render. Hermes integrations (Feishu bridge etc.)
// emit extra marker roles like "session_meta" into the persisted log —
// the response schema accepts arbitrary strings so the row doesn't
// blank the whole history, but we drop them here cleanly.
const RENDERABLE_LEGACY_ROLES = new Set(["user", "assistant", "system", "tool"]);

// 新内核（官方 v0.23 起）把回复中途的 /steer 落成一条独立的 user 行
// （display_kind = "steer"），内容是给模型看的带外标记：
//   [OUT-OF-BAND USER MESSAGE — …]\nUser injection prompt: <原话>\n[/OUT-OF-BAND USER MESSAGE]
// REST 另给 display_content（用户原话）。显示时只取原话，和 live 侧的 steer part
// 对得上（expandPersistedSteers 按文字匹配）。旧内核没有这种行，不受影响。
const STEER_MARKER_OPEN_RE = /^\s*\[OUT-OF-BAND USER MESSAGE[^\]\n]*\]\s*/;
const STEER_MARKER_CLOSE_RE = /\s*\[\/OUT-OF-BAND USER MESSAGE\]\s*$/;

export function steerRowText(msg: Pick<SessionMessage, "role" | "content"> & { display_kind?: unknown; display_content?: unknown }): string | undefined {
  if (msg.role !== "user" || msg.display_kind !== "steer") return undefined;
  if (typeof msg.display_content === "string" && msg.display_content.trim()) return msg.display_content.trim();
  if (typeof msg.content !== "string") return undefined;
  const text = msg.content
    .replace(STEER_MARKER_OPEN_RE, "")
    .replace(STEER_MARKER_CLOSE_RE, "")
    .replace(/^(?:User injection prompt:\s*)+/, "")
    .trim();
  return text || undefined;
}

const KNOWN_LEGACY_TEXT_PART_TYPES = new Set(["text", "output_text", "input_text"]);
const KNOWN_LEGACY_IMAGE_PART_TYPES = new Set(["image", "image_url", "input_image", "output_image"]);
const KNOWN_LEGACY_NON_PROSE_PART_TYPES = new Set([
  "reasoning",
  "thinking",
  "moa_reference",
  "tool",
  "tool_use",
  "tool_call",
  "tool_result",
  "progress",
  "steer",
]);

function isKnownLegacyPartObject(item: unknown): item is Record<string, unknown> {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const type = (item as Record<string, unknown>).type;
  if (typeof type !== "string") return false;
  const lower = type.toLowerCase();
  return (
    KNOWN_LEGACY_TEXT_PART_TYPES.has(lower) ||
    KNOWN_LEGACY_IMAGE_PART_TYPES.has(lower) ||
    KNOWN_LEGACY_NON_PROSE_PART_TYPES.has(lower)
  );
}

/**
 * 兼容旧版结构化 JSON 助手历史：
 * - 仅当解析结果严格为已知的「结构化 part 信封」（非空数组且每项均带已知 part `type` 字段）时才按类型过滤；
 * - 普通 JSON 助手回复（如 `{"answer":42}`、`[1,2,3]` 等）一律原样保留，绝不误吞；
 * - 过滤后不对助手正文做整段 `.trim()`，完整保留段首全角空格 `U+3000` / `U+00A0` 与代码块连续空行。
 */
function extractAssistantLegacyStructuredText(
  content: string | null | undefined,
  fallbackText: string | undefined,
): string | undefined {
  const parsed = parseJsonContent(content);
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isKnownLegacyPartObject)) {
    return typeof content === "string" ? content : fallbackText;
  }

  const textParts: string[] = [];
  for (const record of parsed) {
    const partType = String(record.type).toLowerCase();
    if (!KNOWN_LEGACY_TEXT_PART_TYPES.has(partType)) continue;
    if (typeof record.text === "string") {
      textParts.push(record.text);
    } else if (typeof record.content === "string") {
      textParts.push(record.content);
    }
  }
  if (textParts.length === 0) return undefined;
  return textParts.join("\n");
}

export function legacySessionMessageToHermesUIMessage(msg: SessionMessage): HermesUIMessage | null {
  const createdAt = msg.timestamp ? msg.timestamp * 1000 : Date.now();

  if (!RENDERABLE_LEGACY_ROLES.has(msg.role)) return null;
  if (isHiddenDisplayKind(msg.display_kind)) return null;

  const steerText = steerRowText(msg);
  if (steerText !== undefined) msg = { ...msg, content: steerText };

  // Belt-and-suspenders: drop metadata-only user messages that slipped past
  // the Core API-boundary filter (_normalize_message_content in web_server.py).
  const METADATA_ONLY_RE = /^\[(?:System|Note):\s.*\]/;
  if (msg.role === "user" && msg.content && METADATA_ONLY_RE.test(msg.content.trim())) {
    return null;
  }

  if (msg.role === "tool") {
    const errorText = toolResultError(parseJsonContent(msg.content));
    return {
      id: `stored-tool-${msg.id}`,
      sessionId: msg.session_id,
      role: "assistant",
      createdAt,
      status: msg.finish_reason === "error" ? "error" : "complete",
      parts: [
        {
          type: "tool",
          toolCallId: msg.tool_call_id ?? `stored-tool-${msg.id}`,
          name: msg.tool_name ?? "tool",
          state: errorText || msg.finish_reason === "error" ? "error" : "done",
          errorText,
          output: normalizeContent(msg.content),
          startedAt: createdAt,
          completedAt: createdAt,
        },
      ],
      metadata: legacyMetadata(msg),
    };
  }

  const rawContent = textAndImagesFromStructuredContent(msg.content);
  const userParsed = msg.role === "user" ? extractUserMessageAttachments(rawContent.text) : null;
  const content = msg.role === "assistant"
    ? {
        text: extractAssistantLegacyStructuredText(msg.content, rawContent.text),
        images: rawContent.images,
      }
    : rawContent;
  const rawNormalizedText = msg.role === "assistant"
    ? normalizeAssistantText(content.text)
    : userParsed
      ? (userParsed.text || undefined)
      : normalizeContent(content.text);
  const isInterruptPlaceholder = isInterruptPlaceholderText(rawNormalizedText);
  const text = isInterruptPlaceholder
    ? undefined
    : rawNormalizedText
      ? localizeReplyInlineSuffix(rawNormalizedText)
      : undefined;
  const taggedNotice =
    msg.role === "user" &&
    (msg.display_kind === "async_delegation_complete" || msg.display_kind === "process_complete");
  const normalizedProcessNotice = msg.role === "user" ? normalizeProcessNotificationText(text ?? "") : null;
  const notificationText = normalizedProcessNotice ?? (taggedNotice ? text : null);
  const reasoning = normalizeContent(
    normalizeReasoningText(msg.reasoning_content ?? msg.reasoning ?? undefined),
  );
  const tools = parseToolCalls(msg.tool_calls, createdAt);
  const images = dedupeImageParts([
    ...content.images,
    ...imagePartsFromMessageImages(msg.images),
  ]);

  const isCompressedSummary =
    msg._compressed_summary === true || msg.display_kind === "compression_summary";
  if (isCompressedSummary) {
    return text
      ? {
          id: `stored-${msg.id}`, sessionId: msg.session_id, role: "system", createdAt,
          status: "complete", parts: [{ type: "notice", level: "system", text }], metadata: legacyMetadata(msg),
        }
      : null;
  }

  // P0-01 / P0-02 / P0-11: Core 边界行归一为 system 提示条，避免裸露英文助手气泡。
  const boundary =
    msg.role !== "user" && !reasoning && !tools.length && !images.length
      ? resolveSystemBoundaryNotice(rawNormalizedText, msg.display_kind)
      : null;
  if (boundary) {
    return {
      id: `stored-${msg.id}`, sessionId: msg.session_id, role: "system", createdAt,
      status: boundary.error ? "error" : "complete",
      parts: [{ type: "notice", level: boundary.error ? "error" : "system", text: boundary.text }],
      metadata: legacyMetadata(msg),
    };
  }

  // 一行 assistant 的真实顺序：先推理，再正文，最后才发起工具调用。
  // 旧实现把推理排在正文之后，重载后每一步都变成「正文 → 推理 → 工具」。
  const parts: HermesMessagePart[] = [];
  if (reasoning) parts.push({ type: "reasoning", text: reasoning });
  if (text) parts.push({ type: "text", text });
  parts.push(...images);
  tools.forEach((tool) => parts.push(tool));

  const hasUserAttachments = Boolean(userParsed && (userParsed.attachments.length > 0 || userParsed.imageLabels.length > 0));
  if (!parts.length && !hasUserAttachments) return null;
  const baseMeta = legacyMetadata(msg);
  const metadata = hasUserAttachments
    ? { ...(baseMeta ?? {}), ...(userParsed!.attachments.length ? { clientAttachments: userParsed!.attachments } : {}), ...(userParsed!.imageLabels.length ? { clientImageLabels: userParsed!.imageLabels } : {}), ...(userParsed!.preservedMarkers.length ? { clientAttachmentMarkers: userParsed!.preservedMarkers } : {}) }
    : baseMeta;

  // role was narrowed by RENDERABLE_LEGACY_ROLES + the "tool" early-return
  // above; the remaining values are exactly user/assistant/system.
  return {
    id: `stored-${msg.id}`,
    sessionId: msg.session_id,
    role: notificationText ? "system" : msg.role as "user" | "assistant" | "system",
    createdAt,
    status: msg.finish_reason === "error" ? "error" : "complete",
    parts: notificationText ? [{ type: "notice", level: "system", text: notificationText }] : parts,
    metadata,
  };
}

function steerParts(steers: string[]): HermesMessagePart[] {
  const parts: HermesMessagePart[] = [];
  for (const raw of steers) {
    const text = normalizeContent(raw);
    if (!text) continue;
    const prev = parts.at(-1);
    if (prev?.type === "steer" && prev.text === text) continue;
    parts.push({ type: "steer", text });
  }
  return parts;
}

function indexAssistantToolCalls(
  toolCallIndex: Map<string, number>,
  messageIndex: number,
  message: HermesUIMessage,
): void {
  if (message.role !== "assistant") return;
  for (const part of message.parts) {
    if (part.type === "tool" && part.toolCallId) {
      toolCallIndex.set(part.toolCallId, messageIndex);
    }
  }
}

function mergeToolResult(
  messages: HermesUIMessage[],
  msg: SessionMessage,
  steers: string[] = [],
  toolCallIndex?: Map<string, number>,
): boolean {
  const completedAt = msg.timestamp ? msg.timestamp * 1000 : Date.now();
  const output = normalizeContent(msg.content);

  const tryMergeAt = (messageIndex: number): boolean => {
    const message = messages[messageIndex];
    if (!message || message.role !== "assistant" || !message.parts.length) return false;

    const toolIndex = message.parts.findIndex((part) => {
      if (part.type !== "tool") return false;
      if (msg.tool_call_id) return part.toolCallId === msg.tool_call_id;
      if (msg.tool_name) return part.state === "running" && part.name === msg.tool_name;
      return part.state === "running";
    });
    if (toolIndex === -1) return false;

    const parts = [...message.parts];
    const part = parts[toolIndex];
    if (part.type !== "tool") return false;
    const safeCompletedAt = Math.max(completedAt, part.startedAt ?? completedAt);
    const errorText = toolResultError(parseJsonContent(msg.content));
    parts[toolIndex] = {
      ...part,
      name: msg.tool_name ?? part.name,
      state: errorText || msg.finish_reason === "error" ? "error" : "done",
      errorText,
      output: output ?? part.output,
      completedAt: safeCompletedAt,
    };
    if (steers.length) {
      // 插在这批工具调用的最后一个 tool part 之后（同一批的其余结果还会
      // 陆续回填到前面的 tool part，不受影响）。
      let insertAt = toolIndex + 1;
      while (insertAt < parts.length && parts[insertAt]!.type === "tool") insertAt += 1;
      parts.splice(insertAt, 0, ...steerParts(steers));
    }
    messages[messageIndex] = {
      ...message,
      parts,
      status: msg.finish_reason === "error" ? "error" : message.status,
    };
    return true;
  };

  if (msg.tool_call_id && toolCallIndex) {
    const indexed = toolCallIndex.get(msg.tool_call_id);
    if (indexed !== undefined && tryMergeAt(indexed)) return true;
  }

  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
    if (tryMergeAt(messageIndex)) return true;
  }

  return false;
}

/** 落库行转成界面消息，一个回合只留一条助手消息（中途补充的话在它里面）。 */
export function legacySessionMessagesToHermesUIMessages(messages: SessionMessage[]): HermesUIMessage[] {
  return foldTurns(sessionRowsToHermesUIMessages(messages), { mergeAssistant: mergeAssistantMessages });
}

/** 只合并相邻的助手行，中途补充的话仍是单独的用户消息。分叉对话要逐条复制时用。 */
export function sessionRowsToHermesUIMessages(messages: SessionMessage[]): HermesUIMessage[] {
  const result: HermesUIMessage[] = [];
  const toolCallIndex = new Map<string, number>();

  for (const rawMsg of messages) {
    let msg = rawMsg;
    let steers: string[] = [];
    if (rawMsg.role === "tool") {
      const split = splitSteerInjections(rawMsg.content);
      if (split.steers.length) {
        steers = split.steers;
        msg = { ...rawMsg, content: split.content ?? "" };
      }
    }
    if (msg.role === "tool") {
      if (mergeToolResult(result, msg, steers, toolCallIndex)) continue;
      const fallback = legacySessionMessageToHermesUIMessage(msg);
      if (fallback) {
        const nextIdx = result.length;
        result.push(steers.length ? { ...fallback, parts: [...fallback.parts, ...steerParts(steers)] } : fallback);
        indexAssistantToolCalls(toolCallIndex, nextIdx, result[nextIdx]!);
      }
      continue;
    }

    const next = legacySessionMessageToHermesUIMessage(msg);
    if (!next) continue;

    const last = result[result.length - 1];
    if (next.role === "assistant" && last?.role === "assistant" && turnIdOf(next) === turnIdOf(last)) {
      const mergedIdx = result.length - 1;
      result[mergedIdx] = mergeAssistantMessages(last, next);
      indexAssistantToolCalls(toolCallIndex, mergedIdx, next);
    } else {
      const nextIdx = result.length;
      result.push(next);
      indexAssistantToolCalls(toolCallIndex, nextIdx, next);
    }
  }

  return result;
}

const adaptedResponseCache = new WeakMap<MessagesResponse, HermesUIMessage[]>();

export function messagesResponseToHermesUIMessages(response: MessagesResponse | undefined): HermesUIMessage[] {
  if (!response) return [];
  const cached = adaptedResponseCache.get(response);
  if (cached) return cached;
  const adapted = response.ui_messages
    ? sanitizeSteerMessages(response.ui_messages)
    : legacySessionMessagesToHermesUIMessages(response.messages);
  adaptedResponseCache.set(response, adapted);
  return adapted;
}

function toolPartToToolEntry(part: HermesToolPart, message: HermesUIMessage): ChatToolItem {
  const input = parseToolInput(part.input);
  const images = extractImagePartsFromUnknown(part.output).map(imagePartToEntry);
  return {
    tool_id: part.toolCallId,
    name: part.name,
    status: part.state,
    context: input.context,
    preview: part.preview,
    summary: displayUnknown(part.output),
    error: part.errorText,
    startedAt: part.startedAt ?? message.createdAt,
    completedAt: part.completedAt,
    arguments: input.arguments,
    images: images.length ? images : undefined,
  };
}

function partsToBlocks(
  message: HermesUIMessage,
  options: { includeProgress?: boolean } = {},
): AssistantTurnBlock[] | undefined {
  const blocks: AssistantTurnBlock[] = [];
  for (const part of message.parts) {
    if (part.type === "text") {
      const normalized = normalizeAssistantText(part.text);
      if (normalized && !isInterruptPlaceholderText(normalized)) {
        blocks.push({ type: "text", text: localizeReplyInlineSuffix(normalized) });
      }
      continue;
    }
    if (part.type === "reasoning") {
      const text = normalizeContent(part.text);
      if (text) blocks.push({ type: "reasoning", text });
      continue;
    }
    if (part.type === "progress") {
      if (options.includeProgress) blocks.push({ type: "progress", text: part.text });
      continue;
    }
    if (part.type === "image") {
      blocks.push({ type: "image", image: imagePartToEntry(part) });
      continue;
    }
    if (part.type === "moa_reference") {
      const moaBlock = moaReferencePartToBlock(part);
      if (moaBlock) blocks.push(moaBlock);
      continue;
    }
    if (part.type === "tool") {
      blocks.push({ type: "tool", tool: toolPartToToolEntry(part, message) });
      continue;
    }
    if (part.type === "steer") {
      const text = normalizeContent(part.text);
      const hasPriorOutput = blocks.some(
        (block) =>
          block.type === "text" ||
          block.type === "tool" ||
          block.type === "image" ||
          block.type === "moa_reference",
      );
      if (text && hasPriorOutput) blocks.push({ type: "steer", text });
    }
  }

  return normalizeAssistantBlocks(blocks, options);
}

function messageHasErrorNotice(message: HermesUIMessage): boolean {
  return message.parts.some((part) => part.type === "notice" && part.level === "error");
}

export function deriveAssistantStats(msg: HermesUIMessage): AssistantMessageStats | undefined {
  if (msg.role !== "assistant") return undefined;

  const usage = msg.metadata?.usage;
  const timing = msg.metadata?.timing;
  const stats: AssistantMessageStats = {};

  if (typeof timing?.ttftMs === "number") {
    stats.ttftMs = timing.ttftMs;
  } else if (
    typeof timing?.startedAt === "number" &&
    typeof timing?.firstTokenAt === "number" &&
    timing.firstTokenAt >= timing.startedAt
  ) {
    stats.ttftMs = timing.firstTokenAt - timing.startedAt;
  }

  if (typeof timing?.durationMs === "number") {
    stats.durationMs = timing.durationMs;
  } else if (
    typeof timing?.startedAt === "number" &&
    typeof timing?.completedAt === "number" &&
    timing.completedAt > timing.startedAt
  ) {
    stats.durationMs = timing.completedAt - timing.startedAt;
  }

  if (usage) {
    if (typeof usage.tokensTotal === "number") stats.tokensTotal = usage.tokensTotal;
    if (typeof usage.tokensInput === "number") stats.tokensInput = usage.tokensInput;
    if (typeof usage.tokensOutput === "number") stats.tokensOutput = usage.tokensOutput;
    if (typeof usage.tokensCompletion === "number") stats.tokensCompletion = usage.tokensCompletion;
    if (typeof usage.cacheRead === "number") stats.cacheRead = usage.cacheRead;
    if (typeof usage.cacheWrite === "number") stats.cacheWrite = usage.cacheWrite;
    if (typeof usage.reasoningTokens === "number" && Number.isFinite(usage.reasoningTokens) && usage.reasoningTokens > 0) {
      stats.reasoningTokens = usage.reasoningTokens;
    }
    if (typeof usage.apiCalls === "number") stats.apiCalls = usage.apiCalls;
  }

  if (typeof msg.metadata?.model === "string" && msg.metadata.model) {
    stats.model = msg.metadata.model;
  }
  if (msg.metadata?.executedRoute) {
    stats.executedRoute = msg.metadata.executedRoute;
    if (!stats.model) stats.model = msg.metadata.executedRoute.model;
  }
  if (msg.metadata?.fallbackFrom) {
    stats.fallbackFrom = msg.metadata.fallbackFrom;
  }
  if (typeof msg.metadata?.finishReason === "string") {
    stats.finishReason = msg.metadata.finishReason;
  }

  const costStatus = typeof msg.metadata?.costStatus === "string"
    ? msg.metadata.costStatus.toLowerCase()
    : undefined;
  if (
    typeof msg.metadata?.costUsd === "number" &&
    Number.isFinite(msg.metadata.costUsd) &&
    costStatus !== "stale_pricing" &&
    costStatus !== "unknown"
  ) {
    stats.costUsd = msg.metadata.costUsd;
  }

  const outputForRate = stats.tokensOutput ?? stats.tokensCompletion ?? undefined;
  if (
    typeof outputForRate === "number" &&
    outputForRate > 0 &&
    typeof stats.durationMs === "number" &&
    stats.durationMs > 0
  ) {
    stats.tokPerSec = outputForRate / (stats.durationMs / 1000);
  }

  const hasAny =
    stats.ttftMs !== undefined ||
    stats.durationMs !== undefined ||
    stats.tokensTotal !== undefined ||
    stats.tokensInput !== undefined ||
    stats.tokensOutput !== undefined ||
    stats.cacheRead !== undefined ||
    stats.reasoningTokens !== undefined ||
    stats.apiCalls !== undefined ||
    stats.model !== undefined ||
    stats.executedRoute !== undefined ||
    stats.fallbackFrom !== undefined ||
    stats.costUsd !== undefined;

  return hasAny ? stats : undefined;
}

const settledChatMessageCache = new WeakMap<HermesUIMessage, ChatMessage | null>();

export function hermesUIMessageToChatMessage(
  msg: HermesUIMessage,
  options?: ChatMessageProjectionOptions,
): ChatMessage | null {
  if (msg.status !== "streaming" && settledChatMessageCache.has(msg)) {
    return settledChatMessageCache.get(msg) ?? null;
  }
  if (isHiddenDisplayKind(msg.metadata?.displayKind)) {
    if (msg.status !== "streaming") settledChatMessageCache.set(msg, null);
    return null;
  }
  const includeProgress = msg.status === "streaming" && !isInterruptedActiveAssistant(msg, options);
  const userParsed = msg.role === "user"
    ? extractUserMessageAttachments(rawTextFromParts(msg.parts))
    : null;
  const rawText = msg.role === "system"
    ? noticeTextFromParts(msg.parts) ?? textFromParts(msg.parts)
    : msg.role === "assistant"
      ? assistantTextFromParts(msg.parts)
      : (userParsed?.text || undefined);
  const cleanedRawText =
    rawText && !isInterruptPlaceholderText(rawText)
      ? localizeReplyInlineSuffix(rawText)
      : undefined;
  const systemNotificationText =
    msg.role === "user" && cleanedRawText && !isSkillInvocationText(cleanedRawText)
      ? normalizeProcessNotificationText(cleanedRawText)
      : null;
  const reasoning = reasoningFromParts(msg.parts);
  const images = imagesFromParts(msg.parts);
  const rawBlocks = msg.role === "assistant"
    ? partsToBlocks(msg, { includeProgress })
    : undefined;
  const tools = rawBlocks
    ?.filter((block): block is Extract<AssistantTurnBlock, { type: "tool" }> => block.type === "tool")
    .map((block) => block.tool);

  // P0-01 / P0-02 / P0-11: 对 ui_messages 历史回放与实时流式消息统一应用系统边界句拦截。
  const boundaryNotice =
    msg.role !== "user" &&
    !msg.metadata?.compressedSummary &&
    !reasoning &&
    !images?.length &&
    !tools?.length &&
    (msg.status !== "streaming" ||
      msg.metadata?.displayKind === "failed_turn" ||
      msg.metadata?.displayKind === "content_refused")
      ? resolveSystemBoundaryNotice(rawText, msg.metadata?.displayKind)
      : null;

  const text = boundaryNotice ? boundaryNotice.text : (systemNotificationText ?? cleanedRawText);
  // Core 把 Skill 指令和后台进程/异步委派回执作为 user 上下文注入模型，但它不是用户在聊天框发送的
  // 内容。进入展示模型时归一为 system，避免污染用户气泡、轮次导航和动作栏。
  const displayRole = boundaryNotice || msg.metadata?.compressedSummary
    ? "system"
    : msg.role === "user" && (isSkillInvocationText(cleanedRawText) || systemNotificationText !== null)
      ? "system"
      : msg.role;
  const blocks = boundaryNotice
    ? undefined
    : resolveActiveAssistantFallbackBlocks(
        msg,
        rawBlocks,
        Boolean(text || reasoning || images?.length || tools?.length),
        options,
      );

  const metaRecord = msg.metadata as Record<string, unknown> | undefined;
  const userAttachments = displayRole === "user"
    ? resolveDisplayedUserAttachments({ extracted: userParsed?.attachments ?? [], clientAttachments: readMetadataUserAttachments(metaRecord), imageLabels: [...readMetadataStringList(metaRecord, "clientImageLabels"), ...(userParsed?.imageLabels ?? [])], hasRenderedImages: Boolean(images?.length) })
    : [];
  const preservedAttachmentMarkers = displayRole === "user"
    ? [...new Set([...readMetadataStringList(metaRecord, "clientAttachmentMarkers"), ...(userParsed?.preservedMarkers ?? [])])]
    : [];

  if (!text && !reasoning && !images?.length && !userAttachments.length && !tools?.length && !blocks?.length && !msg.metadata?.moa) {
    if (msg.status !== "streaming") settledChatMessageCache.set(msg, null);
    return null;
  }

  const rawPersistedId = msg.metadata?.persistedId;
  const rowId =
    typeof rawPersistedId === "number" && Number.isInteger(rawPersistedId)
      ? rawPersistedId
      : typeof rawPersistedId === "string" && /^\d+$/.test(rawPersistedId)
        ? Number(rawPersistedId)
        : undefined;

  const checkpoint = msg.metadata?.checkpoint ?? msg.metadata?.displayMetadata?.checkpoint ?? undefined;
  const rawClientAction = msg.metadata?.clientNoticeAction;
  const clientNoticeAction: ChatNoticeAction | undefined =
    rawClientAction &&
    typeof rawClientAction === "object" &&
    (rawClientAction as { kind?: unknown }).kind === "interrupt_and_switch_model" &&
    typeof (rawClientAction as { label?: unknown }).label === "string"
      ? (rawClientAction as Extract<ChatNoticeAction, { kind: "interrupt_and_switch_model" }>)
      : undefined;
  const noticeAction: ChatNoticeAction | undefined =
    msg.parts.find(
      (part): part is Extract<HermesMessagePart, { type: "notice" }> =>
        part.type === "notice" && Boolean(part.action),
    )?.action ?? clientNoticeAction;

  const result: ChatMessage = {
    id: msg.id,
    ...(rowId !== undefined ? { rowId } : {}),
    role: displayRole,
    createdAt: msg.createdAt,
    text,
    reasoning: boundaryNotice ? undefined : reasoning,
    images: boundaryNotice ? undefined : images,
    ...(userAttachments.length ? { attachments: userAttachments } : {}),
    ...(preservedAttachmentMarkers.length ? { preservedAttachmentMarkers } : {}),
    tools: !boundaryNotice && tools?.length ? tools : undefined,
    blocks,
    status: boundaryNotice ? (boundaryNotice.error ? "error" : "complete") : msg.status,
    error: boundaryNotice
      ? Boolean(boundaryNotice.error)
      : msg.status === "error" || messageHasErrorNotice(msg),
    stats: boundaryNotice ? undefined : deriveAssistantStats(msg),
    ...(checkpoint?.hash ? { checkpoint } : {}),
    ...(msg.metadata?.compacted ? { compacted: true } : {}),
    ...(msg.metadata?.compressedSummary ? { compressedSummary: true } : {}),
    ...(noticeAction ? { noticeAction } : {}),
    ...(msg.metadata?.moa ? { moa: msg.metadata.moa } : {}),
    ...(msg.metadata?.executedRoute ? { executedRoute: msg.metadata.executedRoute } : {}),
    ...(msg.metadata?.fallbackFrom ? { fallbackFrom: msg.metadata.fallbackFrom } : {}),
    ...(msg.metadata?.clientKind ? { clientKind: msg.metadata.clientKind } : {}),
  };
  if (msg.status !== "streaming") settledChatMessageCache.set(msg, result);
  return result;
}

export function hermesUIMessagesToChatMessages(messages: HermesUIMessage[], options?: ChatMessageProjectionOptions): ChatMessage[] {
  return sanitizeSteerMessages(messages)
    .map((message) => hermesUIMessageToChatMessage(message, options))
    .filter((message): message is ChatMessage => message !== null);
}

export function storedMessageToChatMessage(msg: SessionMessage): ChatMessage | null {
  const canonical = legacySessionMessageToHermesUIMessage(msg);
  return canonical ? hermesUIMessageToChatMessage(canonical) : null;
}

export function storedMessagesToChatMessages(messages: SessionMessage[]): ChatMessage[] {
  return hermesUIMessagesToChatMessages(legacySessionMessagesToHermesUIMessages(messages));
}
