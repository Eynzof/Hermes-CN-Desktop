// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import {
  DEFAULT_MESSAGE_ACTION_CAPABILITIES,
  planTimelineMessageActions,
} from "@/lib/message-actions";
import type { ChatMessage } from "@/components/chat/chat-types";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { messageActionCapabilitiesAtom, useMessageActions } from "./use-message-actions";

const confirmMock = vi.fn();
const fetchSessionMessagesMock = vi.fn();

vi.mock("@/lib/use-confirm", () => ({
  useOptionalConfirm: () => ({ confirm: confirmMock }),
}));

vi.mock("@/hooks/use-sessions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-sessions")>();
  return {
    ...actual,
    fetchSessionMessages: (...args: unknown[]) => fetchSessionMessagesMock(...args),
  };
});

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <MemoryRouter>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </MemoryRouter>
  );
}

const sampleMessages: ChatMessage[] = [
  { id: "u1", rowId: 101, role: "user", createdAt: 1000, text: "第一轮" },
  { id: "a1", rowId: 102, role: "assistant", createdAt: 2000, status: "complete", text: "第一答" },
  {
    id: "u2",
    rowId: 103,
    role: "user",
    createdAt: 3000,
    text: "第二轮",
    checkpoint: { hash: "cp-turn2-abc", cwd: "/repo", taken_at: 3 },
  },
  { id: "a2", rowId: 104, role: "assistant", createdAt: 4000, status: "complete", text: "第二答" },
];

afterEach(() => {
  confirmMock.mockReset();
  fetchSessionMessagesMock.mockReset();
  const store = getDefaultStore();
  store.set(messageActionCapabilitiesAtom, DEFAULT_MESSAGE_ACTION_CAPABILITIES);
  store.set(chatRuntimeBySessionAtom, {});
});

