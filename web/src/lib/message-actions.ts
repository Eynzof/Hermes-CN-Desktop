import type { MessageCheckpoint } from "@hermes/protocol";
import type { ChatMessage } from "@/components/chat/chat-types";
import type { ConfirmDialogSpec } from "@/components/ui/confirm-dialog";
import { GatewayRpcError } from "@/lib/gateway-client";
import { isHttpStatus } from "@/lib/http-error";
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

export interface RemovedTurnPreview {
  /** 1-based user turn ordinal in the visible conversation. */
  ordinal: number;
  messageId: string;
  rowId?: number;
  text: string;
  createdAt: number;
  checkpoint?: MessageCheckpoint;
}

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
  /** User or assistant message: rewind via `session.undo({ turns })` or canonical rewind. */
  canRewind: boolean;
  /** Which bubble kind triggered rewind (`user` removes this turn + later and refills prompt). */
  rewindRole?: "user" | "assistant";
  /** Turns count to pass to `session.undo`. */
  rewindTurns: number;
  /** True when rewinding keeps up through this assistant and drops later turns; false when undoing current turn. */
  rewindKeepsCurrentTurn: boolean;
  /** Earliest active user message that will be removed by rewinding here. */
  rewindTargetUser?: ChatMessage;
  rewindLabel: string;
  /** True when this message resides in a compacted archive segment (mutations blocked). */
  compacted?: boolean;
  /** 0-based active ordinal among non-compacted user turns (for stale rowId retry). */
  userOrdinal?: number;
  /** 0-based active ordinal among non-compacted messages of the same role. */
  sameRoleOrdinal?: number;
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
  if (isHttpStatus(error, 404, 501)) return true;
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return /method not found|unknown method|-32601|not implemented/i.test(raw);
}

/** Detect whether `session.branch` rejected `through_row_id` / `before_row_id` (older Core). */
export function isUnsupportedBranchParamError(error: unknown): boolean {
  if (isMethodUnsupportedError(error)) return true;
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return /unknown (?:field|param)|extra_forbidden|unexpected keyword|before_row_id|through_row_id/i.test(raw);
}

/** Find the index of the latest compacted/archived row or compression summary boundary. */
export function findCompactionBoundaryIndex(messages: readonly ChatMessage[]): number {
  let boundary = -1;
  messages.forEach((message, index) => {
    if (message.compacted || message.compressedSummary) {
      boundary = index;
    }
  });
  return boundary;
}

/** Shared immutable disabled plans so busy/streaming frames preserve memo(MessageBubble) identity. */
export const DISABLED_ACTION_PLAN: MessageActionPlan = Object.freeze({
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
});

export const COMPACTED_DISABLED_ACTION_PLAN: MessageActionPlan = Object.freeze({
  ...DISABLED_ACTION_PLAN,
  compacted: true,
});

function sameActionPlan(a: MessageActionPlan | undefined, b: MessageActionPlan): boolean {
  if (!a) return false;
  if (a === b) return true;
  return (
    a.canEdit === b.canEdit &&
    a.editTruncatesMessages === b.editTruncatesMessages &&
    a.canRegenerate === b.canRegenerate &&
    a.regenerateIsLastTurn === b.regenerateIsLastTurn &&
    a.regenerateSourceUser === b.regenerateSourceUser &&
    a.regenerateDiscardsTurns === b.regenerateDiscardsTurns &&
    a.canFork === b.canFork &&
    a.canRewind === b.canRewind &&
    a.rewindRole === b.rewindRole &&
    a.rewindTurns === b.rewindTurns &&
    a.rewindKeepsCurrentTurn === b.rewindKeepsCurrentTurn &&
    a.rewindTargetUser === b.rewindTargetUser &&
    a.rewindLabel === b.rewindLabel &&
    a.compacted === b.compacted &&
    a.userOrdinal === b.userOrdinal &&
    a.sameRoleOrdinal === b.sameRoleOrdinal
  );
}

/**
 * Plan which single-message actions are genuinely supported and safe for each
 * visible message in the timeline. Respects compacted archive boundaries so
 * `session.undo` / `session.edit` never blindly crosses into summarized history.
 */
