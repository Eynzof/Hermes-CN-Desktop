import type {
  ClientKind,
  ExecutedRoute,
  FallbackFrom,
  HermesNoticeAction,
  MessageCheckpoint,
  MoaTurnMetadata,
} from "@hermes/protocol";
import type { AssistantTurnBlock, ImageEntry, ToolEntry } from "@/stores/chat";
import type { UserMessageAttachment } from "@/lib/user-attachments";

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
  executedRoute?: ExecutedRoute;
  fallbackFrom?: FallbackFrom | null;
}

export type ChatNoticeAction =
  | HermesNoticeAction
  | {
      kind: "interrupt_and_switch_model";
      label: string;
      model?: string;
    };

export interface ChatMessage {
  id: string;
  /** Durable SQLite message row id from Core (SessionMessage.id / persistedId). */
  rowId?: number;
  role: ChatRole;
  createdAt: number;
  text?: string;
  reasoning?: string;
  images?: ChatImageItem[];
  /** H367: structured file/directory/fallback-image attachments extracted from user messages. */
  attachments?: UserMessageAttachment[];
  /** H367: original wire attachment lines preserved for inline edit-resend fidelity. */
  preservedAttachmentMarkers?: string[];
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
  /** Optional interactive CTA attached to a system notice (e.g. open Checkpoints Drawer or switch model). */
  noticeAction?: ChatNoticeAction;
  /** H147/H167 MoA collaboration turn metadata (live stream & future Core history snapshot). */
  moa?: MoaTurnMetadata;
  /** H192 actual executed route reported on message.start / message.complete. */
  executedRoute?: ExecutedRoute;
  /** H192 non-null only when configured fallback_model/fallback_providers served the turn. */
  fallbackFrom?: FallbackFrom | null;
  /** H220 phase 2: client kind that submitted this message (e.g. "mobile"). */
  clientKind?: ClientKind;
}
