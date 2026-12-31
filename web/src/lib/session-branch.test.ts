import { describe, expect, it } from "vitest";
import type { MessagesResponse } from "@hermes/protocol";
import {
  branchRuntimeMessages,
  computeSameRoleOrdinal,
  resolveForkThroughRowId,
  sessionBranchCreateParams,
  sessionBranchMessages,
  withOptimisticBranch,
} from "./session-branch";
import type { ChatMessage } from "@/components/chat/chat-types";

function response(): MessagesResponse {
  return {
    session_id: "parent",
    messages: [
      { id: 1, session_id: "parent", role: "user", content: "  第一问  ", timestamp: 1 },
      { id: 2, session_id: "parent", role: "assistant", content: "第一答", timestamp: 2 },
      { id: 3, session_id: "parent", role: "system", content: "系统记录", timestamp: 3 },
      { id: 4, session_id: "parent", role: "tool", content: "工具记录", timestamp: 4 },
      { id: 5, session_id: "parent", role: "assistant", content: "   ", timestamp: 5 },
      { id: 6, session_id: "parent", role: "user", content: "第二问", timestamp: 6 },
    ],
  };
}

describe("session branch messages", () => {
  it("copies only visible user and assistant text in source order", () => {
    expect(sessionBranchMessages(response()).map(({ role, content }) => ({ role, content }))).toEqual([
      { role: "user", content: "第一问" },
      { role: "assistant", content: "第一答" },
      { role: "user", content: "第二问" },
    ]);
  });

  it("re-keys optimistic messages into the branch runtime and strips parent persistedId", () => {
    const runtimeMessages = branchRuntimeMessages(sessionBranchMessages(response()), "runtime-child");

    expect(runtimeMessages.map((message) => message.sessionId)).toEqual([
      "runtime-child",
      "runtime-child",
      "runtime-child",
    ]);
    expect(runtimeMessages.every((message) => message.status === "complete")).toBe(true);
    expect(new Set(runtimeMessages.map((message) => message.id)).size).toBe(3);
    expect(runtimeMessages.every((message) => message.metadata?.persistedId === undefined)).toBe(true);
  });

  it("matches the official Core session.create branch contract", () => {
    const messages = sessionBranchMessages(response());

    expect(sessionBranchCreateParams(" parent ", " /workspace/demo ", messages)).toEqual({
      cols: 96,
      source: "desktop",
      parent_session_id: "parent",
      cwd: "/workspace/demo",
      messages: [
        { role: "user", content: "第一问" },
        { role: "assistant", content: "第一答" },
        { role: "user", content: "第二问" },
      ],
    });
  });

  it("adds a branch draft to session-list caches without duplicating it", () => {
    const branch = {
      id: "child",
      parent_session_id: "parent",
      model: "model",
      title: "草稿：分叉",
      started_at: 2,
      ended_at: null,
      message_count: 2,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: null,
    };
    const initial = {
      sessions: [{ ...branch, id: "parent", parent_session_id: null }],
      total: 1,
      limit: 50,
      offset: 0,
    };

    const added = withOptimisticBranch(initial, branch)!;
    const repeated = withOptimisticBranch(added, branch)!;

    expect(added.sessions.map((session) => session.id)).toEqual(["child", "parent"]);
    expect(repeated.sessions.map((session) => session.id)).toEqual(["child", "parent"]);
    expect(repeated.total).toBe(2);
  });

  it("H319 P1-6: aligns computeSameRoleOrdinal and resolveForkThroughRowId across compaction boundary, hidden/skill rows, workspace prefix, duplicates, and image-only turns", () => {
    const uiMessages: ChatMessage[] = [
      { id: "old-u", role: "user", createdAt: 1, text: "旧提问", compacted: true },
      { id: "summary", role: "system", createdAt: 2, text: "压缩摘要", compressedSummary: true },
      { id: "skill-sys", role: "system", createdAt: 3, text: "已加载技能" },
      { id: "branch-1", role: "user", createdAt: 4, text: "继续" },
      { id: "branch-2", role: "assistant", createdAt: 5, text: "第一答" },
      { id: "branch-3", role: "user", createdAt: 6, text: "继续" },
      { id: "branch-4", role: "assistant", createdAt: 7, text: "第二答" },
      { id: "branch-5", role: "user", createdAt: 8, images: [{ url: "/tmp/shot.png" }] },
    ];

    expect(computeSameRoleOrdinal(uiMessages, 3, "user")).toBe(0);
    expect(computeSameRoleOrdinal(uiMessages, 5, "user")).toBe(1);
    expect(computeSameRoleOrdinal(uiMessages, 7, "user")).toBe(2);

    const serverHistory: MessagesResponse = {
      session_id: "sess-b",
      messages: [
        { id: 101, session_id: "sess-b", role: "user", content: "旧提问", timestamp: 1 },
        { id: 102, session_id: "sess-b", role: "system", content: "压缩摘要", timestamp: 2, display_kind: "compression_summary" } as never,
        { id: 103, session_id: "sess-b", role: "user", content: "隐藏行", timestamp: 3, display_kind: "hidden" } as never,
        {
          id: 104,
          session_id: "sess-b",
          role: "user",
          content: '[IMPORTANT: The user has invoked the "demo" skill]\nbody',
          timestamp: 4,
        },
        {
          id: 201,
          session_id: "sess-b",
          role: "user",
          content: "[Hermes UI Workspace]\nworkspace=/repo\ninstruction=use cwd\n[/Hermes UI Workspace]\n继续",
          timestamp: 5,
        },
        { id: 202, session_id: "sess-b", role: "assistant", content: "第一答", timestamp: 6 },
        {
          id: 203,
          session_id: "sess-b",
          role: "user",
          content: "[Hermes UI Workspace]\nworkspace=/repo\ninstruction=use cwd\n[/Hermes UI Workspace]\n继续",
          timestamp: 7,
        },
        { id: 204, session_id: "sess-b", role: "assistant", content: "第二答", timestamp: 8 },
        { id: 205, session_id: "sess-b", role: "user", content: "MEDIA:/tmp/shot.png", timestamp: 9 },
      ],
    };

    expect(
      resolveForkThroughRowId(serverHistory, {
        id: "branch-3",
        role: "user",
        text: "继续",
        sameRoleOrdinal: computeSameRoleOrdinal(uiMessages, 5, "user"),
      }),
    ).toBe(203);

    expect(
      resolveForkThroughRowId(serverHistory, {
        id: "branch-5",
        role: "user",
        text: undefined,
        sameRoleOrdinal: computeSameRoleOrdinal(uiMessages, 7, "user"),
      }),
    ).toBe(205);
  });
});