export function planTimelineMessageActions(
  messages: readonly ChatMessage[],
  capabilities: MessageActionCapabilities,
  options: {
    busy?: boolean;
    isBotChat?: boolean;
    previousPlans?: ReadonlyMap<string, MessageActionPlan>;
  } = {},
): Map<string, MessageActionPlan> {
  const plans = new Map<string, MessageActionPlan>();
  const busy = Boolean(options.busy);
  const isBotChat = Boolean(options.isBotChat);
  const previousPlans = options.previousPlans;
  const compactionBoundary = findCompactionBoundaryIndex(messages);

  // Fast path while busy: every message shares a frozen module-level disabled
  // constant so React.memo(MessageBubble) hits 100% on unchanged history bubbles.
  if (busy) {
    messages.forEach((message, index) => {
      const isCompacted = Boolean(message.compacted) || index <= compactionBoundary;
      plans.set(message.id, isCompacted ? COMPACTED_DISABLED_ACTION_PLAN : DISABLED_ACTION_PLAN);
    });
    return plans;
  }

  // Track active (post-compaction) user turns and preceding active user per assistant.
  const activeUserTurns: Array<{ index: number; ordinal: number; message: ChatMessage }> = [];
  const activeTurnOrdinalByIndex = new Map<number, number>();
  const activeUserZeroIndexByIndex = new Map<number, number>();
  const sameRoleOrdinalByIndex = new Map<number, number>();
  const precedingUserByIndex = new Map<number, ChatMessage>();

  let activeUserCount = 0;
  let activeAssistantCount = 0;
  let lastActiveUser: ChatMessage | undefined;
  let lastCompletedActiveAssistantIndex = -1;

  messages.forEach((message, index) => {
    const isCompacted = Boolean(message.compacted) || index <= compactionBoundary;
    if (isCompacted) return;

    if (isEditableUserMessage(message)) {
      const zeroIdx = activeUserCount;
      activeUserCount += 1;
      lastActiveUser = message;
      activeUserTurns.push({ index, ordinal: activeUserCount, message });
      activeTurnOrdinalByIndex.set(index, activeUserCount);
      activeUserZeroIndexByIndex.set(index, zeroIdx);
      sameRoleOrdinalByIndex.set(index, zeroIdx);
    } else if (message.role === "assistant") {
      const zeroIdx = activeAssistantCount;
      activeAssistantCount += 1;
      activeTurnOrdinalByIndex.set(index, activeUserCount);
      sameRoleOrdinalByIndex.set(index, zeroIdx);
      if (lastActiveUser) precedingUserByIndex.set(index, lastActiveUser);
      if (message.status !== "streaming" && message.status !== "error") {
        lastCompletedActiveAssistantIndex = index;
      }
    }
  });

  const setStablePlan = (id: string, next: MessageActionPlan) => {
    const prev = previousPlans?.get(id);
    plans.set(id, sameActionPlan(prev, next) ? prev! : next);
  };

  messages.forEach((message, index) => {
    const isCompacted = Boolean(message.compacted) || index <= compactionBoundary;
    const disabledPlan = isCompacted ? COMPACTED_DISABLED_ACTION_PLAN : DISABLED_ACTION_PLAN;

    if (
      message.status === "streaming" ||
      message.role === "system" ||
      message.role === "tool"
    ) {
      plans.set(message.id, disabledPlan);
      return;
    }

    if (isCompacted) {
      // Never allow edit/regenerate/rewind across the compaction archive boundary (prevents 4018).
      plans.set(message.id, disabledPlan);
      return;
    }

    if (isEditableUserMessage(message)) {
      const hasPlainText = Boolean(message.text?.trim());
      const hasEditableAttachments = Boolean(
        message.attachments?.length || message.preservedAttachmentMarkers?.length,
      );
      const hasImages = Boolean(message.images?.length);
      const userZeroIdx = activeUserZeroIndexByIndex.get(index) ?? 0;
      const rewindTurns = Math.max(0, activeUserCount - userZeroIdx);
      const canEdit =
        capabilities.edit &&
        (hasPlainText || hasEditableAttachments) &&
        !hasImages &&
        message.rowId !== undefined;
      const canFork = capabilities.fork && !isBotChat;
      const canRewind = capabilities.rewind && rewindTurns > 0;

      setStablePlan(message.id, {
        ...DISABLED_ACTION_PLAN,
        canEdit,
        editTruncatesMessages: Math.max(0, messages.length - index - 1),
        canFork,
        canRewind,
        rewindRole: "user",
        rewindTurns,
        rewindKeepsCurrentTurn: false,
        rewindTargetUser: message,
        rewindLabel: "回溯到此",
        userOrdinal: userZeroIdx,
        sameRoleOrdinal: userZeroIdx,
      });
      return;
    }

    if (message.role === "assistant") {
      const turnOrdinal = activeTurnOrdinalByIndex.get(index) ?? 0;
      const precedingUser = precedingUserByIndex.get(index);
      const followingUserTurns = Math.max(0, activeUserCount - turnOrdinal);
      const isLastAssistant = index === lastCompletedActiveAssistantIndex && followingUserTurns === 0;
      const userHasEditableContent = Boolean(
        precedingUser?.text?.trim() ||
          precedingUser?.attachments?.length ||
          precedingUser?.preservedAttachmentMarkers?.length,
      );
      const userHasImages = Boolean(precedingUser?.images?.length);

      const canRegenerateLast =
        isLastAssistant &&
        capabilities.regenerate &&
        userHasEditableContent &&
        !userHasImages &&
        precedingUser?.rowId !== undefined;
      const canRegenerateEarlier =
        !isLastAssistant &&
        capabilities.edit &&
        userHasEditableContent &&
        !userHasImages &&
        precedingUser?.rowId !== undefined;
      const canRegenerate = canRegenerateLast || canRegenerateEarlier;

      const canFork = capabilities.fork && !isBotChat;
      const canRewind = capabilities.rewind && activeUserCount > 0 && turnOrdinal > 0;
      const rewindKeepsCurrentTurn = followingUserTurns > 0;
      const rewindTurns = rewindKeepsCurrentTurn ? followingUserTurns : 1;
      const rewindTargetUser = rewindKeepsCurrentTurn
        ? activeUserTurns[turnOrdinal]?.message
        : precedingUser;

      setStablePlan(message.id, {
        ...DISABLED_ACTION_PLAN,
        canRegenerate,
        regenerateIsLastTurn: canRegenerateLast,
        regenerateSourceUser: precedingUser,
        regenerateDiscardsTurns: canRegenerateEarlier ? followingUserTurns : 0,
        canFork,
        canRewind,
        rewindRole: "assistant",
        rewindTurns,
        rewindKeepsCurrentTurn,
        rewindTargetUser,
        rewindLabel: rewindKeepsCurrentTurn ? "回溯到此" : "撤回本轮",
        userOrdinal: turnOrdinal > 0 ? turnOrdinal - 1 : undefined,
        sameRoleOrdinal: sameRoleOrdinalByIndex.get(index),
      });
      return;
    }

    plans.set(message.id, disabledPlan);
  });

  return plans;
}

