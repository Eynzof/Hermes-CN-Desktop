import type { ChatMessage } from "@/components/chat/chat-types";
import type { ConfirmDialogSpec } from "@/components/ui/confirm-dialog";
import { GatewayRpcError } from "@/lib/gateway-client";
import { isSkillInvocationText } from "@/lib/skill-invocation";
import { parseTeammateIncoming } from "@/lib/bots/teammate-messages";

export interface MessageActionCapabilities {
  edit: boolean;
  regenerate: boolean;
  fork: boolean;
  rewind: boolean;
}

export const DEFAULT_MESSAGE_ACTION_CAPABILITIES: MessageActionCapabilities = {
  edit: true,
  regenerate: true,
  fork: true,
  rewind: true,
};

export interface MessageActionPlan {
  /** User message: edit & resend via `session.edit`. */
  canEdit: boolean;
  /** Number of messages following this user message that editing will truncate. */
  editTruncatesMessages: number;
  /** Assistant message: regenerate via `session.regenerate` (last) or `session.edit` (earlier). */
  canRegenerate: boolean;
  /** True when regenerating this assistant uses `session.regenerate` (last turn). */
  regenerateIsLastTurn: boolean;
  /** Preceding user message used when regenerating an earlier assistant turn via `session.edit`. */
  regenerateSourceUser?: ChatMessage;
  /** Number of subsequent user turns discarded when regenerating an earlier assistant turn. */
  regenerateDiscardsTurns: number;
  /** User or assistant message: fork new branch session up through this message. */
  canFork: boolean;
  /** Assistant message: rewind via `session.undo({ turns })`. */
  canRewind: boolean;
  /** Turns count to pass to `session.undo`. */
  rewindTurns: number;
  /** True when rewinding keeps up through this assistant and drops later turns; false when undoing the last turn. */
  rewindKeepsCurrentTurn: boolean;
  rewindLabel: string;
}

/** True when `message` is an actual user-authored turn (not injected skill/teammate record). */
export function isEditableUserMessage(message: ChatMessage): boolean {
  if (message.role !== "user") return false;
  if (isSkillInvocationText(message.text)) return false;
  if (parseTeammateIncoming(message.text)) return false;
  return true;
}

/**
 * Detect whether a gateway RPC failure indicates that the connected Core does not
 * implement the method (JSON-RPC -32601 / method not found / HTTP 404 / 501).
 */
export function isMethodUnsupportedError(error: unknown): boolean {
  if (error instanceof GatewayRpcError && error.code === -32601) return true;
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return /method not found|unknown method|-32601|not implemented|HTTP 404|HTTP 501/i.test(raw);
}

/** Detect whether `session.branch` rejected `through_row_id` / `before_row_id` (older Core). */
export function isUnsupportedBranchParamError(error: unknown): boolean {
  if (isMethodUnsupportedError(error)) return true;
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return /unknown (?:field|param)|extra_forbidden|unexpected keyword|before_row_id|through_row_id/i.test(raw);
}

/**
 * Plan which single-message actions are genuinely supported and safe for each
 * visible message in the timeline. Never advertises an action whose backend RPC
 * capability is disabled or whose prerequisite message data (e.g. durable rowId
 * for `session.edit`) is missing.
 */
