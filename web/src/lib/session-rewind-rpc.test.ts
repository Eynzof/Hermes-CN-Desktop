import { describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import type { MessagesResponse } from "@hermes/protocol";
import {
  isCompactedRewindRefusal,
  isStaleRowIdError,
  requestResilientBranch,
  requestResilientEdit,
  requestResilientUndo,
} from "./session-rewind-rpc";

vi.mock("@/lib/gateway-runtime", () => ({
  ensureGatewayRuntime: vi.fn(),
}));

const refreshedMessages: MessagesResponse = {
  session_id: "sess-1",
  messages: [
    { id: 201, session_id: "sess-1", role: "user", content: "第一轮提问", timestamp: 10 },
    { id: 202, session_id: "sess-1", role: "assistant", content: "第一轮回答", timestamp: 11 },
    { id: 203, session_id: "sess-1", role: "user", content: "第二轮提问", timestamp: 12 },
    { id: 204, session_id: "sess-1", role: "assistant", content: "第二轮回答", timestamp: 13 },
  ],
};

describe("session-rewind-rpc canonical fallback & stale rowId retry", () => {
  it("falls back from session.undo (-32601) to canonical session.mutate(rewind) with revision retry", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(-32601, "method not found: session.undo"))
      .mockRejectedValueOnce(new Error("revision_conflict"))
      .mockResolvedValueOnce({
        session_id: "gw-1",
        operation: "rewind",
        revision: 6,
        removed: 2,
        target_message: { id: 203, content: "第二轮提问" },
      });
    const fetchSnapshot = vi
      .fn()
      .mockResolvedValueOnce({ session_id: "sess-1", exists: true, runtime_revision: 4, runtime_generation: 2 })
      .mockResolvedValueOnce({ session_id: "sess-1", exists: true, runtime_revision: 5, runtime_generation: 2 });

    const result = await requestResilientUndo(
      "gw-1",
      { turns: 1, intent: "undo", targetRowId: 203, targetText: "第二轮提问", persistentSessionId: "sess-1" },
      { request, fetchSnapshot, newRequestId: () => "req-fixed" },
    );

    expect(result.removed).toBe(2);
    expect(result.text).toBe("第二轮提问");
    expect(request).toHaveBeenCalledWith(
      "session.mutate",
      {
        session_id: "gw-1",
        request_id: "req-fixed",
        expected_revision: 5,
        expected_generation: 2,
        operation: "rewind",
        payload: { target_message_id: 203 },
      },
      { timeoutMs: 60_000 },
    );
  });

  it("retries session.edit once after reloading a fresh rowId on 4018 stale target", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(4018, "target row_id 99 not found in history"))
      .mockResolvedValueOnce({ edited: true, status: "started", turn_id: "turn-new" });
    const loadMessages = vi.fn().mockResolvedValue(refreshedMessages);

    const result = await requestResilientEdit(
      "gw-1",
      {
        rowId: 99,
        text: "修改后的第二轮提问",
        originalText: "第二轮提问",
        userOrdinal: 1,
        persistentSessionId: "sess-1",
      },
      { request, loadMessages },
    );

    expect(loadMessages).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenNthCalledWith(
      2,
      "session.edit",
      expect.objectContaining({ session_id: "gw-1", row_id: 203, text: "修改后的第二轮提问" }),
      { timeoutMs: 120_000 },
    );
    expect(result.edited).toBe(true);
  });

  it("falls back from session.edit (-32601) to canonical branch + rewind + prompt.submit", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(-32601, "method not found: session.edit"))
      .mockResolvedValueOnce({ session_id: "gw-1", operation: "branch", branched_session_id: "orig-branch", title: "原分支" })
      .mockResolvedValueOnce({ session_id: "gw-1", operation: "rewind", revision: 3, removed: 2 })
      .mockResolvedValueOnce({ status: "started", turn_id: "t-2" });
    const fetchSnapshot = vi.fn().mockResolvedValue({
      session_id: "sess-1",
      exists: true,
      runtime_revision: 2,
      runtime_generation: 1,
    });

    const result = await requestResilientEdit(
      "gw-1",
      {
        rowId: 203,
        text: "重发内容",
        keepOriginal: true,
        persistentSessionId: "sess-1",
      },
      { request, fetchSnapshot, newRequestId: () => "req-1" },
    );

    expect(result.edited).toBe(true);
    expect(result.original?.stored_session_id).toBe("orig-branch");
    expect(request).toHaveBeenLastCalledWith(
      "prompt.submit",
      { session_id: "gw-1", text: "重发内容", submission_id: "req-1" },
      { timeoutMs: 120_000 },
    );
  });

  it("falls back from session.branch (-32601) to canonical session.mutate(branch)", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(-32601, "method not found: session.branch"))
      .mockResolvedValueOnce({
        session_id: "gw-1",
        operation: "branch",
        branched_session_id: "child-99",
        title: "分支 A",
      });
    const fetchSnapshot = vi.fn().mockResolvedValue({
      session_id: "sess-1",
      exists: true,
      runtime_revision: 2,
      runtime_generation: 1,
    });

    const result = await requestResilientBranch(
      "gw-1",
      { throughRowId: 202, name: "分支 A", persistentSessionId: "sess-1" },
      { request, fetchSnapshot, newRequestId: () => "req-b" },
    );

    expect(result.stored_session_id).toBe("child-99");
    expect(request).toHaveBeenCalledWith(
      "session.mutate",
      expect.objectContaining({
        operation: "branch",
        payload: { title: "分支 A", through_message_id: 202 },
      }),
      { timeoutMs: 60_000 },
    );
  });

  it("never classifies compacted rewind refusals as retryable stale rowId errors", () => {
    const compactedErr = new GatewayRpcError(
      4018,
      "compacted: target user message was summarized when the session was compressed",
    );
    expect(isCompactedRewindRefusal(compactedErr)).toBe(true);
    expect(isStaleRowIdError(compactedErr)).toBe(false);

    const staleErr = new GatewayRpcError(4018, "target row_id 123 not found");
    expect(isStaleRowIdError(staleErr)).toBe(true);
  });
});
