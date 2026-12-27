import type { HermesNoticeAction, MessageCheckpoint, MoaTurnMetadata } from "@hermes/protocol";
import type { AssistantTurnBlock, ImageEntry, ToolEntry } from "@/stores/chat";

export type ChatRole = "user" | "assistant" | "system" | "tool";

export interface ChatToolItem extends ToolEntry {
  arguments?: Record<string, unknown>;
  images?: ChatImageItem[];
}

export type ChatImageItem = ImageEntry;

export interface AssistantMessageStats {
  ttftMs?: number;
  durationMs?: number;
  tokensTotal?: number;
  tokensInput?: number;
  tokensOutput?: number;
  tokensCompletion?: number;
  tokPerSec?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoningTokens?: number;
  costUsd?: number;
  model?: string;
  apiCalls?: number;
  finishReason?: string;
}

export interface ChatMessage {
  id: string;
  /** Durable SQLite message row id from Core (SessionMessage.id / persistedId). */
  rowId?: number;
  role: ChatRole;
  createdAt: number;
  text?: string;
  reasoning?: string;
  images?: ChatImageItem[];
  tools?: ChatToolItem[];
  blocks?: AssistantTurnBlock[];
  status?: "streaming" | "complete" | "error";
  title?: string;
  error?: boolean;
  stats?: AssistantMessageStats;
  /** Core P-190: pre-edit workspace checkpoint bound onto this user turn. */
  checkpoint?: MessageCheckpoint;
  /** Archived row from a prior compacted segment (cannot rewind across compaction boundary). */
  compacted?: boolean;
  /** Compression summary marker separating compacted history from active turns. */
  compressedSummary?: boolean;
  /** Optional interactive CTA attached to a system notice (e.g. open Checkpoints Drawer). */
  noticeAction?: HermesNoticeAction;
  /** H147/H167 MoA collaboration turn metadata (live stream & future Core history snapshot). */
  moa?: MoaTurnMetadata;
}
