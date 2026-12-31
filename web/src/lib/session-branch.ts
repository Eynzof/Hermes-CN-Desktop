import type {
  HermesUIMessage,
  MessagesResponse,
  SessionSummary,
  SessionsResponse,
} from "@hermes/protocol";
import type { ChatMessage } from "@/components/chat/chat-types";
import {
  hermesUIMessageToChatMessage,
  hermesUIMessagesToChatMessages,
  messagesResponseToHermesUIMessages,
  sessionRowsToHermesUIMessages,
} from "@/components/chat/message-adapter";
import {
  findCompactionBoundaryIndex,
  isEditableUserMessage,
} from "@/lib/message-actions";

export interface SessionBranchMessage {
  role: "user" | "assistant";
  content: string;
  source: HermesUIMessage;
}

export interface SessionBranchCreateParams extends Record<string, unknown> {
  cols: 96;
  source: "desktop";
  parent_session_id: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  cwd?: string;
}

export function sessionBranchCreateParams(
  parentSessionId: string,
  cwd: string | null | undefined,
  messages: readonly SessionBranchMessage[],
): SessionBranchCreateParams {
  const cleanCwd = cwd?.trim();
  return {
    cols: 96,
    source: "desktop",
    parent_session_id: parentSessionId.trim(),
    messages: messages.map(({ content, role }) => ({ content, role })),
    ...(cleanCwd ? { cwd: cleanCwd } : {}),
  };
}

/**
 * Build the same copyable conversation spine as Core's official desktop:
 * visible user/assistant turns with text, excluding injected system records,
 * tool-only rows and empty messages.
 */
export function sessionBranchMessages(response: MessagesResponse): SessionBranchMessage[] {
  return (response.ui_messages ?? sessionRowsToHermesUIMessages(response.messages)).flatMap((source) => {
    const message = hermesUIMessageToChatMessage(source);
    const content = message?.text?.trim();
    if (!message || !content || (message.role !== "user" && message.role !== "assistant")) {
      return [];
    }
    return [{ role: message.role, content, source }];
  });
}

/** Re-key the copied transcript into the new live Gateway runtime bucket. */
export function branchRuntimeMessages(
  messages: readonly SessionBranchMessage[],
  sessionId: string,
): HermesUIMessage[] {
  return messages.map(({ source }, index) => ({
    ...source,
    // 复制出来的是新对话，不能带着原对话的回合编号与持久化行号。
    metadata: Object.fromEntries(
      Object.entries(source.metadata ?? {}).filter(
        ([key]) =>
          !["gatewayTurnId", "messageId", "clientMessageId", "turnOpen", "persistedId"].includes(key),
      ),
    ),
    id: `branch-${index + 1}-${source.id}`,
    sessionId,
    status: "complete",
  }));
}

function parsePositiveRowId(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw)) return Number(raw);
  return undefined;
}

/** 0-based active ordinal of `targetIndex` among post-compaction messages with the same role. */
export function computeSameRoleOrdinal(
  messages: readonly ChatMessage[],
  targetIndex: number,
  role: "user" | "assistant",
): number {
  const compactionBoundary = findCompactionBoundaryIndex(messages);
  let ordinal = 0;
  for (let i = compactionBoundary + 1; i < targetIndex && i < messages.length; i += 1) {
    const item = messages[i];
    if (!item || item.compacted) continue;
    if (role === "user" ? isEditableUserMessage(item) : item.role === role) {
      ordinal += 1;
    }
  }
  return ordinal;
}

/** Resolve a message's real SQLite `rowId` from persisted history using the same UI projection as timeline actions. */
export function resolveForkThroughRowId(
  response: MessagesResponse | undefined,
  target: {
    id?: string;
    role: "user" | "assistant";
    text?: string;
    sameRoleOrdinal?: number;
  },
): number | undefined {
  if (!response) return undefined;
  const projected = hermesUIMessagesToChatMessages(messagesResponseToHermesUIMessages(response));
  const compactionBoundary = findCompactionBoundaryIndex(projected);
  const sameRole = projected.filter(
    (msg, index) =>
      index > compactionBoundary &&
      !msg.compacted &&
      (target.role === "user" ? isEditableUserMessage(msg) : msg.role === target.role),
  );
  if (sameRole.length === 0) return undefined;

  if (target.id) {
    const byId = sameRole.find((msg) => msg.id === target.id);
    const idRow = parsePositiveRowId(byId?.rowId);
    if (idRow !== undefined) return idRow;
  }

  const wantText = target.text?.trim();
  if (wantText) {
    const matches = sameRole
      .map((msg, ordinal) => ({ ordinal, rowId: parsePositiveRowId(msg.rowId), text: msg.text?.trim() ?? "" }))
      .filter((entry) => entry.rowId !== undefined && entry.text === wantText);
    if (matches.length === 1) return matches[0]!.rowId;
    if (matches.length > 1 && target.sameRoleOrdinal !== undefined) {
      matches.sort(
        (a, b) => Math.abs(a.ordinal - target.sameRoleOrdinal!) - Math.abs(b.ordinal - target.sameRoleOrdinal!),
      );
      return matches[0]!.rowId;
    }
  }

  if (target.sameRoleOrdinal !== undefined && sameRole[target.sameRoleOrdinal]) {
    return parsePositiveRowId(sameRole[target.sameRoleOrdinal]!.rowId);
  }
  return undefined;
}

/** Build fallback branch messages when native `through_row_id` branching is unavailable. */
export function buildForkFallbackSpine(
  response: MessagesResponse | undefined,
  messages: readonly ChatMessage[],
  message: ChatMessage,
  messageIndex: number,
  parentId: string,
): SessionBranchMessage[] {
  const fullSpine = response ? sessionBranchMessages(response) : [];
  let sliced = fullSpine;
  if (fullSpine.length > 0) {
    const cutIndex = fullSpine.findIndex(
      (entry) =>
        (message.rowId !== undefined && entry.source.metadata?.persistedId === message.rowId) ||
        entry.source.id === message.id,
    );
    if (cutIndex >= 0) sliced = fullSpine.slice(0, cutIndex + 1);
  }
  if (sliced.length > 0) return sliced;
  const visiblePrefix = messages
    .slice(0, messageIndex + 1)
    .filter((item) => (item.role === "user" || item.role === "assistant") && item.text?.trim());
  if (visiblePrefix.length === 0) {
    throw new Error("当前消息之前没有可分叉的对话内容");
  }
  return visiblePrefix.map((item) => ({
    role: item.role as "user" | "assistant",
    content: item.text!.trim(),
    source: {
      id: item.id,
      sessionId: parentId,
      role: item.role as "user" | "assistant",
      createdAt: item.createdAt,
      status: "complete",
      parts: [{ type: "text", text: item.text!.trim() }],
    },
  }));
}

/** Keep a not-yet-persisted branch visible until its first real prompt lands. */
export function withOptimisticBranch(
  response: SessionsResponse | undefined,
  branch: SessionSummary,
): SessionsResponse | undefined {
  if (!response) return response;
  const existingIndex = response.sessions.findIndex((session) => session.id === branch.id);
  if (existingIndex >= 0) {
    const sessions = [...response.sessions];
    sessions[existingIndex] = { ...branch, ...sessions[existingIndex] };
    return { ...response, sessions };
  }
  return {
    ...response,
    sessions: [branch, ...response.sessions],
    total: response.total + 1,
  };
}
