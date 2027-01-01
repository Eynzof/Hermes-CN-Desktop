import type {
  HermesMessageMetadata,
  HermesMessagePart,
  HermesUIMessage,
} from "@hermes/protocol";
import { stripHermesUiWorkspaceContext } from "@/lib/composer-prompt";
import { mediaImagePath } from "@/lib/message-images";
import { normalizeReasoningText } from "@/lib/reasoning-filter";
import type { ChatImageItem } from "../chat-types";

export type HermesToolPart = Extract<HermesMessagePart, { type: "tool" }>;
export type HermesImagePart = Extract<HermesMessagePart, { type: "image" }>;

export function normalizeContent(value: string | null | undefined): string | undefined {
  const text = stripHermesUiWorkspaceContext(value);
  return text ? text : undefined;
}

/**
 * 规范化助手正文：不套用用户输入框附件/工作区剥离，完整保留段首全角空格
 * `U+3000`、`U+00A0`、行首代码缩进与代码块内连续空行。
 */
export function normalizeAssistantText(value: string | null | undefined): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  return /^[ \t\n\r\f]*$/.test(value) ? undefined : value;
}


function safeFileNameFromImageUrl(url: string): string | undefined {
  if (!url || url.startsWith("data:")) return undefined;
  const gatewayPath = mediaImagePath(url);
  const base = gatewayPath ?? (url.split(/[?#]/, 1)[0] ?? "");
  const file = base.replace(/\\/g, "/").split("/").filter(Boolean).pop()?.trim();
  return file || undefined;
}

export function imagePartToEntry(part: HermesImagePart): ChatImageItem {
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
  const name =
    part.name ||
    part.filename ||
    part.file_name ||
    (typeof url === "string" ? safeFileNameFromImageUrl(url) : undefined);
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


export function rawTextFromParts(parts: HermesMessagePart[]): string | undefined {
  const text = parts
    .filter((part): part is Extract<HermesMessagePart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("");
  return text ? text : undefined;
}

export function textFromParts(parts: HermesMessagePart[]): string | undefined {
  const text = rawTextFromParts(parts);
  return normalizeContent(text);
}

export function assistantTextFromParts(parts: HermesMessagePart[]): string | undefined {
  const text = parts
    .filter((part): part is Extract<HermesMessagePart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("");
  return normalizeAssistantText(text);
}

export function reasoningFromParts(parts: HermesMessagePart[]): string | undefined {
  const reasoning = parts
    .filter((part): part is Extract<HermesMessagePart, { type: "reasoning" }> => part.type === "reasoning")
    .map((part) => part.text)
    .join("");
  return normalizeContent(normalizeReasoningText(reasoning));
}

export function noticeTextFromParts(parts: HermesMessagePart[]): string | undefined {
  const text = parts
    .filter((part): part is Extract<HermesMessagePart, { type: "notice" }> => part.type === "notice")
    .map((part) => part.text)
    .join("\n\n");
  return normalizeContent(text);
}

export function imagesFromParts(parts: HermesMessagePart[]): ChatImageItem[] | undefined {
  const images = parts
    .filter((part): part is HermesImagePart => part.type === "image")
    .map(imagePartToEntry);
  return images.length ? images : undefined;
}


export function mergeMessageMetadata(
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
  if (!metadata.executedRoute && (base?.executedRoute || override?.executedRoute)) {
    metadata.executedRoute = override?.executedRoute ?? base?.executedRoute;
  }
  if (!metadata.fallbackFrom && (base?.fallbackFrom || override?.fallbackFrom)) {
    metadata.fallbackFrom = override?.fallbackFrom ?? base?.fallbackFrom;
  }
  return Object.keys(metadata).length > 0 ? metadata : undefined;
}


export function mergeParts(currentParts: HermesMessagePart[], incomingParts: HermesMessagePart[]): HermesMessagePart[] {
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

export function mergeAssistantMessages(current: HermesUIMessage, incoming: HermesUIMessage): HermesUIMessage {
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

import type { AssistantTurnBlock } from "@/stores/chat";

export function moaReferencePartToBlock(
  part: Extract<HermesMessagePart, { type: "moa_reference" }>,
): Extract<AssistantTurnBlock, { type: "moa_reference" }> | null {
  const text = normalizeContent(part.text) ?? "";
  const isDegraded =
    part.status === "failed" || part.status === "skipped" || Boolean(part.error);
  if (!text && !isDegraded) return null;
  return {
    type: "moa_reference",
    label: part.label,
    text,
    index: part.index,
    count: part.count,
    ...(part.provider !== undefined ? { provider: part.provider } : {}),
    ...(part.model !== undefined ? { model: part.model } : {}),
    ...(part.reasoning_effort !== undefined ? { reasoningEffort: part.reasoning_effort } : {}),
    ...(part.duration_ms !== undefined ? { durationMs: part.duration_ms } : {}),
    ...(part.output_tokens !== undefined ? { outputTokens: part.output_tokens } : {}),
    ...(part.status !== undefined ? { status: part.status } : {}),
    ...(part.error !== undefined ? { error: part.error } : {}),
  };
}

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

