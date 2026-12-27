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
  extractHermesImageDirectivePaths,
  stripHermesUiWorkspaceContext,
} from "@/lib/composer-prompt";
import {
  dedupeImageParts,
  extractImagePartsFromUnknown,
  imagePartFromSource,
} from "@/lib/message-images";
import { stableTextHash, type UiTurnStats } from "@/lib/ui-store";
import { isSkillInvocationText } from "@/lib/skill-invocation";
import { normalizeProcessNotificationText } from "./system-notifications";
import type { AssistantTurnBlock } from "@/stores/chat";
import { foldTurns, IDENTITY_KEYS, sanitizeSteerMessages, turnIdOf } from "./turn-merge";
import type { AssistantMessageStats, ChatImageItem, ChatMessage, ChatToolItem } from "./chat-types";
import {
  imagePartToEntry,
  imagesFromParts,
  mergeAssistantMessages,
  mergeMessageMetadata,
  mergeParts,
  normalizeContent,
  noticeTextFromParts,
  reasoningFromParts,
  splitSteerInjections,
  textFromParts,
  type HermesImagePart,
  type HermesToolPart,
} from "./adapter/part-helpers";
import { expandPersistedSteers, mergeHermesUIMessages } from "./adapter/merge-messages";
import { isInterruptedActiveAssistant, resolveActiveAssistantFallbackBlocks, type ChatMessageProjectionOptions } from "./adapter/active-progress";

export { expandPersistedSteers, mergeHermesUIMessages, splitSteerInjections };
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

const HERMES_UI_IMAGE_BLOCK_RE = /\[Hermes UI Image\]\nname=([^\n]*)\ndescription:\n([\s\S]*?)\n\[\/Hermes UI Image\]/g;
const IMAGE_FALLBACK_RE = /\[You can examine it with vision_analyze using image_url: ([^\]\n]+)\]/g;
const IMAGE_ATTACHED_AT_RE = /\[Image attached at:\s*([^\]\n]+)\]/g;

