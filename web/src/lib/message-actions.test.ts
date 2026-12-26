import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/components/chat/chat-types";
import { GatewayRpcError } from "@/lib/gateway-client";
import {
  buildEditConfirmSpec,
  buildRegenerateConfirmSpec,
  buildRewindConfirmSpec,
  DEFAULT_MESSAGE_ACTION_CAPABILITIES,
  isMethodUnsupportedError,
  isUnsupportedBranchParamError,
  planTimelineMessageActions,
} from "./message-actions";

const conversation: ChatMessage[] = [
  { id: "u1", rowId: 10, role: "user", createdAt: 1, text: "第一轮问题" },
  { id: "a1", rowId: 11, role: "assistant", createdAt: 2, status: "complete", text: "第一轮回答" },
  { id: "u2", rowId: 12, role: "user", createdAt: 3, text: "第二轮问题" },
  { id: "a2", rowId: 13, role: "assistant", createdAt: 4, status: "complete", text: "第二轮回答" },
];

describe("planTimelineMessageActions", () => {
  it("enables edit/fork on persisted user messages and regenerate/fork/rewind on assistant messages", () => {
    const plans = planTimelineMessageActions(conversation, DEFAULT_MESSAGE_ACTION_CAPABILITIES);

    expect(plans.get("u1")).toMatchObject({
      canEdit: true,
      editTruncatesMessages: 3,
      canFork: true,
      canRegenerate: false,
      canRewind: false,
    });

    expect(plans.get("a1")).toMatchObject({
      canEdit: false,
      canRegenerate: true,
      regenerateIsLastTurn: false,
      regenerateDiscardsTurns: 1,
      canFork: true,
      canRewind: true,
      rewindTurns: 1,
      rewindKeepsCurrentTurn: true,
      rewindLabel: "回溯到此",
    });

    expect(plans.get("a2")).toMatchObject({
      canRegenerate: true,
      regenerateIsLastTurn: true,
      regenerateDiscardsTurns: 0,
      canFork: true,
      canRewind: true,
      rewindTurns: 1,
      rewindKeepsCurrentTurn: false,
      rewindLabel: "撤回本轮",
    });
  });

  it("hides unsupported actions cleanly when backend capabilities degrade or rowId is absent", () => {
    const degraded = planTimelineMessageActions(conversation, {
      edit: false,
      regenerate: false,
      fork: true,
      rewind: false,
    });
    expect(degraded.get("u1")?.canEdit).toBe(false);
    expect(degraded.get("a1")?.canRegenerate).toBe(false);
    expect(degraded.get("a2")?.canRegenerate).toBe(false);
    expect(degraded.get("a2")?.canRewind).toBe(false);
    expect(degraded.get("a2")?.canFork).toBe(true);

    // Unpersisted user message (no rowId) cannot call session.edit.
    const unpersisted: ChatMessage[] = [
      { id: "u-live", role: "user", createdAt: 1, text: "刚发的消息" },
    ];
    expect(planTimelineMessageActions(unpersisted, DEFAULT_MESSAGE_ACTION_CAPABILITIES).get("u-live")?.canEdit).toBe(false);
  });

  it("disables all mutating actions while busy or streaming and hides fork in bot chat", () => {
    const busyPlans = planTimelineMessageActions(conversation, DEFAULT_MESSAGE_ACTION_CAPABILITIES, { busy: true });
    for (const msg of conversation) {
      expect(busyPlans.get(msg.id)).toMatchObject({
        canEdit: false,
        canRegenerate: false,
        canFork: false,
        canRewind: false,
      });
    }

    const botPlans = planTimelineMessageActions(conversation, DEFAULT_MESSAGE_ACTION_CAPABILITIES, { isBotChat: true });
    expect(botPlans.get("u1")?.canFork).toBe(false);
    expect(botPlans.get("a2")?.canFork).toBe(false);
  });
});

describe("capability error detectors and confirmation specs", () => {
  it("recognizes method-not-found and unsupported branch param errors", () => {
    expect(isMethodUnsupportedError(new GatewayRpcError(-32601, "method not found"))).toBe(true);
    expect(isMethodUnsupportedError(new Error("HTTP 404: not found"))).toBe(true);
    expect(isMethodUnsupportedError(new Error("session busy"))).toBe(false);

    expect(isUnsupportedBranchParamError(new Error("Extra inputs are not permitted: through_row_id"))).toBe(true);
    expect(isUnsupportedBranchParamError(new Error("disk full"))).toBe(false);
  });

  it("produces clear Chinese confirmations warning about truncated turns", () => {
    const plans = planTimelineMessageActions(conversation, DEFAULT_MESSAGE_ACTION_CAPABILITIES);
    expect(buildEditConfirmSpec(plans.get("u1")!, false).body).toContain("清除该条消息之后的后续对话内容");
    expect(buildEditConfirmSpec(plans.get("u1")!, true).body).toContain("另存为一条分叉");
    expect(buildRegenerateConfirmSpec(plans.get("a1")!).body).toContain("1 轮对话内容");
    expect(buildRewindConfirmSpec(plans.get("a1")!).title).toBe("回溯到此条回复");
    expect(buildRewindConfirmSpec(plans.get("a2")!).title).toBe("撤回本轮对话");
  });
});
