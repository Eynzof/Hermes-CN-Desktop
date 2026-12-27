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
import type { AssistantTurnBlock } from "@/stores/chat";
import { foldTurns, IDENTITY_KEYS, mergeByTurn, turnIdOf, type TurnMergeDeps } from "./turn-merge";
import type { AssistantMessageStats, ChatImageItem, ChatMessage, ChatToolItem } from "./chat-types";

type HermesToolPart = Extract<HermesMessagePart, { type: "tool" }>;
type HermesImagePart = Extract<HermesMessagePart, { type: "image" }>;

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

function normalizeContent(value: string | null | undefined): string | undefined {
  const text = stripHermesUiWorkspaceContext(value);
  return text ? text : undefined;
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

function imagePartToEntry(part: HermesImagePart): ChatImageItem {
  const record = part as Record<string, unknown>;
  const url =
    part.url ||
    part.src ||
    part.path ||
    part.data ||
    (typeof record.image_url === "string" ? record.image_url : undefined) ||
    (record.image_url && typeof record.image_url === "object"
      ? (record.image_url as Record<string, unknown>).url
      : undefined);
  const name = part.name || part.filename || part.file_name || (typeof url === "string" && !url.startsWith("data:")
    ? url.replace(/\\/g, "/").split("/").pop()
    : undefined);
  return {
    ...(typeof url === "string" && url ? { url } : {}),
    ...(part.alt || name ? { alt: part.alt || name } : {}),
    ...(part.title ? { title: part.title } : {}),
    ...(name ? { name } : {}),
    ...(part.mimeType || part.mime_type || part.mediaType || part.contentType || part.content_type
      ? { mimeType: part.mimeType || part.mime_type || part.mediaType || part.contentType || part.content_type }
      : {}),
  };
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
  if (typeof msg.finish_reason === "string" && msg.finish_reason) {
    metadata.finishReason = msg.finish_reason;
  }
  if (typeof msg.token_count === "number") {
    metadata.usage = { tokensTotal: msg.token_count };
  }
  return metadata;
}

const PROCESS_NOTIFICATION_RE = /^\[IMPORTANT: Background process\s+([\s\S]*?)\]$/;
const ANSI_RE = /\x1b\[[0-9;]*m/g;

function normalizeProcessNotificationText(text: string): string | null {
  const clean = text.replace(ANSI_RE, "").trim();
  const match = clean.match(PROCESS_NOTIFICATION_RE);
  if (!match) return null;
  return `后台进程通知：${match[1]}`;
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
  const delegationNotice = msg.role === "user" && msg.display_kind === "async_delegation_complete";
  const notificationText = delegationNotice ? text : msg.role === "user" ? normalizeProcessNotificationText(text ?? "") : null;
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

function mergeParts(currentParts: HermesMessagePart[], incomingParts: HermesMessagePart[]): HermesMessagePart[] {
  const parts = [...currentParts];

  for (const part of incomingParts) {
    const last = parts[parts.length - 1];
    if (part.type === "text" && last?.type === "text") {
      parts[parts.length - 1] = { ...last, text: `${last.text}\n\n${part.text}` };
      continue;
    }
    if (part.type === "reasoning" && last?.type === "reasoning") {
      parts[parts.length - 1] = { ...last, text: `${last.text}\n\n${part.text}` };
      continue;
    }
    parts.push(part);
  }

  return parts;
}

function mergeAssistantMessages(current: HermesUIMessage, incoming: HermesUIMessage): HermesUIMessage {
  return {
    ...current,
    status: current.status === "error" || incoming.status === "error" ? "error" : current.status,
    parts: mergeParts(current.parts, incoming.parts),
    metadata: mergeMessageMetadata(current.metadata, incoming.metadata, {
      persistedId: current.metadata?.persistedId ?? incoming.metadata?.persistedId,
    }),
  };
}

// Core 的 /steer（Desktop「立即发送」在工具执行中送达时）把用户消息追加在
// 这批工具最后一个结果的末尾："\n\nUser injection prompt: <text>"（见 Core
// agent/conversation_loop.py）。落库后它只存在于 tool 行里——重载历史时拆出
// 来，工具输出还原成原样，用户那句话还原成 steer part，排在该工具之后。
const STEER_INJECTION_MARKER = "\n\nUser injection prompt: ";

export function splitSteerInjections(content: string | null | undefined): {
  content: string | null | undefined;
  steers: string[];
} {
  if (typeof content !== "string") return { content, steers: [] };
  const index = content.indexOf(STEER_INJECTION_MARKER);
  if (index === -1) return { content, steers: [] };
  const steers = content
    .slice(index)
    .split(STEER_INJECTION_MARKER)
    .map((text) => text.replace(/^(?:User injection prompt:\s*)+/, "").trim())
    .filter(Boolean);
  return { content: content.slice(0, index), steers };
}

function steerParts(steers: string[]): HermesMessagePart[] {
  return steers.map((text) => ({ type: "steer", text }));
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
  if (response.ui_messages) return response.ui_messages;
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
      if (text) blocks.push({ type: "steer", text });
    }
  }

  return normalizeAssistantBlocks(blocks, options);
}

function textFromParts(parts: HermesMessagePart[]): string | undefined {
  const text = parts
    .filter((part): part is Extract<HermesMessagePart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("");
  return normalizeContent(text);
}

function reasoningFromParts(parts: HermesMessagePart[]): string | undefined {
  const reasoning = parts
    .filter((part): part is Extract<HermesMessagePart, { type: "reasoning" }> => part.type === "reasoning")
    .map((part) => part.text)
    .join("");
  return normalizeContent(normalizeReasoningText(reasoning));
}

function noticeTextFromParts(parts: HermesMessagePart[]): string | undefined {
  const text = parts
    .filter((part): part is Extract<HermesMessagePart, { type: "notice" }> => part.type === "notice")
    .map((part) => part.text)
    .join("\n\n");
  return normalizeContent(text);
}

function imagesFromParts(parts: HermesMessagePart[]): ChatImageItem[] | undefined {
  const images = parts
    .filter((part): part is HermesImagePart => part.type === "image")
    .map(imagePartToEntry);
  return images.length ? images : undefined;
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

function mergeMessageMetadata(
  base: HermesMessageMetadata | undefined,
  override: HermesMessageMetadata | undefined,
  forced?: Partial<HermesMessageMetadata>,
): HermesMessageMetadata | undefined {
  if (!base && !override && !forced) return undefined;
  const metadata: HermesMessageMetadata = {
    ...(base ?? {}),
    ...(override ?? {}),
    ...(forced ?? {}),
  };
  if (base?.usage || override?.usage) {
    metadata.usage = {
      ...(base?.usage ?? {}),
      ...(override?.usage ?? {}),
    };
  }
  if (base?.timing || override?.timing) {
    metadata.timing = {
      ...(base?.timing ?? {}),
      ...(override?.timing ?? {}),
    };
  }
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
    stats.apiCalls !== undefined ||
    stats.model !== undefined ||
    stats.costUsd !== undefined;

  return hasAny ? stats : undefined;
}

const settledChatMessageCache = new WeakMap<HermesUIMessage, ChatMessage | null>();

export function hermesUIMessageToChatMessage(msg: HermesUIMessage): ChatMessage | null {
  if (msg.status !== "streaming" && settledChatMessageCache.has(msg)) {
    return settledChatMessageCache.get(msg) ?? null;
  }
  const includeProgress = msg.status === "streaming";
  const text = msg.role === "system"
    ? noticeTextFromParts(msg.parts) ?? textFromParts(msg.parts)
    : textFromParts(msg.parts);
  // Core 把 Skill 指令作为 user 上下文注入模型，但它不是用户在聊天框发送的
  // 内容。进入展示模型时归一为 system，避免污染用户气泡、轮次导航和动作栏。
  const displayRole = msg.role === "user" && isSkillInvocationText(text)
    ? "system"
    : msg.role;
  const reasoning = reasoningFromParts(msg.parts);
  const images = imagesFromParts(msg.parts);
  const blocks = msg.role === "assistant"
    ? partsToBlocks(msg, { includeProgress })
    : undefined;
  const tools = blocks
    ?.filter((block): block is Extract<AssistantTurnBlock, { type: "tool" }> => block.type === "tool")
    .map((block) => block.tool);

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
  };
  if (msg.status !== "streaming") settledChatMessageCache.set(msg, result);
  return result;
}

export function hermesUIMessagesToChatMessages(messages: HermesUIMessage[]): ChatMessage[] {
  return messages
    .map(hermesUIMessageToChatMessage)
    .filter((message): message is ChatMessage => message !== null);
}

function comparableText(value: string | undefined): string {
  // Strip ALL whitespace (not just collapse) for canonical dedup
  // comparison. The two paths that produce assistant message text have
  // subtly different separators: `legacySessionMessagesToHermesUIMessages`
  // builds text parts that are non-adjacent (tools between turns) and
  // `textFromParts` joins them with `""`; the live streaming path can leave
  // adjacent text parts that `mergeParts` folds with `\n\n`. After
  // collapsing `\s+ -> " "` you still have a one-space gap on the live
  // side but a no-space seam on the stored side — `===` fails and the
  // dedup miss renders the same assistant twice. Removing whitespace
  // entirely makes both paths converge. See issue #11.
  return (value ?? "").replace(/\s+/g, "");
}

function looseComparableText(value: string | undefined): string {
  return comparableText(value)
    .replace(/[*_`~]/g, "")
    .replace(/[，。！？、：；,.!?:;"'“”‘’（）()[\]{}<>《》\-—–]/g, "")
    .toLowerCase();
}

function canonicalText(message: HermesUIMessage): string {
  return comparableText(normalizeContent(textFromParts(message.parts) ?? noticeTextFromParts(message.parts)));
}

function canonicalReasoning(message: HermesUIMessage): string {
  return comparableText(reasoningFromParts(message.parts));
}

function canonicalImages(message: HermesUIMessage): string {
  return comparableText(
    imagesFromParts(message.parts)
      ?.map((image) => [image.url, image.name, image.alt].filter(Boolean).join(" "))
      .join("\n"),
  );
}

function canonicalToolIdentityComparable(message: HermesUIMessage): string {
  return message.parts
    .filter((part): part is HermesToolPart => part.type === "tool")
    // 只看编号：落库的调用行可能只写着包装名 tool_call，实时事件给的是真实工具名。
    .map((tool) => tool.toolCallId)
    .join("|");
}

function hasInterruptedCompletion(message: HermesUIMessage, canonicalMessageText: string): boolean {
  if (message.metadata?.finishReason === "interrupted") return true;
  return canonicalMessageText.toLowerCase().includes("operationinterrupted:");
}

function isStaleInterruptedLiveMessage(
  live: HermesUIMessage,
  storedMessages: HermesUIMessage[],
): boolean {
  if (live.role !== "assistant") return false;
  if (!hasInterruptedCompletion(live, canonicalText(live))) return false;
  return storedMessages.some((stored) =>
    stored.role === "assistant" &&
    stored.createdAt >= live.createdAt &&
    !hasInterruptedCompletion(stored, canonicalText(stored)),
  );
}

// A reconnect / session.resume can re-stream a turn whose canonical copy is
// already persisted. Gateway events carry no stable turn id (see
// packages/protocol message.start/complete), so the reducer mints a fresh
// client id and a *duplicate* assistant bubble appears. While that replay is
// mid-stream it often has only tool calls and no text yet, so
// isSameCanonicalMessage (which needs a text match once the stored turn has
// text) can't match it, and isStaleInterruptedLiveMessage ignores it because a
// reconnect replay is not "interrupted" — that is the recurring duplicate.
//
// Drop it by matching tool-call IDENTITY (`toolCallId`) against a stored
// COMPLETE assistant turn it is a prefix of. toolCallId is a reliable replay
// discriminator: a replay re-sends the SAME tool ids, whereas a genuinely new
// turn mints new ones — so this won't drop a real follow-up turn. Mirrors how
// the official desktop lets the canonical stored turn win after completion.
function isReplayDuplicateLiveMessage(
  live: HermesUIMessage,
  storedMessages: HermesUIMessage[],
  sameTurn: (stored: HermesUIMessage, index: number) => boolean,
): boolean {
  if (live.role !== "assistant") return false;
  const liveTools = canonicalToolIdentityComparable(live);
  if (!liveTools) return false;
  const liveText = looseComparableText(canonicalText(live));
  return storedMessages.some((stored, index) => {
    if (!sameTurn(stored, index)) return false;
    if (stored.role !== "assistant" || stored.status !== "complete") return false;
    const storedTools = canonicalToolIdentityComparable(stored);
    if (!storedTools) return false;
    const toolsArePrefix = storedTools === liveTools || storedTools.startsWith(`${liveTools}|`);
    if (!toolsArePrefix) return false;
    // If the replay has already streamed some text, it must be a faithful
    // prefix of the stored canonical text — otherwise treat it as a genuinely
    // different turn and keep it.
    if (liveText) {
      const storedText = looseComparableText(canonicalText(stored));
      if (!storedText.startsWith(liveText)) return false;
    }
    return true;
  });
}

// A normally-completed agent turn is frequently persisted by the backend as
// SEVERAL assistant rows — leading commentary + a tool call, tool-only middle
// rows, then the final answer — whereas the live runtime consolidates the whole
// turn into ONE assistant message (a single `live-assistant-*` id). That single
// consolidated bubble's canonical text (commentary + final answer, concatenated)
// then exact-matches NEITHER the stored commentary row NOR the stored answer row,
// so isSameCanonicalMessage cannot merge it; it is not interrupted, and its tool
// identity spans the whole turn so it is not a prefix replay of any single stored
// row either. The un-matched live copy is appended, rendering the turn's text —
// including the final answer — a second time next to the stored rows.
//
// Recognize it: a COMPLETE, non-interrupted live assistant whose tool-call
// identity (`toolCallId`, backend-unique) is a contiguous run of the stored
// assistant rows' identities, and whose text is contained in those same rows'
// concatenated text, is already fully persisted — drop the live copy and let the
// canonical stored rows render (mirrors how completion lets the stored turn win).
function isSupersededByStoredTurn(
  live: HermesUIMessage,
  storedMessages: HermesUIMessage[],
): boolean {
  if (live.role !== "assistant" || live.status !== "complete") return false;
  // Only multi-step (tool-bearing) turns get split across rows; a plain-text
  // turn is one stored row and already dedupes via isSameCanonicalMessage.
  const liveTools = canonicalToolIdentityComparable(live);
  if (!liveTools) return false;
  // Interrupted replays are handled by isStaleInterruptedLiveMessage / superset.
  if (hasInterruptedCompletion(live, canonicalText(live))) return false;

  const storedAssistants = storedMessages.filter((message) => message.role === "assistant");
  const storedTools = storedAssistants
    .map((message) => canonicalToolIdentityComparable(message))
    .filter(Boolean)
    .join("|");
  // Every live tool call (unique ids) must already be persisted, in order.
  if (!storedTools.includes(liveTools)) return false;

  const liveText = looseComparableText(canonicalText(live));
  if (liveText) {
    const storedText = looseComparableText(
      storedAssistants.map((message) => canonicalText(message)).join(" "),
    );
    if (!storedText.includes(liveText)) return false;
  }
  return true;
}

function isInterruptedLiveSuperset(
  stored: HermesUIMessage,
  live: HermesUIMessage,
  storedText: string,
  liveText: string,
  storedImages: string,
  liveImages: string,
): boolean {
  if (!hasInterruptedCompletion(live, liveText)) return false;
  if ((storedImages || liveImages) && storedImages !== liveImages) return false;

  const storedTools = canonicalToolIdentityComparable(stored);
  const liveTools = canonicalToolIdentityComparable(live);
  if (!storedTools || storedTools !== liveTools) return false;

  if (!storedText) return true;
  return liveText.startsWith(storedText) && liveText.length > storedText.length;
}

function hasSamePersistedId(stored: HermesUIMessage, live: HermesUIMessage): boolean {
  const storedPersisted = stored.metadata?.persistedId;
  const livePersisted = live.metadata?.persistedId;
  return storedPersisted !== undefined && livePersisted !== undefined && storedPersisted === livePersisted;
}

function isCorruptedLiveCompletionSupersededByStored(
  stored: HermesUIMessage,
  live: HermesUIMessage,
): boolean {
  if (stored.role !== "assistant" || live.role !== "assistant") return false;
  if (stored.status !== "complete" || live.status !== "complete") return false;
  if (stored.metadata?.persistedId === undefined || live.metadata?.persistedId !== undefined) return false;

  const completedAt = live.metadata?.timing?.completedAt;
  if (typeof completedAt !== "number" || Math.abs(completedAt - stored.createdAt) > 5_000) return false;

  const storedText = looseComparableText(canonicalText(stored));
  const liveText = looseComparableText(canonicalText(live));
  if (!storedText || liveText.length <= storedText.length || !liveText.endsWith(storedText)) return false;

  return canonicalReasoning(stored) === canonicalReasoning(live) &&
    canonicalImages(stored) === canonicalImages(live) &&
    canonicalToolIdentityComparable(stored) === canonicalToolIdentityComparable(live);
}

/**
 * 稳定身份（P0-2：Core 在事件和落库行上都带 message_id）。相同即同一条，
 * 直接对齐、不做文本猜测。不同不能当否决：一条 live 回复可能跨多条落库
 * assistant 行（每行各有 message_id），合并后的历史消息只带第一行的 id。
 * 不同或任一边没有时，退回回合（turn_id / 提交边界）+ 工具 id 对齐。
 */
function sameStableMessage(stored: HermesUIMessage, live: HermesUIMessage): boolean | undefined {
  const storedId = stored.metadata?.messageId;
  const liveId = live.metadata?.messageId;
  if (!storedId || !liveId) return undefined;
  return storedId === liveId;
}

function isSameCanonicalMessage(stored: HermesUIMessage, live: HermesUIMessage): boolean {
  if (stored.id === live.id || hasSamePersistedId(stored, live)) return true;
  if (sameStableMessage(stored, live) === true) return true;
  if (stored.role !== live.role) return false;
  if (stored.metadata?.persistedId !== undefined && live.metadata?.persistedId !== undefined) return false;

  // Older Core runtimes could interleave a token batch with message.complete.
  // The reducer then appended the authoritative final text behind the corrupt
  // partial stream. Match that exact artifact to its persisted canonical row;
  // mergeMatchedMessage deliberately lets the stored text win below.
  if (isCorruptedLiveCompletionSupersededByStored(stored, live)) return true;

  const storedText = canonicalText(stored);
  const liveText = canonicalText(live);
  const storedReasoning = canonicalReasoning(stored);
  const liveReasoning = canonicalReasoning(live);
  const storedImages = canonicalImages(stored);
  const liveImages = canonicalImages(live);

  if (stored.role === "assistant") {
    // 工具身份守卫：toolCallId 是后端唯一的。两边都带工具调用而 id 集不同，
    // 必然是不同的回合——不能再进入下面的纯文本匹配。否则当多个回合的
    // assistant 文本完全相同时（委派/确认类模板化回复），早先回合的 stored
    // 行会吃掉后面回合的 live 消息：live 行顶替到早先位置（那一轮的工具卡
    // 凭空消失），真正对应的 stored 行落空后又整行追加（同一张工具卡双份）。
    // 只在双方都有工具身份时否决——live 流式早期还没有 tool part 的前缀
    // 匹配场景不受影响。
    const storedToolIdentity = canonicalToolIdentityComparable(stored);
    const liveToolIdentity = canonicalToolIdentityComparable(live);
    if (storedToolIdentity && liveToolIdentity && storedToolIdentity !== liveToolIdentity) {
      return false;
    }

    if (storedText || liveText) {
      if (storedText === liveText) return true;

      const storedLooseText = looseComparableText(storedText);
      const liveLooseText = looseComparableText(liveText);
      if (storedLooseText && liveLooseText && storedLooseText === liveLooseText) {
        return true;
      }

      if (isInterruptedLiveSuperset(stored, live, storedText, liveText, storedImages, liveImages)) {
        return true;
      }

      if (
        stored.status === "complete" &&
        live.status === "streaming" &&
        storedLooseText &&
        liveLooseText.length >= 4 &&
        storedLooseText.includes(liveLooseText)
      ) {
        return true;
      }

      return false;
    }
    if (storedImages || liveImages) return storedImages === liveImages;
    return Boolean(storedToolIdentity && storedToolIdentity === liveToolIdentity);
  }

  if (storedText === liveText && storedReasoning === liveReasoning && storedImages === liveImages) {
    return true;
  }

  // Core persists attached images as authoritative `@image:<gateway path>`
  // refs, while the optimistic desktop row holds the in-hand data URL and the
  // original filename. They represent the same current user turn even though
  // their image URLs differ. Match only near-simultaneous image turns with the
  // same visible caption; mergeMatchedMessage then keeps the richer live row.
  if (stored.role === "user" && storedImages && liveImages) {
    const promptBody = (message: HermesUIMessage) => comparableText(
      (normalizeContent(textFromParts(message.parts)) ?? "")
        .replace(/(?:^|\n)附件：[^\n]*$/, ""),
    );
    if (
      Math.abs(stored.createdAt - live.createdAt) <= 5_000 &&
      promptBody(stored) === promptBody(live)
    ) {
      return true;
    }
  }

  return false;
}

// The Core writes a tool-call row before the tool result or the final answer.
function toolSnapshotSource(stored: HermesUIMessage, live: HermesUIMessage): "live" | "stored" | undefined {
  if (stored.role !== "assistant" || live.role !== "assistant") return;
  if (live.status !== "streaming" && live.status !== "complete") return;
  const saved = stored.parts.filter((p): p is HermesToolPart => p.type === "tool");
  if (!saved.length) return;
  const active = live.parts.filter((p): p is HermesToolPart => p.type === "tool");
  if (saved.length > active.length || !saved.every((p, i) =>
    p.toolCallId && p.toolCallId === active[i]?.toolCallId)) return;
  const reason = stored.metadata?.finishReason;
  if (stored.status === "error" || hasInterruptedCompletion(stored, canonicalText(stored)) ||
      (reason && reason !== "tool_calls" && reason !== "function_call")) {
    return live.status === "streaming" ? "stored" : undefined;
  }
  // Completion can reach the window before the next history fetch. A cached
  // tool-stage page must not reappear beside that completed gateway reply.
  if (live.status === "complete" && reason !== "tool_calls" && reason !== "function_call" &&
      !saved.some(part => part.state === "running")) return;
  const savedText = looseComparableText(canonicalText(stored));
  if (looseComparableText(canonicalText(live)).startsWith(savedText)) return "live";
}

function mergeMatchedMessage(storedMessage: HermesUIMessage, liveMessage: HermesUIMessage, preferStored = false): HermesUIMessage {
  const storedCompletionWins = isCorruptedLiveCompletionSupersededByStored(
    storedMessage,
    liveMessage,
  );
  const liveWins = !preferStored && !storedCompletionWins && !(
    storedMessage.role === "assistant" &&
    storedMessage.status === "complete" &&
    liveMessage.status === "streaming"
  );
  const selected = liveWins ? liveMessage : storedMessage;
  const fallback = liveWins ? storedMessage : liveMessage;
  // A history snapshot may contain the call before Core saves its result.
  // Reconcile the tool independently from the choice of assistant text.
  const otherTools = new Map(
    fallback.parts.filter((part): part is HermesToolPart => part.type === "tool")
      .map((part) => [part.toolCallId, part] as const),
  );
  const parts = otherTools.size === 0 ? selected.parts : selected.parts.map((part) => {
    if (part.type !== "tool") return part;
    const other = otherTools.get(part.toolCallId);
    if (!other || other.state === "running") return part;
    if (part.state !== "running" && selected === storedMessage) return part;
    return { ...other, input: other.input ?? part.input, startedAt: other.startedAt ?? part.startedAt };
  });
  return {
    ...selected,
    parts,
    metadata: mergeMessageMetadata(fallback.metadata, selected.metadata, {
      persistedId: selected.metadata?.persistedId ?? fallback.metadata?.persistedId,
    }),
  };
}

function overlayMatches(stored: HermesMessagePart, live: HermesMessagePart): boolean {
  if (stored.type === "tool" && live.type === "tool") return stored.toolCallId === live.toolCallId;
  if (stored.type === "text" && live.type === "text") {
    const storedText = comparableText(stored.text);
    const liveText = comparableText(live.text);
    // live 正文可能还在流式输出（是落库正文的前缀），也可能空白略有出入。
    // resume 落在正文流中途时，live 只有后半截：落库正文包含它即视为已有。
    return Boolean(liveText) && (storedText.includes(liveText) || liveText.startsWith(storedText));
  }
  return false;
}

/**
 * 把「孤立的 live 续写」接到历史里正在进行的那条 assistant 后面。
 *
 * session.resume 会清空 live 运行时（resetChatSession）：回合进行中重新打开
 * 会话、F5、从别处切回来，之后的事件写进一条**没有对应 user 的** assistant。
 * 它只含回合的后半截，和历史里已经落库的前半截既不同文、工具集也不同，
 * 下面的常规合并对不上，于是同一个工具出现两次、正文跑到工具前后、一个
 * 回复裂成两个气泡，并且一直持续到回合结束（聊天窗口「顺序全乱」的根因）。
 *
 * 做法：以两边共有的、live 里最靠后的工具调用 id 为锚，历史 assistant 原样
 * 保留，只追加 live 里锚点之后、历史里还没有的部分。工具状态以较新的为准。
 * 没有共同工具（无法证明是同一回合）时不动，保持原有行为。
 */
function fresherTool(saved: HermesToolPart, fresher: HermesToolPart): HermesToolPart {
  return { ...fresher, input: fresher.input ?? saved.input, startedAt: fresher.startedAt ?? saved.startedAt };
}

function overlayLiveContinuation(stored: HermesUIMessage, live: HermesUIMessage): HermesUIMessage | null {
  const storedToolIds = new Set(
    stored.parts.flatMap((part) => (part.type === "tool" ? [part.toolCallId] : [])),
  );
  let anchor = -1;
  live.parts.forEach((part, index) => {
    if (part.type === "tool" && storedToolIds.has(part.toolCallId)) anchor = index;
  });
  if (anchor === -1) {
    // 续写里还没有工具（resume 发生在最后一批工具之后，正文正在流式输出）。
    if (live.parts.some((part) => part.type === "tool")) return null;
    // 历史里已经有的正文（含 resume 后只收到后半截的残片）不再重复追加。
    const storedTexts = stored.parts.flatMap((part) => (part.type === "text" ? [comparableText(part.text)] : []));
    const continuation = live.parts.filter((part) => {
      if (part.type !== "text") return true;
      const text = comparableText(part.text);
      return !text || !storedTexts.some((storedText) => storedText.includes(text));
    });
    const lastStoredPart = stored.parts.filter((part) => part.type !== "progress").at(-1);
    const fullyCovered = !continuation.some((part) => part.type === "text");
    const liveHasText = live.parts.some((part) => part.type === "text" && comparableText(part.text));
    // 两种情况能断定是同一回合：历史停在工具调用上（回合显然还没写完正文），
    // 或 live 的正文已经全部落库（回合刚结束，历史先到）。
    if (lastStoredPart?.type !== "tool" && !(fullyCovered && liveHasText)) return null;
    return {
      ...stored,
      status: live.status === "error" || stored.status === "error" ? "error" : live.status,
      parts: lastStoredPart?.type === "tool" ? [...stored.parts, ...continuation] : stored.parts,
      metadata: mergeMessageMetadata(stored.metadata, live.metadata, {
        persistedId: stored.metadata?.persistedId,
      }),
    };
  }
  const anchorId = (live.parts[anchor] as HermesToolPart).toolCallId;
  const storedAnchor = stored.parts.findIndex((part) => part.type === "tool" && part.toolCallId === anchorId);

  const liveTools = new Map(
    live.parts.flatMap((part) => (part.type === "tool" ? [[part.toolCallId, part] as const] : [])),
  );
  const base = stored.parts.map((part) => {
    if (part.type !== "tool") return part;
    const fresher = liveTools.get(part.toolCallId);
    return fresher && part.state === "running" && fresher.state !== "running" ? fresherTool(part, fresher) : part;
  });

  const storedTail = stored.parts
    .slice(storedAnchor + 1)
    .filter((part) => part.type === "text" || part.type === "tool");
  const appended: HermesMessagePart[] = [];
  let cursor = 0;
  let matching = true;
  for (const part of live.parts.slice(anchor + 1)) {
    if (part.type !== "text" && part.type !== "tool") {
      if (!matching || cursor >= storedTail.length) appended.push(part);
      continue;
    }
    if (matching && cursor < storedTail.length && overlayMatches(storedTail[cursor]!, part)) {
      // 历史里已有：工具若历史还在运行而 live 已完成，用 live 的结果。
      if (part.type === "tool") {
        const index = base.findIndex((item) => item.type === "tool" && item.toolCallId === part.toolCallId);
        const current = base[index];
        if (current?.type === "tool" && current.state === "running" && part.state !== "running") base[index] = fresherTool(current, part);
      }
      cursor += 1;
      continue;
    }
    matching = false;
    appended.push(part);
  }

  return {
    ...stored,
    status: live.status === "error" || stored.status === "error" ? "error" : live.status,
    parts: [...base, ...appended],
    metadata: mergeMessageMetadata(stored.metadata, live.metadata, {
      persistedId: stored.metadata?.persistedId,
    }),
  };
}

/**
 * 「立即发送」走 session.redirect 时，Core 在模型生成中途把补充消息落库为
 * 一条真正的 user 行（见 Core agent/conversation_loop.py
 * _apply_active_turn_redirect），之前已经显示的半截回复是它前面的 assistant
 * 行。live 侧同一句话是挂在当前回复里的 steer part。历史一旦含有这条 user
 * 行，就把 live 回复在该 steer 处拆成「前半段 assistant / user / 后半段
 * assistant」，交给下面的常规合并逐条对齐——否则两边各显示一份。
 * 工具执行中送达的 steer 不会落成 user 行（它在工具结果里，重载时由
 * splitSteerInjections 还原成 steer part），这里保持原样。
 */
export function expandPersistedSteers(
  stored: HermesUIMessage[],
  live: HermesUIMessage[],
): HermesUIMessage[] {
  if (!live.some((message) => message.parts.some((part) => part.type === "steer"))) return live;
  const storedUsers = stored
    .filter((message) => message.role === "user")
    .map((message) => ({ text: canonicalText(message), createdAt: message.createdAt }));
  const used = new Set<number>();
  // 返回落库那条 user 行的时间：合并结果按 createdAt 排序，拆出来的 user /
  // 后半段 assistant 必须排在前半段之后。
  const persistedAt = (text: string): number | undefined => {
    const comparable = comparableText(normalizeContent(text));
    const index = storedUsers.findIndex((candidate, at) => !used.has(at) && candidate.text === comparable);
    if (index === -1) return undefined;
    used.add(index);
    return storedUsers[index]!.createdAt;
  };

  return live.flatMap((message) => {
    if (message.role !== "assistant" || !message.parts.some((part) => part.type === "steer")) return [message];
    const out: HermesUIMessage[] = [];
    let segment: HermesMessagePart[] = [];
    let segmentIndex = 0;
    let segmentCreatedAt = message.createdAt;
    const pushAssistant = (status: HermesUIMessage["status"]) => {
      if (segment.length === 0) return;
      out.push({
        ...message,
        id: segmentIndex === 0 ? message.id : `${message.id}-after-steer-${segmentIndex}`,
        createdAt: segmentCreatedAt,
        status,
        parts: segment,
      });
      segment = [];
    };
    message.parts.forEach((part, index) => {
      const storedAt = part.type === "steer" ? persistedAt(part.text) : undefined;
      if (part.type !== "steer" || storedAt === undefined) {
        segment.push(part);
        return;
      }
      pushAssistant("complete");
      segmentIndex += 1;
      segmentCreatedAt = Math.max(storedAt, segmentCreatedAt);
      out.push({
        id: `${message.id}-steer-${index}`,
        sessionId: message.sessionId,
        role: "user",
        createdAt: segmentCreatedAt,
        status: "complete",
        parts: [{ type: "text", text: part.text }],
      });
    });
    pushAssistant(message.status);
    return out;
  });
}


// ─── 单一事实源：按回合归一的合并 ─────────────────────────────────────────
//
// 历史（stored）与实时（live）不再逐条做文本猜测，而是先按「回合」归一：
// 一个回合 = 一条 user + 其后直到下一条 user 的所有 assistant/其它消息。
//   1. 回合身份：live user 用 persistedId / historyBoundaryId（提交时记下的
//      历史边界）对上落库的 user 行；老快照没有边界时才退回文本匹配。
//   2. 回合内：toolCallId 是后端唯一键。live 是落库内容的超集（正常流式）
//      时以 live 为准；落库已写完且 live 内容全被覆盖时以落库为准——刷新
//      前后渲染完全一致；resume 后的孤立续写以共同的工具 id 为锚接在落库
//      内容后面。
//   3. 对不上任何回合的 live 回合按时间插入，不会和已有回合各显示一份。

interface MessageTurn {
  user?: HermesUIMessage;
  items: HermesUIMessage[];
}

function splitIntoTurns(messages: HermesUIMessage[]): { turns: MessageTurn[]; userIndexToTurn: Map<number, number> } {
  const turns: MessageTurn[] = [];
  const userIndexToTurn = new Map<number, number>();
  messages.forEach((message, index) => {
    if (message.role === "user") {
      userIndexToTurn.set(index, turns.length);
      turns.push({ user: message, items: [] });
      return;
    }
    if (turns.length === 0) turns.push({ items: [] });
    turns[turns.length - 1]!.items.push(message);
  });
  return { turns, userIndexToTurn };
}

function lastContentPart(message: HermesUIMessage): HermesMessagePart | undefined {
  return message.parts.filter((part) => part.type !== "progress").at(-1);
}

/** 落库的这条 assistant 已经写到最终正文（不是停在工具调用上）。 */
function isFinishedStoredAssistant(message: HermesUIMessage): boolean {
  if (message.role !== "assistant" || message.status === "streaming") return false;
  const reason = message.metadata?.finishReason;
  if (reason === "tool_calls" || reason === "function_call") return false;
  const last = lastContentPart(message);
  return last?.type === "text" && Boolean(comparableText(last.text));
}

/** live 的每个工具和每段正文都已经在落库消息里。 */
function isCoveredByStored(stored: HermesUIMessage, live: HermesUIMessage): boolean {
  const storedTools = new Set(stored.parts.flatMap((part) => (part.type === "tool" ? [part.toolCallId] : [])));
  if (live.parts.some((part) => part.type === "tool" && !storedTools.has(part.toolCallId))) return false;
  const storedText = looseComparableText(canonicalText(stored));
  return live.parts.every((part) => {
    if (part.type !== "text") return true;
    const text = looseComparableText(part.text);
    return !text || storedText.includes(text);
  });
}

function withLiveOutcome(merged: HermesUIMessage, live: HermesUIMessage): HermesUIMessage {
  // 错误只存在于实时流里（不入库）：落库内容胜出时也要保住错误状态。
  return live.status === "error" && merged.status !== "error" ? { ...merged, status: "error" } : merged;
}

/** 合并结果沿用 live 的 id：流式→完成→重新拉取历史，React key 不变、不重挂载。 */
function combineTurnAssistant(
  stored: HermesUIMessage,
  live: HermesUIMessage,
  mode: "first" | "identity" | "orphan" = "first",
): HermesUIMessage | null {
  const storedTurn = stored.metadata?.gatewayTurnId;
  const liveTurn = live.metadata?.gatewayTurnId;
  if (storedTurn && liveTurn && storedTurn !== liveTurn) return null;
  if (sameStableMessage(stored, live) === true) {
    // 同一条消息：落库已写完且 live 已结束时内容以落库为准，否则以 live 为准。
    const preferStored = isFinishedStoredAssistant(stored) && live.status !== "streaming";
    return withLiveOutcome(mergeMatchedMessage(stored, live, preferStored), live);
  }
  if (mode === "identity") {
    if (stored.id === live.id || hasSamePersistedId(stored, live) || isSameCanonicalMessage(stored, live)) {
      return mergeMatchedMessage(stored, live);
    }
    return null;
  }
  return combineTurnAssistantContent(stored, live, mode === "orphan");
}

/** 同一回合内的一条落库 assistant 与一条 live assistant；无法证明是同一内容时返回 null。 */
function combineTurnAssistantContent(stored: HermesUIMessage, live: HermesUIMessage, orphan: boolean): HermesUIMessage | null {
  if (stored.role !== "assistant" || live.role !== "assistant") {
    return isSameCanonicalMessage(stored, live) ? mergeMatchedMessage(stored, live) : null;
  }
  if (stored.id === live.id || hasSamePersistedId(stored, live)) return mergeMatchedMessage(stored, live);
  // 落库已写完，live 的内容全部落库：以落库为准（刷新前后完全一致）。
  // 身份与统计沿用 live（React key 稳定），内容用落库的。
  if (isFinishedStoredAssistant(stored) && live.status !== "streaming" && isCoveredByStored(stored, live)) {
    const persisted = mergeMatchedMessage(stored, live, true);
    const identity = mergeMatchedMessage(stored, live);
    return withLiveOutcome({ ...identity, parts: persisted.parts }, live);
  }
  // 孤立续写没有提问锚点：先按同一内容对齐（与旧行为一致）。
  if (orphan && isSameCanonicalMessage(stored, live)) return mergeMatchedMessage(stored, live);
  // 正常流式：live 拥有完整回合，落库只是它的前缀。
  const snapshot = toolSnapshotSource(stored, live);
  if (snapshot === "live") return live;
  if (snapshot) return mergeMatchedMessage(stored, live, true);
  if (isSameCanonicalMessage(stored, live)) return mergeMatchedMessage(stored, live);
  // resume 后的孤立续写：以共同工具 id 为锚接在落库内容之后。
  // 只有 resume 清空运行时后的孤立续写需要（同一回合内 live 本来就拥有整轮）。
  const overlay = orphan ? overlayLiveContinuation(stored, live) : null;
  if (overlay) return overlay;
  if (orphan && isCoveredByStored(stored, live)) {
    return withLiveOutcome(mergeMatchedMessage(stored, live, true), live);
  }
  return null;
}

/** 已证明属于同一回合的落库消息与 live 消息。 */
function mergeTurnItems(storedItems: HermesUIMessage[], liveItems: HermesUIMessage[]): HermesUIMessage[] {
  if (liveItems.length === 0) return storedItems;
  if (storedItems.length === 0) return liveItems;
  const merged = [...storedItems];
  const consumed = new Set<number>();
  const extras: HermesUIMessage[] = [];
  const firstStored = storedItems.findIndex((item) => item.role === "assistant");
  const firstLive = liveItems.findIndex((item) => item.role === "assistant");
  for (const [liveIndex, live] of liveItems.entries()) {
    // 没有线上回合编号时，只有提问之后的第一条回复能按结构证明是同一条；
    // 其余（后台续发的回复）只按身份/同一内容对齐。
    let placed = false;
    for (let index = merged.length - 1; index >= 0; index -= 1) {
      if (consumed.has(index)) continue;
      const candidate = merged[index]!;
      if (candidate.role !== live.role) continue;
      const structural = liveIndex === firstLive && index === firstStored;
      const combined = combineTurnAssistant(candidate, live, structural ? "first" : "identity");
      if (!combined) continue;
      merged[index] = combined;
      consumed.add(index);
      placed = true;
      break;
    }
    if (placed) continue;
    if (isStaleInterruptedLiveMessage(live, storedItems)) continue;
    if (isReplayDuplicateLiveMessage(live, storedItems, (saved) => {
      const savedTurn = saved.metadata?.gatewayTurnId;
      const activeTurn = live.metadata?.gatewayTurnId;
      return !(savedTurn && activeTurn && savedTurn !== activeTurn);
    })) continue;
    if (isSupersededByStoredTurn(live, storedItems)) continue;
    extras.push(live);
  }
  return [...merged, ...extras];
}

function turnMessages(turn: MessageTurn): HermesUIMessage[] {
  return turn.user ? [turn.user, ...turn.items] : turn.items;
}

function turnCreatedAt(turn: MessageTurn): number {
  return (turn.user ?? turn.items[0])?.createdAt ?? 0;
}

/**
 * 线上提问 → 历史提问的对应关系，键和值都是各自数组里的下标。
 * 找不到对应历史行的线上提问不在结果里。
 */
function matchLivePromptsToStored(stored: HermesUIMessage[], live: HermesUIMessage[]): Map<number, number> {
  const matches = new Map<number, number>();
  const prompts = [...live.entries()].filter(([, message]) => message.role === "user");
  // 提交时可见的最后一条历史：null 表示当时没有历史（-1），找不到也是 -1。
  const boundaryIndexOf = (boundaryId: unknown) =>
    boundaryId === null ? -1 : stored.findIndex((message) => message.id === boundaryId);
  const findStoredPrompt = (prompt: HermesUIMessage, accepts: (storedIndex: number) => boolean) =>
    stored.findIndex((message, storedIndex) =>
      message.role === "user" && accepts(storedIndex) && isSameCanonicalMessage(message, prompt));

  // 旧快照没有提交边界：从后往前按文本对齐，但不越过后一条提问的已知边界，
  // 因为第一条提问可能早于历史首次加载。
  let beforeStoredIndex = stored.length;
  for (const [index, prompt] of [...prompts].reverse()) {
    const boundaryId = prompt.metadata?.historyBoundaryId;
    if (boundaryId !== undefined) {
      beforeStoredIndex = Math.min(beforeStoredIndex, boundaryIndexOf(boundaryId) + 1);
      continue;
    }
    for (let storedIndex = beforeStoredIndex - 1; storedIndex >= 0; storedIndex--) {
      const candidate = stored[storedIndex]!;
      if (candidate.role !== "user" || !isSameCanonicalMessage(candidate, prompt)) continue;
      matches.set(index, storedIndex);
      beforeStoredIndex = storedIndex;
      break;
    }
  }

  // 有边界的提问从前往后对齐：几条排队或重复的提问可能共用同一个过时边界，
  // 要各自占用不同的历史行，只落库了一部分时也一样。
  let afterStoredIndex = -1;
  for (const [index, prompt] of prompts) {
    const boundaryId = prompt.metadata?.historyBoundaryId;
    if (boundaryId === undefined) {
      // 后一条提问的边界可能比这一条还旧（新对话里立刻得到回复），
      // 上一步就找不到它，这里再往后找一次。
      if (!matches.has(index)) {
        const claimed = new Set(matches.values());
        const found = findStoredPrompt(prompt, (at) => at > afterStoredIndex && !claimed.has(at));
        if (found >= 0) matches.set(index, found);
      }
      afterStoredIndex = matches.get(index) ?? afterStoredIndex;
      continue;
    }
    const boundaryIndex = boundaryIndexOf(boundaryId);
    // 历史不完整、缺了边界那一行时，文本相同也证明不了是同一条。
    if (boundaryId !== null && boundaryIndex < 0) continue;
    const found = findStoredPrompt(prompt, (at) => at > Math.max(afterStoredIndex, boundaryIndex));
    if (found < 0) continue;
    matches.set(index, found);
    afterStoredIndex = found;
  }

  // persistedId 是最强的身份：live user 已经知道自己落库的行。
  for (const [index, prompt] of prompts) {
    if (matches.has(index)) continue;
    const found = stored.findIndex((message) => message.role === "user" && hasSamePersistedId(message, prompt));
    if (found >= 0) matches.set(index, found);
  }
  return matches;
}

const TURN_MERGE_DEPS: TurnMergeDeps = {
  mergeWithoutIds: (stored, live) => mergeWithoutTurnIds(stored, live),
  mergePrompt: (stored, live) => mergeMatchedMessage(stored, live),
  samePrompt: (stored, live) => isSameCanonicalMessage(stored, live),
  mergeMetadata: mergeMessageMetadata,
  mergeAssistant: mergeAssistantMessages,
};

/**
 * 历史 + 实时 → 时间线。内核给了回合编号就只按编号合并（turn-merge.ts）；
 * 两边都没有编号（旧内核、别的平台写的会话）才按内容对齐。
 */
export function mergeHermesUIMessages(
  rawStored: HermesUIMessage[],
  rawLive: HermesUIMessage[],
): HermesUIMessage[] {
  if (rawLive.length === 0) return rawStored;
  if (rawStored.some(turnIdOf) || rawLive.some(turnIdOf)) return mergeByTurn(rawStored, rawLive, TURN_MERGE_DEPS);
  return mergeWithoutTurnIds(rawStored, rawLive);
}

function mergeWithoutTurnIds(
  rawStored: HermesUIMessage[],
  rawLive: HermesUIMessage[],
): HermesUIMessage[] {
  if (rawLive.length === 0) return rawStored;
  if (rawStored.length === 0) return rawLive;
  const stored = rawStored;
  const live = expandPersistedSteers(rawStored, rawLive);

  const storedTurnByLiveTurn = matchLivePromptsToStored(stored, live);
  const storedSplit = splitIntoTurns(stored);
  const liveSplit = splitIntoTurns(live);
  const turns = storedSplit.turns.map((turn) => ({ ...turn, items: [...turn.items] }));
  const looseLive: HermesUIMessage[] = [];
  const newTurns: MessageTurn[] = [];
  let claimedHead = false;

  liveSplit.turns.forEach((liveTurn, liveTurnIndex) => {
    if (!liveTurn.user) {
      // 没有 user 的 live 消息：resume 清空运行时后的续写，或后台补发的回复。
      // 它属于历史里最后一个回合（若能证明），否则逐条处理。
      if (liveTurnIndex === 0 && turns.length > 0) {
        const last = turns[turns.length - 1]!;
        const lastAssistant = last.items.map((item) => item.role).lastIndexOf("assistant");
        const remaining: HermesUIMessage[] = [];
        for (const item of liveTurn.items) {
          const target = lastAssistant === -1 ? undefined : last.items[lastAssistant];
          const combined = target && item.metadata?.persistedId === undefined ? combineTurnAssistant(target, item, "orphan") : null;
          if (combined) last.items[lastAssistant] = combined;
          else remaining.push(item);
        }
        looseLive.push(...remaining);
      } else {
        looseLive.push(...liveTurn.items);
      }
      return;
    }
    const liveUserIndex = live.indexOf(liveTurn.user);
    const storedUserIndex = storedTurnByLiveTurn.get(liveUserIndex);
    const storedTurnIndex = storedUserIndex === undefined ? undefined : storedSplit.userIndexToTurn.get(storedUserIndex);
    if (storedTurnIndex === undefined) {
      // 历史只拉到了这一轮的回复、还没有对应的 user 行（或 user 行尚未落库）：
      // 回复能证明是同一条时，live user 补位成这一轮的 user。
      const head = turns[0];
      if (head && !head.user && !claimedHead && liveTurn.items.some((item) =>
        head.items.some((candidate) => candidate.role === item.role && combineTurnAssistant(candidate, item)))) {
        claimedHead = true;
        head.user = liveTurn.user;
        head.items = mergeTurnItems(head.items, liveTurn.items);
        return;
      }
      newTurns.push(liveTurn);
      return;
    }
    const target = turns[storedTurnIndex]!;
    target.user = mergeMatchedMessage(target.user!, liveTurn.user);
    target.items = mergeTurnItems(target.items, liveTurn.items);
  });

  // 无回合归属的 live 消息：先按身份（id / persistedId / 同一内容）找落库行，
  // 找不到再丢掉已落库的重放/中断残片，剩下的才是真正的新消息。
  const allStoredItems = () => turns.flatMap((turn) => turn.items);
  for (const item of looseLive) {
    let placed = false;
    for (const turn of turns) {
      const index = turn.items.findIndex((candidate) =>
        candidate.id === item.id || hasSamePersistedId(candidate, item) || isSameCanonicalMessage(candidate, item));
      if (index === -1) continue;
      const candidate = turn.items[index]!;
      const snapshot = toolSnapshotSource(candidate, item);
      turn.items[index] = snapshot === "live" ? item : mergeMatchedMessage(candidate, item, snapshot === "stored");
      placed = true;
      break;
    }
    if (placed) continue;
    const storedItems = allStoredItems();
    if (isStaleInterruptedLiveMessage(item, storedItems)) continue;
    if (isReplayDuplicateLiveMessage(item, storedItems, (_saved, savedIndex) => {
      // 没有回合归属时只认最后一个回合（不跨回合吞掉新回复）。
      const lastTurnItems = turns.at(-1)?.items ?? [];
      return savedIndex >= storedItems.length - lastTurnItems.length;
    })) continue;
    if (isSupersededByStoredTurn(item, turns.at(-1)?.items ?? [])) continue;
    newTurns.push({ items: [item] });
  }

  // 新回合按时间插入（同一时刻 user 在前），历史回合保持原有顺序。
  const ordered: MessageTurn[] = [...turns];
  for (const turn of newTurns) {
    const at = turnCreatedAt(turn);
    let insertAt = ordered.length;
    while (insertAt > 0 && turnCreatedAt(ordered[insertAt - 1]!) > at) insertAt -= 1;
    ordered.splice(insertAt, 0, turn);
  }
  return ordered.flatMap(turnMessages);
}

export function storedMessageToChatMessage(msg: SessionMessage): ChatMessage | null {
  const canonical = legacySessionMessageToHermesUIMessage(msg);
  return canonical ? hermesUIMessageToChatMessage(canonical) : null;
}

export function storedMessagesToChatMessages(messages: SessionMessage[]): ChatMessage[] {
  return hermesUIMessagesToChatMessages(legacySessionMessagesToHermesUIMessages(messages));
}
