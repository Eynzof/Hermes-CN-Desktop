import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import type { MessagesResponse } from "@hermes/protocol";
import {
  isCompactedRewindRefusal,
  isStaleRowIdError,
  PostRewindSubmitError,
  requestResilientBranch,
  requestResilientEdit,
  requestResilientRegenerate,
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
  it("falls back from session.undo (-32601) to canonical session.mutate(rewind) and stops for confirmation on revision conflict", async () => {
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

    await expect(requestResilientUndo(
      "gw-1",
      { turns: 1, intent: "undo", targetRowId: 203, targetText: "第二轮提问", persistentSessionId: "sess-1" },
      { request, fetchSnapshot, newRequestId: () => "req-fixed" },
    )).rejects.toThrow("revision_conflict");
    expect(request).toHaveBeenCalledTimes(2);
    expect(fetchSnapshot).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(
      "session.mutate",
      {
        session_id: "gw-1",
        request_id: "req-fixed",
        expected_revision: 4,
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
      .mockResolvedValueOnce({ status: "started", admission_id: "admitted", turn_id: "t-2" });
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
      { session_id: "gw-1", text: "重发内容", submission_id: "req-1", profile: "default" },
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

  it("propagates expected_route and explicit profile to both rewind and prompt.submit on canonical edit, aborting on 4009 before submit", async () => {
    const token = "rt1:11111111111111111111111111111111";
    const request = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(-32601, "method not found: session.edit"))
      .mockResolvedValueOnce({ session_id: "gw-1", operation: "rewind", revision: 4, removed: 2 })
      .mockResolvedValueOnce({ status: "started", admission_id: "admitted", turn_id: "t-edit" });
    const fetchSnapshot = vi.fn().mockResolvedValue({
      session_id: "sess-1",
      exists: true,
      runtime_revision: 3,
      runtime_generation: 2,
    });

    await requestResilientEdit(
      "gw-1",
      {
        rowId: 203,
        text: "编辑重发",
        persistentSessionId: "sess-1",
        expectedRoute: token,
        profile: "cfo",
      },
      { request, fetchSnapshot, newRequestId: () => "req-edit" },
    );

    expect(request).toHaveBeenNthCalledWith(
      2,
      "session.mutate",
      {
        session_id: "gw-1",
        request_id: "req-edit",
        expected_revision: 3,
        expected_generation: 2,
        operation: "rewind",
        profile: "cfo",
        payload: { target_message_id: 203, expected_route: token },
      },
      { timeoutMs: 60_000 },
    );
    expect(request).toHaveBeenNthCalledWith(
      3,
      "prompt.submit",
      {
        session_id: "gw-1",
        text: "编辑重发",
        submission_id: "req-edit",
        expected_route: token,
        profile: "cfo",
      },
      { timeoutMs: 120_000 },
    );

    // When rewind refuses with 4009 route_mismatch, prompt.submit MUST NOT fire.
    const mismatchRequest = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(-32601, "method not found: session.edit"))
      .mockRejectedValueOnce(
        new GatewayRpcError(4009, "route_mismatch", {
          reason: "route_mismatch",
          expected_route: token,
          actual_model: "gpt-5.4",
          actual_provider: "openai",
          actual_token: "rt1:22222222222222222222222222222222",
        }),
      );
    await expect(
      requestResilientEdit(
        "gw-1",
        {
          rowId: 203,
          text: "编辑重发",
          persistentSessionId: "sess-1",
          expectedRoute: token,
          profile: "cfo",
        },
        { request: mismatchRequest, fetchSnapshot, newRequestId: () => "req-edit-2" },
      ),
    ).rejects.toMatchObject({ code: 4009, message: "route_mismatch" });
    expect(mismatchRequest.mock.calls.map(([method]) => method)).toEqual([
      "session.edit",
      "session.mutate",
    ]);
  });

  it("executes canonical regenerate via guarded rewind + prompt.submit with expected_route and aborts on 4009", async () => {
    const token = "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        session_id: "gw-1",
        operation: "rewind",
        revision: 6,
        removed: 2,
        target_message: { id: 203, content: "第二轮提问" },
      })
      .mockResolvedValueOnce({ status: "started", admission_id: "admitted", turn_id: "t-regen" });
    const fetchSnapshot = vi.fn().mockResolvedValue({
      session_id: "sess-1",
      exists: true,
      runtime_revision: 5,
      runtime_generation: 2,
    });

    const result = await requestResilientRegenerate(
      "gw-1",
      {
        targetRowId: 203,
        targetText: "第二轮提问",
        persistentSessionId: "sess-1",
        expectedRoute: token,
        profile: "chief",
      },
      { request, fetchSnapshot, isCanonicalGateway: true, newRequestId: () => "req-regen" },
    );

    expect(result).toMatchObject({ regenerated: true, turn_id: "t-regen", removed: 2 });
    expect(request).toHaveBeenNthCalledWith(
      1,
      "session.mutate",
      {
        session_id: "gw-1",
        request_id: "req-regen",
        expected_revision: 5,
        expected_generation: 2,
        operation: "rewind",
        profile: "chief",
        payload: { target_message_id: 203, expected_route: token },
      },
      { timeoutMs: 60_000 },
    );
    expect(request).toHaveBeenNthCalledWith(
      2,
      "prompt.submit",
      {
        session_id: "gw-1",
        text: "第二轮提问",
        submission_id: "req-regen",
        expected_route: token,
        profile: "chief",
      },
      { timeoutMs: 120_000 },
    );

    // 4009 route_mismatch at rewind must abort BEFORE prompt.submit.
    const mismatchRequest = vi.fn().mockRejectedValueOnce(
      new GatewayRpcError(4009, "route_mismatch", {
        reason: "route_mismatch",
        expected_route: token,
        actual_model: "other",
        actual_provider: "openai",
        actual_token: "rt1:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      }),
    );
    await expect(
      requestResilientRegenerate(
        "gw-1",
        {
          targetRowId: 203,
          targetText: "第二轮提问",
          persistentSessionId: "sess-1",
          expectedRoute: token,
          profile: "chief",
        },
        { request: mismatchRequest, fetchSnapshot, isCanonicalGateway: true, newRequestId: () => "req-regen-2" },
      ),
    ).rejects.toMatchObject({ code: 4009 });
    expect(mismatchRequest).toHaveBeenCalledTimes(1);
  });

  it("P2-1: reads Core rewound_count (without legacy removed) on canonical rewind receipts", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(-32601, "method not found: session.undo"))
      .mockResolvedValueOnce({
        session_id: "gw-1",
        operation: "rewind",
        revision: 8,
        rewound_count: 4,
        target_message: { id: 203, content: "第二轮提问" },
      });
    const fetchSnapshot = vi.fn().mockResolvedValue({
      session_id: "sess-1",
      exists: true,
      runtime_revision: 7,
      runtime_generation: 2,
    });

    const undone = await requestResilientUndo(
      "gw-1",
      { turns: 1, intent: "undo", targetRowId: 203, targetText: "第二轮提问", persistentSessionId: "sess-1" },
      { request, fetchSnapshot, newRequestId: () => "req-rewound" },
    );
    expect(undone.removed).toBe(4);
  });

  it("P0-3: aborts canonical regenerate when targetRowId is missing and REST latest user row text differs from visible targetText", async () => {
    const request = vi.fn();
    const fetchSnapshot = vi.fn();
    const loadMessages = vi.fn().mockResolvedValue({
      session_id: "sess-1",
      messages: [
        { id: 12, session_id: "sess-1", role: "user", content: "旧消息 Y", timestamp: 10 },
        { id: 13, session_id: "sess-1", role: "assistant", content: "旧回答", timestamp: 11 },
      ],
    });

    await expect(
      requestResilientRegenerate(
        "gw-1",
        {
          // Live turn X has not been persisted yet (targetRowId omitted); REST latest user is row 12 ("旧消息 Y").
          targetText: "刚发出的消息 X",
          persistentSessionId: "sess-1",
          expectedRoute: "rt1:11111111111111111111111111111111",
          profile: "chief",
        },
        { request, fetchSnapshot, loadMessages, isCanonicalGateway: true },
      ),
    ).rejects.toThrow(/尚未完成落库，无法安全重新生成/);

    // Zero rewind and zero prompt.submit frames sent!
    expect(request).not.toHaveBeenCalled();

    // Even when unpersisted live turn X has IDENTICAL text ("旧消息 Y") to persisted row 12
    // (or both targetRowId & targetText are absent), canonical regenerate MUST abort without rewinding row 12!
    await expect(
      requestResilientRegenerate(
        "gw-1",
        {
          targetText: "旧消息 Y",
          userOrdinal: 1,
          persistentSessionId: "sess-1",
          expectedRoute: "rt1:11111111111111111111111111111111",
          profile: "chief",
        },
        { request, fetchSnapshot, loadMessages, isCanonicalGateway: true },
      ),
    ).rejects.toThrow(/尚未完成落库，无法安全重新生成/);

    await expect(
      requestResilientRegenerate(
        "gw-1",
        {
          persistentSessionId: "sess-1",
          expectedRoute: "rt1:11111111111111111111111111111111",
          profile: "chief",
        },
        { request, fetchSnapshot, loadMessages, isCanonicalGateway: true },
      ),
    ).rejects.toThrow(/尚未完成落库，无法安全重新生成/);

    expect(request).not.toHaveBeenCalled();
  });

  it("P1-2: wraps post-rewind 4009 in PostRewindSubmitError and skips rewind on retry when skipRewind=true", async () => {
    const oldToken = "rt1:11111111111111111111111111111111";
    const newToken = "rt1:22222222222222222222222222222222";
    const request = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(-32601, "method not found: session.edit"))
      .mockResolvedValueOnce({ session_id: "gw-1", operation: "rewind", revision: 4, rewound_count: 2 })
      .mockRejectedValueOnce(
        new GatewayRpcError(4009, "route_mismatch", {
          reason: "route_mismatch",
          expected_route: oldToken,
          actual_token: newToken,
          actual_model: "gpt-5.4",
          actual_provider: "openai",
          actual_source: "profile_default",
          actual_revision: 5,
        }),
      );
    const fetchSnapshot = vi.fn().mockResolvedValue({
      session_id: "sess-1",
      exists: true,
      runtime_revision: 3,
      runtime_generation: 2,
    });

    let caught: unknown;
    try {
      await requestResilientEdit(
        "gw-1",
        {
          rowId: 203,
          text: "编辑后内容",
          persistentSessionId: "sess-1",
          expectedRoute: oldToken,
          profile: "cfo",
          submissionId: "sub-post-1",
        },
        { request, fetchSnapshot },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PostRewindSubmitError);
    expect((caught as PostRewindSubmitError).phase).toBe("post_rewind_submit");
    expect((caught as PostRewindSubmitError).submittedText).toBe("编辑后内容");

    // Recovery step passes skipRewind=true -> MUST call ONLY prompt.submit with newToken & fresh submissionId (zero second rewind!).
    const retryRequest = vi.fn().mockResolvedValueOnce({ status: "started", admission_id: "admitted", turn_id: "turn-retry" });
    const retried = await requestResilientEdit(
      "gw-1",
      {
        rowId: 203,
        text: "编辑后内容",
        persistentSessionId: "sess-1",
        expectedRoute: newToken,
        profile: "cfo",
        skipRewind: true,
        submissionId: "sub-post-2",
      },
      { request: retryRequest, fetchSnapshot },
    );

    expect(retried).toMatchObject({ edited: true, turn_id: "turn-retry" });
    expect(retryRequest.mock.calls).toEqual([
      [
        "prompt.submit",
        {
          session_id: "gw-1",
          text: "编辑后内容",
          submission_id: "sub-post-2",
          expected_route: newToken,
          profile: "cfo",
        },
        { timeoutMs: 120_000 },
      ],
    ]);
  });

  it("H319: retries canonical session.mutate(branch) once with fresh rowId on invalid_params and never loops", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(4001, "invalid_params: through_message_id 102 not found"))
      .mockResolvedValueOnce({
        session_id: "gw-b",
        operation: "branch",
        revision: 3,
        branched_session_id: "sess-c",
        title: "分支 C",
      });
    const fetchSnapshot = vi.fn().mockResolvedValue({
      session_id: "sess-b",
      exists: true,
      runtime_revision: 2,
      runtime_generation: 1,
    });
    const loadMessages = vi.fn().mockResolvedValue({
      session_id: "sess-b",
      messages: [
        { id: 201, session_id: "sess-b", role: "user", content: "第一问", timestamp: 1 },
        { id: 202, session_id: "sess-b", role: "assistant", content: "第一答", timestamp: 2 },
      ],
    });

    const result = await requestResilientBranch(
      "gw-b",
      {
        throughRowId: 102,
        matchRole: "assistant",
        matchText: "第一答",
        sameRoleOrdinal: 0,
        persistentSessionId: "sess-b",
        profile: "work",
      },
      {
        request,
        fetchSnapshot,
        loadMessages,
        isCanonicalGateway: true,
        newRequestId: () => "req-branch-retry",
      },
    );

    expect(result).toMatchObject({ session_id: "sess-c", stored_session_id: "sess-c" });
    expect(loadMessages).toHaveBeenCalledTimes(1);
    expect(loadMessages).toHaveBeenCalledWith("sess-b", "work");
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenNthCalledWith(
      1,
      "session.mutate",
      expect.objectContaining({
        operation: "branch",
        payload: { through_message_id: 102 },
        profile: "work",
      }),
      { timeoutMs: 60_000 },
    );
    expect(request).toHaveBeenNthCalledWith(
      2,
      "session.mutate",
      expect.objectContaining({
        operation: "branch",
        payload: { through_message_id: 202 },
        profile: "work",
      }),
      { timeoutMs: 60_000 },
    );

    // If the retry with fresh rowId also fails, it must reject without looping.
    const alwaysFail = vi
      .fn()
      .mockRejectedValue(new GatewayRpcError(4001, "invalid_params: through_message_id rejected"));
    await expect(
      requestResilientBranch(
        "gw-b",
        {
          throughRowId: 102,
          matchRole: "assistant",
          matchText: "第一答",
          sameRoleOrdinal: 0,
          persistentSessionId: "sess-b",
        },
        { request: alwaysFail, fetchSnapshot, loadMessages, isCanonicalGateway: true },
      ),
    ).rejects.toMatchObject({ code: 4001 });
    expect(alwaysFail).toHaveBeenCalledTimes(2);
  });

  it("H319 P1-5: does NOT treat non-invalid_params 4001 authority refusals as stale rowId errors", async () => {
    const fetchSnapshot = vi.fn().mockResolvedValue({
      session_id: "sess-b",
      exists: true,
      runtime_revision: 2,
      runtime_generation: 1,
    });
    const loadMessages = vi.fn();

    for (const reason of ["session_busy", "permission_denied", "revision_conflict"] as const) {
      const request = vi
        .fn()
        .mockRejectedValueOnce(new GatewayRpcError(4001, reason, { reason }));
      await expect(
        requestResilientBranch(
          "gw-b",
          {
            throughRowId: 102,
            matchRole: "assistant",
            matchText: "第一答",
            sameRoleOrdinal: 0,
            persistentSessionId: "sess-b",
          },
          { request, fetchSnapshot, loadMessages, isCanonicalGateway: true },
        ),
      ).rejects.toMatchObject({ code: 4001 });
      expect(request).toHaveBeenCalledTimes(1);
    }
    expect(loadMessages).not.toHaveBeenCalled();
  });

  it("H319 P1-6: reloadFreshRowId aligns with projected UI messages across compaction, hidden/skill rows, workspace prefix, duplicates, and image-only turns", async () => {
    const complexHistory: MessagesResponse = {
      session_id: "sess-b",
      messages: [
        { id: 10, session_id: "sess-b", role: "user", content: "压缩前提问", timestamp: 1 },
        { id: 11, session_id: "sess-b", role: "assistant", content: "压缩前回答", timestamp: 2 },
        { id: 12, session_id: "sess-b", role: "system", content: "压缩摘要", timestamp: 3, display_kind: "compression_summary" } as never,
        { id: 20, session_id: "sess-b", role: "user", content: "内部隐藏行", timestamp: 4, display_kind: "hidden" } as never,
        {
          id: 21,
          session_id: "sess-b",
          role: "user",
          content: '[IMPORTANT: The user has invoked the "demo" skill]\ninstructions',
          timestamp: 5,
        },
        {
          id: 22,
          session_id: "sess-b",
          role: "user",
          content: "[Hermes UI Workspace]\nworkspace=/repo\ninstruction=use cwd\n[/Hermes UI Workspace]\n继续",
          timestamp: 6,
        },
        { id: 23, session_id: "sess-b", role: "assistant", content: "第一次继续回复", timestamp: 7 },
        {
          id: 24,
          session_id: "sess-b",
          role: "user",
          content: "[Hermes UI Workspace]\nworkspace=/repo\ninstruction=use cwd\n[/Hermes UI Workspace]\n继续",
          timestamp: 8,
        },
        { id: 25, session_id: "sess-b", role: "assistant", content: "第二次继续回复", timestamp: 9 },
        {
          id: 26,
          session_id: "sess-b",
          role: "user",
          content: "MEDIA:/tmp/screenshot.png",
          timestamp: 10,
        },
      ],
    };

    const fetchSnapshot = vi.fn().mockResolvedValue({
      session_id: "sess-b",
      exists: true,
      runtime_revision: 5,
      runtime_generation: 1,
    });
    const loadMessages = vi.fn().mockResolvedValue(complexHistory);

    // 1. Duplicate text "继续" with workspace prefix at post-compaction UI ordinal 1 -> must resolve row 24 (NOT 22 or 20/21!).
    const reqDup = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(4001, "invalid_params", { reason: "invalid_params" }))
      .mockResolvedValueOnce({ session_id: "gw-b", operation: "branch", revision: 6, branched_session_id: "sess-c1" });
    await requestResilientBranch(
      "gw-b",
      {
        throughRowId: 999,
        matchRole: "user",
        matchText: "继续",
        sameRoleOrdinal: 1,
        persistentSessionId: "sess-b",
      },
      { request: reqDup, fetchSnapshot, loadMessages, isCanonicalGateway: true },
    );
    expect(reqDup).toHaveBeenNthCalledWith(
      2,
      "session.mutate",
      expect.objectContaining({ payload: { through_message_id: 24 } }),
      { timeoutMs: 60_000 },
    );

    // 2. Image-only user turn (no text) at post-compaction UI ordinal 2 -> must resolve row 26!
    const reqImg = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(-32602, "Invalid params"))
      .mockResolvedValueOnce({ session_id: "gw-b", operation: "branch", revision: 7, branched_session_id: "sess-c2" });
    await requestResilientBranch(
      "gw-b",
      {
        throughRowId: 998,
        matchRole: "user",
        matchText: undefined,
        sameRoleOrdinal: 2,
        persistentSessionId: "sess-b",
      },
      { request: reqImg, fetchSnapshot, loadMessages, isCanonicalGateway: true },
    );
    expect(reqImg).toHaveBeenNthCalledWith(
      2,
      "session.mutate",
      expect.objectContaining({ payload: { through_message_id: 26 } }),
      { timeoutMs: 60_000 },
    );
  });
});