function parseJsonContent(value: string | null | undefined): unknown | undefined {
  const text = value?.trim();
  if (!text || !/^[{[]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function imagePartsFromMessageImages(images: SessionMessage["images"]): HermesImagePart[] {
  if (!images?.length) return [];
  return dedupeImageParts(images.flatMap((image, index) => {
    const part = imagePartFromSource(image, `image-${index + 1}`);
    return part ? [part] : [];
  }));
}

function imagePartsFromTransportText(text: string | null | undefined): HermesImagePart[] {
  if (!text) return [];
  const parts: HermesImagePart[] = [];
  const imageBlockLabels = [...text.matchAll(HERMES_UI_IMAGE_BLOCK_RE)]
    .map((match) => match[1]?.trim())
    .filter((label): label is string => Boolean(label));

  extractHermesImageDirectivePaths(text).forEach((path, index) => {
    const part = imagePartFromSource(path, imageBlockLabels[index]);
    if (part) parts.push(part);
  });

  for (const match of text.matchAll(IMAGE_FALLBACK_RE)) {
    const path = match[1]?.trim();
    if (!path) continue;
    const part = imagePartFromSource(path);
    if (part) parts.push(part);
  }

  for (const match of text.matchAll(IMAGE_ATTACHED_AT_RE)) {
    const path = match[1]?.trim();
    if (!path) continue;
    const part = imagePartFromSource(path);
    if (part) parts.push(part);
  }

  for (const match of text.matchAll(HERMES_UI_IMAGE_BLOCK_RE)) {
    const name = match[1]?.trim();
    const description = match[2]?.trim();
    if (/^\[User attached image: [^\]\n]+\]$/.test(description ?? "")) {
      continue;
    }
    const extracted = extractImagePartsFromUnknown(description);
    if (extracted.length) {
      parts.push(...extracted.map((part) => ({
        ...part,
        ...(name ? { name, alt: part.alt || name } : {}),
      })));
      continue;
    }
  }

  return dedupeImageParts(parts);
}

function textAndImagesFromStructuredContent(content: string | null | undefined): {
  text?: string;
  images: HermesImagePart[];
} {
  const parsed = parseJsonContent(content);
  if (parsed === undefined) {
    return {
      text: content ?? undefined,
      images: imagePartsFromTransportText(content),
    };
  }

  const textParts: string[] = [];
  const imageParts: HermesImagePart[] = [];
  const visit = (value: unknown) => {
    if (typeof value === "string") {
      textParts.push(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (typeof record.text === "string") textParts.push(record.text);
    if (typeof record.content === "string" && record.type === "text") textParts.push(record.content);
    const direct = imagePartFromSource(record);
    if (direct && (
      record.type === "image" ||
      record.type === "image_url" ||
      record.type === "input_image" ||
      record.type === "output_image" ||
      record.is_image === true
    )) {
      imageParts.push(direct);
    } else {
      imageParts.push(...extractImagePartsFromUnknown(record));
    }
  };

  visit(parsed);
  const images = dedupeImageParts([
    ...imageParts,
    ...imagePartsFromTransportText(content),
  ]);
  if (!textParts.length && !images.length) return { text: content ?? undefined, images: [] };
  return {
    text: textParts.join("\n").trim() || undefined,
    images,
  };
}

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
  if (identity.turn_open === true) metadata.turnOpen = true;
  if (typeof identity.display_kind === "string" && identity.display_kind) metadata.displayKind = identity.display_kind;
  const checkpoint = msg.display_metadata?.checkpoint ?? msg.checkpoint ?? undefined;
  if (msg.display_metadata) metadata.displayMetadata = msg.display_metadata;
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

export function legacySessionMessageToHermesUIMessage(msg: SessionMessage): HermesUIMessage | null {
  const createdAt = msg.timestamp ? msg.timestamp * 1000 : Date.now();

  if (!RENDERABLE_LEGACY_ROLES.has(msg.role)) return null;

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

  const content = textAndImagesFromStructuredContent(msg.content);
  const text = normalizeContent(content.text);
  const taggedNotice =
    msg.role === "user" &&
    (msg.display_kind === "async_delegation_complete" || msg.display_kind === "process_complete");
  const normalizedProcessNotice = msg.role === "user" ? normalizeProcessNotificationText(text ?? "") : null;
  const notificationText = normalizedProcessNotice ?? (taggedNotice ? text : null);
  const reasoning = normalizeContent(
    normalizeReasoningText(msg.reasoning_content ?? msg.reasoning ?? undefined),
  );
  const tools = parseToolCalls(msg.tool_calls, createdAt);
  // 一行 assistant 的真实顺序：先推理，再正文，最后才发起工具调用。
  // 旧实现把推理排在正文之后，重载后每一步都变成「正文 → 推理 → 工具」。
  const parts: HermesMessagePart[] = [];
  if (reasoning) parts.push({ type: "reasoning", text: reasoning });
  if (text) parts.push({ type: "text", text });
  parts.push(...dedupeImageParts([
    ...content.images,
    ...imagePartsFromMessageImages(msg.images),
  ]));
  tools.forEach((tool) => parts.push(tool));

  if (!parts.length) return null;

  // role was narrowed by RENDERABLE_LEGACY_ROLES + the "tool" early-return
  // above; the remaining values are exactly user/assistant/system.
  return {
    id: `stored-${msg.id}`,
    sessionId: msg.session_id,
    role: notificationText ? "system" : msg.role as "user" | "assistant" | "system",
    createdAt,
    status: msg.finish_reason === "error" ? "error" : "complete",
    parts: notificationText ? [{ type: "notice", level: "system", text: notificationText }] : parts,
    metadata: legacyMetadata(msg),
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

function mergeToolResult(messages: HermesUIMessage[], msg: SessionMessage, steers: string[] = []): boolean {
  const completedAt = msg.timestamp ? msg.timestamp * 1000 : Date.now();
  const output = normalizeContent(msg.content);

  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = messages[messageIndex];
    if (message.role !== "assistant" || !message.parts.length) continue;

    const toolIndex = message.parts.findIndex((part) => {
      if (part.type !== "tool") return false;
      if (msg.tool_call_id) return part.toolCallId === msg.tool_call_id;
      if (msg.tool_name) return part.state === "running" && part.name === msg.tool_name;
      return part.state === "running";
    });
    if (toolIndex === -1) continue;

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
      if (mergeToolResult(result, msg, steers)) continue;
      const fallback = legacySessionMessageToHermesUIMessage(msg);
      if (fallback) {
        result.push(steers.length ? { ...fallback, parts: [...fallback.parts, ...steerParts(steers)] } : fallback);
      }
      continue;
    }

    const next = legacySessionMessageToHermesUIMessage(msg);
    if (!next) continue;

    const last = result[result.length - 1];
    if (next.role === "assistant" && last?.role === "assistant" && turnIdOf(next) === turnIdOf(last)) {
      result[result.length - 1] = mergeAssistantMessages(last, next);
    } else {
      result.push(next);
    }
  }

  return result;
}

export function messagesResponseToHermesUIMessages(response: MessagesResponse | undefined): HermesUIMessage[] {
  if (!response) return [];
  if (response.ui_messages) return sanitizeSteerMessages(response.ui_messages);
  return legacySessionMessagesToHermesUIMessages(response.messages);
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
      const text = normalizeContent(part.text);
      if (text) blocks.push({ type: "text", text });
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
      const text = normalizeContent(part.text);
      if (text) {
        blocks.push({
          type: "moa_reference",
          label: part.label,
          text,
          index: part.index,
          count: part.count,
        });
      }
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

function statsHashFromMessage(message: HermesUIMessage): string | undefined {
  const toolText = message.parts
    .filter((part): part is HermesToolPart => part.type === "tool")
    .map((tool) => `${tool.name}\n${displayUnknown(tool.output) ?? ""}`)
    .join("\n");
  return stableTextHash([
    textFromParts(message.parts),
    reasoningFromParts(message.parts),
    imagesFromParts(message.parts)
      ?.map((image) => [image.url, image.name, image.alt].filter(Boolean).join(" "))
      .join("\n"),
    toolText,
  ].filter(Boolean).join("\n"));
}

function metadataFromTurnStats(stat: UiTurnStats): HermesMessageMetadata | undefined {
  const metadata: HermesMessageMetadata = { ...(stat.metadata ?? {}) };
  // 统计只补用量和耗时，不能改写这条消息属于哪个回合。
  for (const key of IDENTITY_KEYS) delete metadata[key];
  const usage: NonNullable<HermesMessageMetadata["usage"]> = {};
  const timing: NonNullable<HermesMessageMetadata["timing"]> = {};

  if (typeof stat.tokensInput === "number") usage.tokensInput = stat.tokensInput;
  if (typeof stat.tokensOutput === "number") usage.tokensOutput = stat.tokensOutput;
  if (typeof stat.tokensTotal === "number") usage.tokensTotal = stat.tokensTotal;
  if (typeof stat.cacheRead === "number") usage.cacheRead = stat.cacheRead;
  if (typeof stat.cacheWrite === "number") usage.cacheWrite = stat.cacheWrite;
  const reasoning = stat.reasoningTokens ?? (stat.metadata as { turnUsage?: { reasoning?: unknown } } | undefined)?.turnUsage?.reasoning;
  if (typeof reasoning === "number") usage.reasoningTokens = reasoning;
  if (typeof stat.apiCalls === "number") usage.apiCalls = stat.apiCalls;
  if (typeof stat.contextUsed === "number") usage.contextUsed = stat.contextUsed;
  if (typeof stat.contextMax === "number") usage.contextMax = stat.contextMax;

  if (typeof stat.startedAt === "number") timing.startedAt = stat.startedAt;
  if (typeof stat.firstTokenAt === "number") timing.firstTokenAt = stat.firstTokenAt;
  if (typeof stat.completedAt === "number") timing.completedAt = stat.completedAt;
  if (typeof stat.ttftMs === "number") timing.ttftMs = stat.ttftMs;
  if (typeof stat.durationMs === "number") timing.durationMs = stat.durationMs;

  if (Object.keys(usage).length > 0) {
    metadata.usage = { ...metadata.usage, ...usage };
  }
  if (Object.keys(timing).length > 0) {
    metadata.timing = { ...metadata.timing, ...timing };
  }
  if (!metadata.model && stat.model) metadata.model = stat.model;
  if (!metadata.finishReason && stat.finishReason) metadata.finishReason = stat.finishReason;
  if (metadata.costUsd === undefined && typeof stat.costUsd === "number") metadata.costUsd = stat.costUsd;
  if (!metadata.costStatus && stat.costStatus) metadata.costStatus = stat.costStatus;

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

export function attachTurnStatsMetadata(
  messages: HermesUIMessage[],
  stats: UiTurnStats[],
): HermesUIMessage[] {
  if (stats.length === 0) return messages;

  // 两遍匹配：第一遍让所有 contentHash 精确命中先占住统计，第二遍才用
  // turnIndex 给未命中的消息兜底。单遍"逐条 hash→index 回退"会让靠前消息
  // 的 index 兜底抢走本属于靠后消息的 hash 精确命中——历史合并重排后统计
  // 就贴错了消息（用户看到的"TTFT 时有时无"成因之一）。
  const used = new Set<number>();
  const statByMessage = new Map<number, number>();
  const statTurn = (stat: UiTurnStats) => stat.metadata?.gatewayTurnId;

  // 有回合编号就只按编号对。序号和哈希只留给没有编号的旧数据：对话里插过一次话，
  // 历史和实时的序号就会错开，后面每一条都会贴到别的回合上。
  messages.forEach((message, messageIndex) => {
    const turn = turnIdOf(message);
    if (message.role !== "assistant" || !turn) return;
    const statIndex = stats.findIndex((stat, index) => !used.has(index) && statTurn(stat) === turn);
    if (statIndex === -1) return;
    used.add(statIndex);
    statByMessage.set(messageIndex, statIndex);
  });

  messages.forEach((message, messageIndex) => {
    if (message.role !== "assistant" || statByMessage.has(messageIndex)) return;
    const hash = statsHashFromMessage(message);
    if (!hash) return;
    const statIndex = stats.findIndex(
      (stat, index) => !used.has(index) && stat.contentHash === hash &&
        !(turnIdOf(message) && statTurn(stat)),
    );
    if (statIndex !== -1) {
      used.add(statIndex);
      statByMessage.set(messageIndex, statIndex);
    }
  });

  // turnIndex 兜底按"回合"计数：一个回合 = 一段连续的 assistant 消息（回合之间
  // 隔着 user 消息）。写入侧 turnIndex 是在 live 空间打的——那里整回合被合并成
  // 一条 assistant 消息——所以当后端把一个回合拆成多条 stored 行（ui_messages
  // 路径不做合并）时，该回合的 TTFT/tokens/成本要落到这段的**最后一条**（最终
  // 答复）行，而不是开场白行；逐条 assistant 序号兜底会把统计贴到开场白上。
  // contentHash 精确命中仍优先（上一遍已占住）。
  let turnOrdinal = 0;
  messages.forEach((message, messageIndex) => {
    if (message.role !== "assistant") return;
    if (messages[messageIndex - 1]?.role !== "assistant") turnOrdinal += 1;
    const endsTurn = messages[messageIndex + 1]?.role !== "assistant";
    if (!endsTurn || statByMessage.has(messageIndex) || turnIdOf(message)) return;
    const ordinal = turnOrdinal;
    const statIndex = stats.findIndex(
      (stat, index) => !used.has(index) && stat.turnIndex === ordinal && !statTurn(stat),
    );
    if (statIndex !== -1) {
      used.add(statIndex);
      statByMessage.set(messageIndex, statIndex);
    }
  });

  return messages.map((message, messageIndex) => {
    const statIndex = statByMessage.get(messageIndex);
    if (statIndex === undefined) return message;
    const metadata = metadataFromTurnStats(stats[statIndex]!);
    if (!metadata) return message;
    return {
      ...message,
      metadata: mergeMessageMetadata(message.metadata, metadata),
    };
  });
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
  const includeProgress = msg.status === "streaming" && !isInterruptedActiveAssistant(msg, options);
  const rawText = msg.role === "system"
    ? noticeTextFromParts(msg.parts) ?? textFromParts(msg.parts)
    : textFromParts(msg.parts);
  const systemNotificationText =
    msg.role === "user" && rawText && !isSkillInvocationText(rawText)
      ? normalizeProcessNotificationText(rawText)
      : null;
  const text = systemNotificationText ?? rawText;
  // Core 把 Skill 指令和后台进程/异步委派回执作为 user 上下文注入模型，但它不是用户在聊天框发送的
  // 内容。进入展示模型时归一为 system，避免污染用户气泡、轮次导航和动作栏。
  const displayRole =
    msg.role === "user" && (isSkillInvocationText(rawText) || systemNotificationText !== null)
      ? "system"
      : msg.role;
  const reasoning = reasoningFromParts(msg.parts);
  const images = imagesFromParts(msg.parts);
  const rawBlocks = msg.role === "assistant"
    ? partsToBlocks(msg, { includeProgress })
    : undefined;
  const tools = rawBlocks
    ?.filter((block): block is Extract<AssistantTurnBlock, { type: "tool" }> => block.type === "tool")
    .map((block) => block.tool);
  const blocks = resolveActiveAssistantFallbackBlocks(msg, rawBlocks, Boolean(text || reasoning || images?.length || tools?.length), options);

  if (!text && !reasoning && !images?.length && !tools?.length && !blocks?.length) {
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
  const noticeAction = msg.parts.find(
    (part): part is Extract<HermesMessagePart, { type: "notice" }> =>
      part.type === "notice" && Boolean(part.action),
  )?.action;

  const result: ChatMessage = {
    id: msg.id,
    ...(rowId !== undefined ? { rowId } : {}),
    role: displayRole,
    createdAt: msg.createdAt,
    text,
    reasoning,
    images,
    tools: tools?.length ? tools : undefined,
    blocks,
    status: msg.status,
    error: msg.status === "error" || messageHasErrorNotice(msg),
    stats: deriveAssistantStats(msg),
    ...(checkpoint?.hash ? { checkpoint } : {}),
    ...(msg.metadata?.compacted ? { compacted: true } : {}),
    ...(msg.metadata?.compressedSummary ? { compressedSummary: true } : {}),
    ...(noticeAction ? { noticeAction } : {}),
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