export interface RewindImpactSummary {
  /** Chronological preview of user turns that will be removed (or replaced). */
  removedTurns: RemovedTurnPreview[];
  /** Earliest user turn in the impacted span (for `rollback.list({ undo_message_id })`). */
  firstImpactedUser?: ChatMessage;
  /** Earliest bound P-190 checkpoint across the impacted turns (restoring it undoes all impacted edits). */
  boundCheckpoint: MessageCheckpoint | null;
}

function summarizePromptLine(message: ChatMessage): string {
  const clean = (message.text ?? "").replace(/\s+/g, " ").trim();
  if (clean) return clean;
  if (message.images?.length || message.attachments?.length) return "（含图片/附件的提问）";
  return "（空提问）";
}

/**
 * Compute the affected active user turns and earliest bound disk checkpoint for a
 * rewind, edit-and-resend, or regenerate confirmation dialog.
 */
export function collectRewindImpact(
  messages: readonly ChatMessage[],
  targetMessage: ChatMessage,
  kind: "rewind" | "edit" | "regenerate",
  plan: MessageActionPlan,
): RewindImpactSummary {
  const compactionBoundary = findCompactionBoundaryIndex(messages);
  const allUserTurns: Array<{
    index: number;
    ordinal: number;
    active: boolean;
    message: ChatMessage;
  }> = [];
  let ordinal = 0;
  messages.forEach((msg, index) => {
    if (!isEditableUserMessage(msg)) return;
    ordinal += 1;
    allUserTurns.push({
      index,
      ordinal,
      active: !msg.compacted && index > compactionBoundary,
      message: msg,
    });
  });

  const activeTurns = allUserTurns.filter((t) => t.active);
  if (activeTurns.length === 0) {
    return { removedTurns: [], boundCheckpoint: null };
  }

  let anchorUser: ChatMessage | undefined;
  let includeAnchorInPreview = true;

  if (kind === "rewind") {
    anchorUser = plan.rewindTargetUser;
    includeAnchorInPreview = true;
  } else if (kind === "edit") {
    anchorUser = targetMessage;
    // Preview focuses on turns after the edited prompt if any; if editing the last turn, show itself.
    includeAnchorInPreview = false;
  } else {
    anchorUser = plan.regenerateSourceUser;
    includeAnchorInPreview = false;
  }

  const anchorIdx = anchorUser
    ? activeTurns.findIndex(
        (t) =>
          t.message.id === anchorUser!.id ||
          (anchorUser!.rowId !== undefined && t.message.rowId === anchorUser!.rowId),
      )
    : -1;

  const fallbackStart =
    kind === "rewind" && plan.rewindTurns > 0
      ? Math.max(0, activeTurns.length - plan.rewindTurns)
      : activeTurns.length - 1;
  const startIdx = anchorIdx >= 0 ? anchorIdx : fallbackStart;
  const impactedSpan = activeTurns.slice(startIdx);

  const previewSpan =
    includeAnchorInPreview || impactedSpan.length <= 1
      ? impactedSpan
      : impactedSpan.slice(1);

  const removedTurns: RemovedTurnPreview[] = previewSpan.map((item) => ({
    ordinal: item.ordinal,
    messageId: item.message.id,
    rowId: item.message.rowId,
    text: summarizePromptLine(item.message),
    createdAt: item.message.createdAt,
    checkpoint: item.message.checkpoint,
  }));

  const boundCheckpoint =
    impactedSpan.find((item) => Boolean(item.message.checkpoint?.hash))?.message.checkpoint ?? null;

  return {
    removedTurns,
    firstImpactedUser: impactedSpan[0]?.message,
    boundCheckpoint,
  };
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
  if (plan.rewindRole === "user") {
    return {
      title: "回溯到此提问",
      body: `将撤回本轮及之后的共 ${plan.rewindTurns} 轮对话，并把你的原提问填回输入框方便修改重问。此操作不可撤销，是否继续？`,
      confirmLabel: "确认回溯",
      cancelLabel: "取消",
      danger: true,
    };
  }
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
