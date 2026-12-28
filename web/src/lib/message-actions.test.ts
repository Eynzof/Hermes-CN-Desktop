import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/components/chat/chat-types";
import { GatewayRpcError } from "@/lib/gateway-client";
import {
  buildEditConfirmSpec,
  buildRegenerateConfirmSpec,
  buildRewindConfirmSpec,
  collectRewindImpact,
  DEFAULT_MESSAGE_ACTION_CAPABILITIES,
  isMethodUnsupportedError,
  isUnsupportedBranchParamError,
  planTimelineMessageActions,
} from "./message-actions";

const conversation: ChatMessage[] = [
  { id: "u1", rowId: 10, role: "user", createdAt: 1000, text: "第一轮问题" },
  { id: "a1", rowId: 11, role: "assistant", createdAt: 2000, status: "complete", text: "第一轮回答" },
  {
    id: "u2",
    rowId: 12,
    role: "user",
    createdAt: 3000,
    text: "第二轮问题",
    checkpoint: { hash: "cp22222222", cwd: "/repo", taken_at: 3 },
  },
  { id: "a2", rowId: 13, role: "assistant", createdAt: 4000, status: "complete", text: "第二轮回答" },
];

describe("planTimelineMessageActions", () => {
  it("enables edit/fork/rewind on persisted user messages and regenerate/fork/rewind on assistant messages", () => {
    const plans = planTimelineMessageActions(conversation, DEFAULT_MESSAGE_ACTION_CAPABILITIES);

    expect(plans.get("u1")).toMatchObject({
      canEdit: true,
      editTruncatesMessages: 3,
      canFork: true,
      canRegenerate: false,
      canRewind: true,
      rewindRole: "user",
      rewindTurns: 2,
      rewindKeepsCurrentTurn: false,
      rewindLabel: "回溯到此",
    });

    expect(plans.get("u2")).toMatchObject({
      canEdit: true,
      canRewind: true,
      rewindRole: "user",
      rewindTurns: 1,
      rewindLabel: "回溯到此",
    });

    expect(plans.get("a1")).toMatchObject({
      canEdit: false,
      canRegenerate: true,
      regenerateIsLastTurn: false,
      regenerateDiscardsTurns: 1,
      canFork: true,
      canRewind: true,
      rewindRole: "assistant",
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
      rewindRole: "assistant",
      rewindTurns: 1,
      rewindKeepsCurrentTurn: false,
      rewindLabel: "撤回本轮",
    });
  });

  it("blocks edit/regenerate/rewind on compacted archive rows and counts turns only post-compaction", () => {
    const withCompaction: ChatMessage[] = [
      { id: "old-u", rowId: 1, role: "user", createdAt: 100, text: "压缩前提问", compacted: true },
      { id: "old-a", rowId: 2, role: "assistant", createdAt: 200, status: "complete", text: "压缩前回答", compacted: true },
      { id: "sum", rowId: 3, role: "system", createdAt: 300, text: "已压缩总结", compressedSummary: true },
      ...conversation,
    ];

    const plans = planTimelineMessageActions(withCompaction, DEFAULT_MESSAGE_ACTION_CAPABILITIES);
    expect(plans.get("old-u")).toMatchObject({
      canEdit: false,
      canRewind: false,
      compacted: true,
    });
    expect(plans.get("old-a")).toMatchObject({
      canRegenerate: false,
      canRewind: false,
      compacted: true,
    });
    // Post-compaction u1 has rewindTurns = 2 (NOT 3), never crossing the compaction boundary.
    expect(plans.get("u1")).toMatchObject({
      canEdit: true,
      canRewind: true,
      rewindTurns: 2,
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
    expect(degraded.get("u1")?.canRewind).toBe(false);
    expect(degraded.get("a1")?.canRegenerate).toBe(false);
    expect(degraded.get("a2")?.canRegenerate).toBe(false);
    expect(degraded.get("a2")?.canRewind).toBe(false);
    expect(degraded.get("a2")?.canFork).toBe(true);

    const unpersisted: ChatMessage[] = [
      { id: "u-live", role: "user", createdAt: 1, text: "刚发的消息" },
      { id: "a-live", role: "assistant", createdAt: 2, status: "complete", text: "刚生成的回复" },
    ];
    const unpersistedPlans = planTimelineMessageActions(unpersisted, DEFAULT_MESSAGE_ACTION_CAPABILITIES);
    expect(unpersistedPlans.get("u-live")?.canEdit).toBe(false);
    // H192 P0-3: Unpersisted last assistant turn MUST NOT allow regenerate until preceding user has persisted rowId.
    expect(unpersistedPlans.get("a-live")?.canRegenerate).toBe(false);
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

describe("collectRewindImpact", () => {
  it("collects removed turns and resolves the earliest bound checkpoint across impacted turns", () => {
    const threeTurns: ChatMessage[] = [
      ...conversation,
      {
        id: "u3",
        rowId: 14,
        role: "user",
        createdAt: 5000,
        text: "第三轮问题",
        checkpoint: { hash: "cp33333333", cwd: "/repo", taken_at: 5 },
      },
      { id: "a3", rowId: 15, role: "assistant", createdAt: 6000, status: "complete", text: "第三轮回答" },
    ];
    const plans = planTimelineMessageActions(threeTurns, DEFAULT_MESSAGE_ACTION_CAPABILITIES);

    // Rewinding from user bubble u1 removes turns 1, 2, 3; u1 has no checkpoint so earliest is u2's cp22222222.
    const u1Impact = collectRewindImpact(threeTurns, threeTurns[0]!, "rewind", plans.get("u1")!);
    expect(u1Impact.removedTurns.map((t) => t.messageId)).toEqual(["u1", "u2", "u3"]);
    expect(u1Impact.boundCheckpoint?.hash).toBe("cp22222222");

    // Rewinding to a1 keeps turn 1 and removes turns 2 and 3; earliest checkpoint is cp22222222.
    const a1Impact = collectRewindImpact(threeTurns, threeTurns[1]!, "rewind", plans.get("a1")!);
    expect(a1Impact.removedTurns.map((t) => t.messageId)).toEqual(["u2", "u3"]);
    expect(a1Impact.firstImpactedUser?.id).toBe("u2");
    expect(a1Impact.boundCheckpoint?.hash).toBe("cp22222222");

    // Rewinding to a2 keeps turn 2 and removes turn 3; checkpoint is cp33333333.
    const a2Impact = collectRewindImpact(threeTurns, threeTurns[3]!, "rewind", plans.get("a2")!);
    expect(a2Impact.removedTurns.map((t) => t.messageId)).toEqual(["u3"]);
    expect(a2Impact.boundCheckpoint?.hash).toBe("cp33333333");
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
    expect(buildRewindConfirmSpec(plans.get("u1")!).title).toBe("回溯到此提问");
    expect(buildRewindConfirmSpec(plans.get("a1")!).title).toBe("回溯到此条回复");
    expect(buildRewindConfirmSpec(plans.get("a2")!).title).toBe("撤回本轮对话");
  });
});