export function planTimelineMessageActions(
  messages: readonly ChatMessage[],
  capabilities: MessageActionCapabilities,
  options: { busy?: boolean; isBotChat?: boolean } = {},
): Map<string, MessageActionPlan> {
  const plans = new Map<string, MessageActionPlan>();
  const busy = Boolean(options.busy);
  const isBotChat = Boolean(options.isBotChat);

  // Assign 1-based user turn ordinals and track preceding user message for each assistant message.
  const turnOrdinalByIndex = new Map<number, number>();
  const precedingUserByIndex = new Map<number, ChatMessage>();
  let totalUserTurns = 0;
  let lastUser: ChatMessage | undefined;
  let lastCompletedAssistantIndex = -1;

  messages.forEach((message, index) => {
    if (isEditableUserMessage(message)) {
      totalUserTurns += 1;
      lastUser = message;
      turnOrdinalByIndex.set(index, totalUserTurns);
    } else if (message.role === "assistant") {
      turnOrdinalByIndex.set(index, totalUserTurns);
      if (lastUser) precedingUserByIndex.set(index, lastUser);
      if (message.status !== "streaming" && message.status !== "error") {
        lastCompletedAssistantIndex = index;
      }
    }
  });

  messages.forEach((message, index) => {
    const empty: MessageActionPlan = {
      canEdit: false,
      editTruncatesMessages: 0,
      canRegenerate: false,
      regenerateIsLastTurn: false,
      regenerateDiscardsTurns: 0,
      canFork: false,
      canRewind: false,
      rewindTurns: 0,
      rewindKeepsCurrentTurn: false,
      rewindLabel: "回溯",
    };

    if (busy || message.status === "streaming" || message.role === "system" || message.role === "tool") {
      plans.set(message.id, empty);
      return;
    }

    if (isEditableUserMessage(message)) {
      const hasPlainText = Boolean(message.text?.trim());
      const hasImages = Boolean(message.images?.length);
      const canEdit =
        capabilities.edit &&
        hasPlainText &&
        !hasImages &&
        message.rowId !== undefined;
      const canFork = capabilities.fork && !isBotChat;
      plans.set(message.id, {
        ...empty,
        canEdit,
        editTruncatesMessages: Math.max(0, messages.length - index - 1),
        canFork,
      });
      return;
    }

    if (message.role === "assistant") {
      const turnOrdinal = turnOrdinalByIndex.get(index) ?? 0;
      const precedingUser = precedingUserByIndex.get(index);
      const followingUserTurns = Math.max(0, totalUserTurns - turnOrdinal);
      const isLastAssistant = index === lastCompletedAssistantIndex && followingUserTurns === 0;
      const userHasPlainText = Boolean(precedingUser?.text?.trim());
      const userHasImages = Boolean(precedingUser?.images?.length);

      const canRegenerateLast =
        isLastAssistant &&
        capabilities.regenerate &&
        userHasPlainText &&
        !userHasImages;
      const canRegenerateEarlier =
        !isLastAssistant &&
        capabilities.edit &&
        userHasPlainText &&
        !userHasImages &&
        precedingUser?.rowId !== undefined;
      const canRegenerate = canRegenerateLast || canRegenerateEarlier;

      const canFork = capabilities.fork && !isBotChat;
      const canRewind = capabilities.rewind && totalUserTurns > 0 && turnOrdinal > 0;
      const rewindKeepsCurrentTurn = followingUserTurns > 0;
      const rewindTurns = rewindKeepsCurrentTurn ? followingUserTurns : 1;

      plans.set(message.id, {
        ...empty,
        canRegenerate,
        regenerateIsLastTurn: canRegenerateLast,
        regenerateSourceUser: precedingUser,
        regenerateDiscardsTurns: canRegenerateEarlier ? followingUserTurns : 0,
        canFork,
        canRewind,
        rewindTurns,
        rewindKeepsCurrentTurn,
        rewindLabel: rewindKeepsCurrentTurn ? "回溯到此" : "撤回本轮",
      });
      return;
    }

    plans.set(message.id, empty);
  });

  return plans;
}

export function buildEditConfirmSpec(
  plan: MessageActionPlan,
  keepOriginal: boolean,
): ConfirmDialogSpec {
  if (keepOriginal) {
    return {
      title: "编辑并重新发送",
      body: "将先把当前完整对话另存为一条分叉，再清除该条消息之后的后续内容并发送修改后的提问。是否继续？",
      confirmLabel: "保留原分叉并重发",
      cancelLabel: "取消",
    };
  }
  return {
    title: "编辑并重新发送",
    body:
      plan.editTruncatesMessages > 0
        ? "保存修改后会清除该条消息之后的后续对话内容，并立即重新生成回复。此操作不可撤销，是否继续？"
        : "将使用修改后的内容重新发送并生成回复。是否继续？",
    confirmLabel: "确认重发",
    cancelLabel: "取消",
    danger: plan.editTruncatesMessages > 0,
  };
}

export function buildRegenerateConfirmSpec(plan: MessageActionPlan): ConfirmDialogSpec {
  if (plan.regenerateDiscardsTurns > 0) {
    return {
      title: "重新生成此条回复",
      body: `重新生成这条回复会清除其后的 ${plan.regenerateDiscardsTurns} 轮对话内容，此操作不可撤销。是否继续？`,
      confirmLabel: "确认重新生成",
      cancelLabel: "取消",
      danger: true,
    };
  }
  return {
    title: "重新生成回复",
    body: "将丢弃当前这条助手回复，并用原提问重新生成。是否继续？",
    confirmLabel: "重新生成",
    cancelLabel: "取消",
  };
}

export function buildRewindConfirmSpec(plan: MessageActionPlan): ConfirmDialogSpec {
  if (plan.rewindKeepsCurrentTurn) {
    return {
      title: "回溯到此条回复",
      body: `将删除此条回复之后的 ${plan.rewindTurns} 轮对话内容，回到此处继续对话。此操作不可撤销，是否继续？`,
      confirmLabel: "确认回溯",
      cancelLabel: "取消",
      danger: true,
    };
  }
  return {
    title: "撤回本轮对话",
    body: "将撤回最近一轮问答，并把你的原提问放回输入框方便修改。是否继续？",
    confirmLabel: "确认撤回",
    cancelLabel: "取消",
    danger: true,
  };
}