describe("useMessageActions", () => {
  it("respects confirmation dialog before calling session.edit / session.regenerate / session.undo", async () => {
    confirmMock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const editSessionMessage = vi.fn().mockResolvedValue({ edited: true });
    const undoSessionTurns = vi.fn().mockResolvedValue({
      removed: 2,
      turns: 1,
      text: "第二轮",
      undo_hint: { files: ["src/auth.ts", "src/routes.ts"] },
    });
    const prefill = vi.fn();
    const onBeforeMutate = vi.fn();

    const { result } = renderHook(
      () =>
        useMessageActions({
          taskId: "sess-1",
          restSessionId: "sess-1",
          messages: sampleMessages,
          gateway: {
            editSessionMessage,
            undoSessionTurns,
          } as never,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-1"),
          onPrefillComposer: prefill,
          onBeforeMutate,
        }),
      { wrapper },
    );

    const plans = planTimelineMessageActions(sampleMessages, DEFAULT_MESSAGE_ACTION_CAPABILITIES);

    // User cancels edit confirmation → RPC never called.
    let ok = false;
    await act(async () => {
      ok = await result.current.editAndResend(sampleMessages[0]!, "新提问", plans.get("u1")!);
    });
    expect(ok).toBe(false);
    expect(editSessionMessage).not.toHaveBeenCalled();

    // User confirms rewind of last turn → calls session.undo, refills composer, and emits notice with file names + CTA.
    await act(async () => {
      ok = await result.current.rewindToMessage(sampleMessages[3]!, plans.get("a2")!);
    });
    expect(ok).toBe(true);
    expect(onBeforeMutate).toHaveBeenCalledTimes(1);
    expect(undoSessionTurns).toHaveBeenCalledWith(
      "gw-1",
      expect.objectContaining({ turns: 1, intent: "undo", targetRowId: 103 }),
    );
    expect(prefill).toHaveBeenCalledWith("第二轮");

    const notice = getDefaultStore().get(chatRuntimeBySessionAtom)["gw-1"]?.messages.at(-1);
    const noticePart = notice?.parts[0];
    expect(noticePart?.type).toBe("notice");
    if (noticePart?.type === "notice") {
      expect(noticePart.text).toContain("src/auth.ts、src/routes.ts");
      expect(noticePart.action).toMatchObject({
        kind: "open_checkpoints",
        label: "查看 / 恢复文件 →",
        files: ["src/auth.ts", "src/routes.ts"],
      });
    }
  });

  it("orchestrates linked disk+conversation rewind strictly in serial order (rollback.restore first)", async () => {
    const callOrder: string[] = [];
    const rollbackRestore = vi.fn().mockImplementation(async () => {
      callOrder.push("rollback.restore");
      return {
        success: true,
        restored_to: "cp-turn2-abc",
        restored_files: ["src/auth.ts"],
        skipped_user_edits: ["notes.md"],
        history_removed: 0,
      };
    });
    const undoSessionTurns = vi.fn().mockImplementation(async () => {
      callOrder.push("session.undo");
      return { removed: 2, turns: 1, text: "第二轮" };
    });
    const prefill = vi.fn();

    const { result } = renderHook(
      () =>
        useMessageActions({
          taskId: "sess-1",
          restSessionId: "sess-1",
          messages: sampleMessages,
          gateway: { rollbackRestore, undoSessionTurns } as never,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-1"),
          onPrefillComposer: prefill,
          confirmRewind: vi.fn().mockResolvedValue({
            confirmed: true,
            restoreFiles: true,
            checkpointHash: "cp-turn2-abc",
          }),
        }),
      { wrapper },
    );

    const plans = planTimelineMessageActions(sampleMessages, DEFAULT_MESSAGE_ACTION_CAPABILITIES);
    // Rewind from user bubble u2.
    await act(async () => {
      const ok = await result.current.rewindToMessage(sampleMessages[2]!, plans.get("u2")!);
      expect(ok).toBe(true);
    });

    expect(callOrder).toEqual(["rollback.restore", "session.undo"]);
    expect(rollbackRestore).toHaveBeenCalledWith("gw-1", {
      hash: "cp-turn2-abc",
      all: false,
      skipHistoryRewind: true,
      profile: undefined,
    });
    expect(prefill).toHaveBeenCalledWith("第二轮");
  });

  it("aborts conversation rewind cleanly when rollback.restore fails or older Core rejects skip_history_rewind (4001)", async () => {
    const rollbackRestore = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(4001, "invalid_params: extra_forbidden skip_history_rewind"))
      .mockResolvedValueOnce({ success: false, error: "git checkout failed" });
    const undoSessionTurns = vi.fn();

    const { result } = renderHook(
      () =>
        useMessageActions({
          taskId: "sess-1",
          restSessionId: "sess-1",
          messages: sampleMessages,
          gateway: { rollbackRestore, undoSessionTurns } as never,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-1"),
          confirmRewind: vi.fn().mockResolvedValue({
            confirmed: true,
            restoreFiles: true,
            checkpointHash: "cp-turn2-abc",
          }),
        }),
      { wrapper },
    );

    const plans = planTimelineMessageActions(sampleMessages, DEFAULT_MESSAGE_ACTION_CAPABILITIES);

    // 1. Old Core rejects skip_history_rewind with 4001 → must NOT call session.undo.
    await act(async () => {
      const ok = await result.current.rewindToMessage(sampleMessages[2]!, plans.get("u2")!);
      expect(ok).toBe(false);
    });
    expect(undoSessionTurns).not.toHaveBeenCalled();
    const notices = getDefaultStore().get(chatRuntimeBySessionAtom)["gw-1"]?.messages ?? [];
    expect(notices.at(-1)?.parts[0]).toMatchObject({
      type: "notice",
      level: "warning",
      text: expect.stringContaining("skip_history_rewind"),
    });

    // 2. Restore returns success: false → must NOT call session.undo.
    await act(async () => {
      const ok = await result.current.rewindToMessage(sampleMessages[2]!, plans.get("u2")!);
      expect(ok).toBe(false);
    });
    expect(undoSessionTurns).not.toHaveBeenCalled();
  });

  it("degrades capability automatically when Core returns -32601 method not found", async () => {
    confirmMock.mockResolvedValue(true);
    const regenerateSessionMessage = vi
      .fn()
      .mockRejectedValue(new GatewayRpcError(-32601, "method not found: session.regenerate"));

    const { result } = renderHook(
      () =>
        useMessageActions({
          taskId: "sess-1",
          restSessionId: "sess-1",
          messages: sampleMessages,
          gateway: { regenerateSessionMessage } as never,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-1"),
        }),
      { wrapper },
    );

    const plans = planTimelineMessageActions(sampleMessages, DEFAULT_MESSAGE_ACTION_CAPABILITIES);
    await act(async () => {
      const ok = await result.current.regenerate(sampleMessages[3]!, plans.get("a2")!);
      expect(ok).toBe(false);
    });

    expect(result.current.capabilities.regenerate).toBe(false);
    expect(result.current.capabilities.fork).toBe(true);
  });

  it("uses native session.branch(through_row_id) and falls back to createBranchSession when unsupported", async () => {
    const branchLiveSession = vi
      .fn()
      .mockRejectedValueOnce(new Error("Extra inputs are not permitted: through_row_id"))
      .mockResolvedValueOnce({
        session_id: "gw-child",
        stored_session_id: "stored-child-native",
        title: "分支 1",
        message_count: 2,
      });
    const createBranchSession = vi.fn().mockResolvedValue({
      runtimeSessionId: "gw-fallback",
      storedSessionId: "stored-child-fallback",
    });

    const { result } = renderHook(
      () =>
        useMessageActions({
          taskId: "sess-1",
          restSessionId: "sess-1",
          messages: sampleMessages,
          gateway: { branchLiveSession, createBranchSession } as never,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-1"),
        }),
      { wrapper },
    );

    // 1st call: through_row_id rejected → transparently falls back to createBranchSession.
    let branchId: string | null = null;
    await act(async () => {
      branchId = await result.current.forkFromMessage(sampleMessages[1]!, 1);
    });
    expect(branchId).toBe("stored-child-fallback");
    expect(createBranchSession).toHaveBeenCalledTimes(1);

    // 2nd call: native session.branch succeeds directly.
    await act(async () => {
      branchId = await result.current.forkFromMessage(sampleMessages[1]!, 1);
    });
    expect(branchId).toBe("stored-child-native");
    expect(branchLiveSession).toHaveBeenCalledWith(
      "gw-1",
      expect.objectContaining({ throughRowId: 102 }),
    );
  });

  it("H319: resolves missing rowId from fetchSessionMessages before calling branchLiveSession for consecutive forks", async () => {
    const unhydratedBranchMessages: ChatMessage[] = [
      { id: "branch-1-u1", role: "user", createdAt: 1000, text: "第一轮" },
      { id: "branch-2-a1", role: "assistant", createdAt: 2000, status: "complete", text: "第一答" },
      { id: "branch-3-u2", role: "user", createdAt: 3000, text: "第二轮" },
      { id: "branch-4-a2", role: "assistant", createdAt: 4000, status: "complete", text: "第二答" },
    ];
    fetchSessionMessagesMock.mockResolvedValueOnce({
      session_id: "sess-b",
      messages: [
        { id: 301, session_id: "sess-b", role: "user", content: "第一轮", timestamp: 1 },
        { id: 302, session_id: "sess-b", role: "assistant", content: "第一答", timestamp: 2 },
        { id: 303, session_id: "sess-b", role: "user", content: "第二轮", timestamp: 3 },
        { id: 304, session_id: "sess-b", role: "assistant", content: "第二答", timestamp: 4 },
      ],
    });
    const branchLiveSession = vi.fn().mockResolvedValueOnce({
      session_id: "gw-c",
      stored_session_id: "sess-c",
      title: "分支 C",
      message_count: 2,
    });
    const createBranchSession = vi.fn();

    const { result } = renderHook(
      () =>
        useMessageActions({
          taskId: "sess-b",
          restSessionId: "sess-b",
          ownerProfile: "work",
          messages: unhydratedBranchMessages,
          gateway: { branchLiveSession, createBranchSession } as never,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-b"),
        }),
      { wrapper },
    );

    let childId: string | null = null;
    await act(async () => {
      childId = await result.current.forkFromMessage(unhydratedBranchMessages[1]!, 1);
    });

    expect(childId).toBe("sess-c");
    expect(fetchSessionMessagesMock).toHaveBeenCalledWith("sess-b", undefined, "work");
    expect(branchLiveSession).toHaveBeenCalledWith(
      "gw-b",
      expect.objectContaining({
        throughRowId: 302,
        matchRole: "assistant",
        matchText: "第一答",
        sameRoleOrdinal: 0,
        persistentSessionId: "sess-b",
        profile: "work",
      }),
    );
    expect(createBranchSession).not.toHaveBeenCalled();
  });

  it("H319 P2-2: passes derived owner profile consistently when ownerProfile prop is omitted", async () => {
    const unhydrated: ChatMessage[] = [
      { id: "branch-1", role: "user", createdAt: 1000, text: "问" },
    ];
    fetchSessionMessagesMock.mockResolvedValueOnce({
      session_id: "sess-b",
      messages: [{ id: 401, session_id: "sess-b", role: "user", content: "问", timestamp: 1 }],
    });
    const branchLiveSession = vi.fn().mockResolvedValueOnce({
      session_id: "gw-c",
      stored_session_id: "sess-c",
      title: "分支 C",
      message_count: 1,
    });

    const { result } = renderHook(
      () =>
        useMessageActions({
          taskId: "sess-b",
          restSessionId: "sess-b",
          sessionSummary: {
            id: "sess-b",
            parent_session_id: null,
            model: "gpt-5.4",
            title: "分叉测试",
            started_at: 1,
            ended_at: null,
            message_count: 1,
            input_tokens: 0,
            output_tokens: 0,
            estimated_cost_usd: null,
            profile: "work",
          },
          messages: unhydrated,
          gateway: { branchLiveSession, createBranchSession: vi.fn() } as never,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-b"),
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current.forkFromMessage(unhydrated[0]!, 0);
    });

    expect(fetchSessionMessagesMock).toHaveBeenCalledWith("sess-b", undefined, "work");
    expect(branchLiveSession).toHaveBeenCalledWith(
      "gw-b",
      expect.objectContaining({ throughRowId: 401, profile: "work" }),
    );
  });

  it("H367: editAndResend preserves attached file/directory wire markers when editing prose", async () => {
    confirmMock.mockResolvedValueOnce(true);
    const editSessionMessage = vi.fn().mockResolvedValue({ edited: true });
    const withAttachments: ChatMessage[] = [
      {
        id: "u-att",
        rowId: 501,
        role: "user",
        createdAt: 1000,
        text: "帮我检查日志",
        attachments: [
          { kind: "file", name: "report.pdf", path: "/Users/enzo/docs/report.pdf" },
          { kind: "directory", name: "logs", path: "/Users/enzo/work/logs" },
        ],
        preservedAttachmentMarkers: [
          "[User attached file: /Users/enzo/docs/report.pdf]",
          "[User attached directory: /Users/enzo/work/logs]",
        ],
      },
      { id: "a-att", rowId: 502, role: "assistant", createdAt: 2000, status: "complete", text: "好的" },
    ];

    const { result } = renderHook(
      () =>
        useMessageActions({
          taskId: "sess-att",
          restSessionId: "sess-att",
          messages: withAttachments,
          gateway: { editSessionMessage } as never,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-att"),
        }),
      { wrapper },
    );

    const plans = planTimelineMessageActions(withAttachments, DEFAULT_MESSAGE_ACTION_CAPABILITIES);
    await act(async () => {
      const ok = await result.current.editAndResend(withAttachments[0]!, "重点看 502 报错", plans.get("u-att")!);
      expect(ok).toBe(true);
    });

    expect(editSessionMessage).toHaveBeenCalledWith(
      "gw-att",
      expect.objectContaining({
        rowId: 501,
        text: "[User attached file: /Users/enzo/docs/report.pdf]\n\n[User attached directory: /Users/enzo/work/logs]\n\n重点看 502 报错",
      }),
    );
  });

  it("P1-4: enables edit/regenerate on attachment-only turns, preserves markers on earlier-turn regenerate, and never prefills raw markers on rewind", async () => {
    confirmMock.mockResolvedValue(true);
    const editSessionMessage = vi.fn().mockResolvedValue({ edited: true });
    const undoSessionTurns = vi.fn().mockResolvedValue({
      removed: 2,
      turns: 1,
      text: "[User attached file: /Users/enzo/docs/only.pdf]",
    });
    const prefill = vi.fn();

    const conversation: ChatMessage[] = [
      {
        id: "u-earlier",
        rowId: 601,
        role: "user",
        createdAt: 1000,
        text: "对比报告",
        attachments: [{ kind: "file", name: "spec.pdf", path: "/Users/enzo/docs/spec.pdf" }],
        preservedAttachmentMarkers: ["[User attached file: /Users/enzo/docs/spec.pdf]"],
      },
      { id: "a-earlier", rowId: 602, role: "assistant", createdAt: 2000, status: "complete", text: "第一版分析" },
      {
        id: "u-att-only",
        rowId: 603,
        role: "user",
        createdAt: 3000,
        attachments: [{ kind: "file", name: "only.pdf", path: "/Users/enzo/docs/only.pdf" }],
        preservedAttachmentMarkers: ["[User attached file: /Users/enzo/docs/only.pdf]"],
      },
      { id: "a-att-only", rowId: 604, role: "assistant", createdAt: 4000, status: "complete", text: "纯附件回复" },
    ];

    const plans = planTimelineMessageActions(conversation, DEFAULT_MESSAGE_ACTION_CAPABILITIES);
    expect(plans.get("u-att-only")?.canEdit).toBe(true);
    expect(plans.get("a-att-only")?.canRegenerate).toBe(true);
    expect(plans.get("a-earlier")?.canRegenerate).toBe(true);

    const { result } = renderHook(
      () =>
        useMessageActions({
          taskId: "sess-p14",
          restSessionId: "sess-p14",
          messages: conversation,
          gateway: { editSessionMessage, undoSessionTurns } as never,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-p14"),
          onPrefillComposer: prefill,
        }),
      { wrapper },
    );

    // 1. Editing prose back to empty still saves when preservedAttachmentMarkers exist.
    await act(async () => {
      const ok = await result.current.editAndResend(conversation[0]!, "", plans.get("u-earlier")!);
      expect(ok).toBe(true);
    });
    expect(editSessionMessage).toHaveBeenLastCalledWith(
      "gw-p14",
      expect.objectContaining({
        rowId: 601,
        text: "[User attached file: /Users/enzo/docs/spec.pdf]",
      }),
    );

    // 2. Regenerating an earlier assistant reply preserves attachment markers on the wire.
    await act(async () => {
      const ok = await result.current.regenerate(conversation[1]!, plans.get("a-earlier")!);
      expect(ok).toBe(true);
    });
    expect(editSessionMessage).toHaveBeenLastCalledWith(
      "gw-p14",
      expect.objectContaining({
        rowId: 601,
        text: "[User attached file: /Users/enzo/docs/spec.pdf]\n\n对比报告",
      }),
    );

    // 3. Rewinding an attachment-only user turn never prefills raw `[User attached ...]` markers.
    await act(async () => {
      const ok = await result.current.rewindToMessage(conversation[2]!, plans.get("u-att-only")!);
      expect(ok).toBe(true);
    });
    expect(prefill).not.toHaveBeenCalled();
  });
});
