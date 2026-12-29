import { describe, expect, it } from "vitest";
import type { GatewayEvent, HermesUIMessage } from "@hermes/protocol";
import { mergeHermesUIMessages } from "@/components/chat/message-adapter";
import { createDeltaCoalescer } from "@/lib/gateway-delta-coalescer";
import { createEmptyChatRuntime, reduceGatewayEvent } from "@/stores/chat";

describe("H200 Batch 4 live IM observer mirroring & active_turn reconciliation", () => {
  it("hydrates bounded truncated active_turn snapshot, merges UTF-16 offset deltas, handles attempt retry reset, and deduplicates active tools", () => {
    let rt = createEmptyChatRuntime(1_000);
    rt.ownerProfile = "research";

    // 1. Install session.info from session.resume containing session_surface_mode + truncated active_turn
    rt = reduceGatewayEvent(
      rt,
      {
        type: "session.info",
        session_id: "im-1",
        payload: {
          running: true,
          session_surface_mode: "live_im",
          execution_generation: 3,
          authority_epoch: 1,
          pending: [
            {
              admission_id: "adm-1",
              input_id: "in-1",
              status: "started",
              text: "你好世界",
              display_text: "你好世界",
              display_truncated: false,
              display_kind: null,
              automation: false,
              execution_generation: 3,
              authority_epoch: 1,
            },
          ],
          active_turn: {
            turn_id: "turn-1",
            admission_id: "adm-1",
            segment: 0,
            attempt: 1,
            offset: 40_000,
            text: "🌙".repeat(8),
            truncated: true,
            tools: [{ tool_id: "call-1", name: "read_file" }],
          },
        },
      } as GatewayEvent,
      2_000,
    );

    expect(rt.sessionSurfaceMode).toBe("live_im");
    expect(rt.streamStatus).toBe("streaming");
    expect(rt.activeStreamCursor).toMatchObject({
      turnId: "turn-1",
      segment: 0,
      attempt: 1,
      offset: 40_000,
      truncated: true,
    });
    const userMsg = rt.messages.find((m) => m.role === "user");
    expect(userMsg?.parts).toEqual([{ type: "text", text: "你好世界" }]);

    const assistant1 = rt.messages.find((m) => m.id === rt.activeAssistantId);
    expect(assistant1?.metadata?.gatewayTurnId).toBe("turn-1");
    expect(assistant1?.parts.some((p) => p.type === "tool" && p.toolCallId === "call-1" && p.state === "running")).toBe(true);
    const initialText = assistant1?.parts
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("");
    expect(initialText).toContain("🌙".repeat(8));
    expect(initialText).toContain("省略");

    // 2. Contiguous UTF-16 delta at offset 40_000 appends cleanly; covered offset (end <= 40_000) is dropped,
    // and partial overlap slices only the uncovered tail.
    rt = reduceGatewayEvent(
      rt,
      {
        type: "message.delta",
        session_id: "im-1",
        turn_id: "turn-1",
        session_seq: 11,
        payload: { turn_id: "turn-1", segment: 0, attempt: 1, offset: 39_980, text: "stale-prefix" },
      } as GatewayEvent,
      2_100,
    );
    rt = reduceGatewayEvent(
      rt,
      {
        type: "message.delta",
        session_id: "im-1",
        turn_id: "turn-1",
        session_seq: 12,
        payload: { turn_id: "turn-1", segment: 0, attempt: 1, offset: 40_000, text: "尾部续写" },
      } as GatewayEvent,
      2_200,
    );
    rt = reduceGatewayEvent(
      rt,
      {
        type: "message.delta",
        session_id: "im-1",
        turn_id: "turn-1",
        session_seq: 13,
        payload: { turn_id: "turn-1", segment: 0, attempt: 1, offset: 40_002, text: "续写!" },
      } as GatewayEvent,
      2_250,
    );
    const afterTail = rt.messages
      .find((m) => m.id === rt.activeAssistantId)
      ?.parts.filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("");
    expect(afterTail).not.toContain("stale-prefix");
    expect(afterTail).toContain("尾部续写!");
    expect(afterTail).not.toContain("尾部续写续写!");
    expect(rt.activeStreamCursor?.offset).toBe(40_005);

    // 3. Duplicate tool.start for call-1 updates in place without duplicating the tool part.
    rt = reduceGatewayEvent(
      rt,
      {
        type: "tool.start",
        session_id: "im-1",
        turn_id: "turn-1",
        session_seq: 14,
        payload: { tool_id: "call-1", name: "read_file", args: { path: "README.md" } },
      } as GatewayEvent,
      2_300,
    );
    const toolParts = rt.messages
      .find((m) => m.id === rt.activeAssistantId)
      ?.parts.filter((p) => p.type === "tool" && p.toolCallId === "call-1");
    expect(toolParts).toHaveLength(1);

    // 4. Retry attempt=2, offset=0 discards old attempt text and rebuilds cleanly from offset 0.
    rt = reduceGatewayEvent(
      rt,
      {
        type: "message.delta",
        session_id: "im-1",
        turn_id: "turn-1",
        session_seq: 15,
        payload: { turn_id: "turn-1", segment: 0, attempt: 2, offset: 0, text: "重试后的全新回复" },
      } as GatewayEvent,
      2_400,
    );
    // Stale attempt=1 delta arriving after attempt=2 is dropped.
    rt = reduceGatewayEvent(
      rt,
      {
        type: "message.delta",
        session_id: "im-1",
        turn_id: "turn-1",
        session_seq: 16,
        payload: { turn_id: "turn-1", segment: 0, attempt: 1, offset: 40_005, text: "ghost-attempt-1" },
      } as GatewayEvent,
      2_500,
    );
    const retryText = rt.messages
      .find((m) => m.id === rt.activeAssistantId)
      ?.parts.filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("");
    expect(retryText).toBe("重试后的全新回复");
    expect(rt.activeStreamCursor).toMatchObject({
      turnId: "turn-1",
      attempt: 2,
      segment: 0,
      offset: "重试后的全新回复".length,
      truncated: false,
    });
  });

  it("reconciles IM user prompt by admission_id across session.info + message.start and binds persisted_turn row IDs on message.complete without duplicate bubbles", () => {
    let rt = createEmptyChatRuntime(1_000);
    rt.ownerProfile = "default";

    // session.info announces pending admission
    rt = reduceGatewayEvent(
      rt,
      {
        type: "session.info",
        session_id: "im-2",
        payload: {
          session_surface_mode: "live_im",
          pending: [
            {
              admission_id: "adm-9",
              input_id: "sub-9",
              status: "started",
              text: "来自飞书的问题",
              display_text: "来自飞书的问题",
              display_truncated: false,
              display_kind: null,
              automation: false,
            },
          ],
        },
      } as GatewayEvent,
      1_100,
    );

    // message.start repeats the same admission_id + display_text -> must NOT create a second user bubble!
    rt = reduceGatewayEvent(
      rt,
      {
        type: "message.start",
        session_id: "im-2",
        admission_id: "adm-9",
        turn_id: "turn-9",
        session_seq: 1,
        payload: {
          turn_id: "turn-9",
          display_text: "来自飞书的问题",
          display_truncated: false,
        },
      } as GatewayEvent,
      1_200,
    );

    expect(rt.messages.filter((m) => m.role === "user")).toHaveLength(1);

    rt = reduceGatewayEvent(
      rt,
      {
        type: "message.delta",
        session_id: "im-2",
        admission_id: "adm-9",
        turn_id: "turn-9",
        session_seq: 2,
        payload: { turn_id: "turn-9", attempt: 1, segment: 0, offset: 0, text: "已收到" },
      } as GatewayEvent,
      1_300,
    );

    rt = reduceGatewayEvent(
      rt,
      {
        type: "message.complete",
        session_id: "im-2",
        admission_id: "adm-9",
        turn_id: "turn-9",
        session_seq: 3,
        payload: {
          status: "complete",
          text: "已收到",
          persisted_turn: {
            row_ids: [101, 102],
            complete: true,
            user_row_id: 101,
            user_row_ids: [101],
            final_assistant_row_id: 102,
            submission_id: "sub-9",
          },
        },
      } as GatewayEvent,
      1_400,
    );

    expect(rt.activeStreamCursor).toBeUndefined();
    const liveUser = rt.messages.find((m) => m.role === "user");
    const liveAssistant = rt.messages.find((m) => m.role === "assistant");
    expect(liveUser?.metadata?.persistedId).toBe(101);
    expect(liveAssistant?.metadata?.persistedId).toBe(102);

    // Merging with committed REST rows carrying the same persisted IDs yields exactly 1 user + 1 assistant (zero duplicates!).
    const stored: HermesUIMessage[] = [
      {
        id: "stored-101",
        sessionId: "im-2",
        role: "user",
        createdAt: 1_200,
        status: "complete",
        parts: [{ type: "text", text: "来自飞书的问题" }],
        metadata: { persistedId: 101, clientMessageId: "sub-9" },
      },
      {
        id: "stored-102",
        sessionId: "im-2",
        role: "assistant",
        createdAt: 1_400,
        status: "complete",
        parts: [{ type: "text", text: "已收到" }],
        metadata: { persistedId: 102, gatewayTurnId: "turn-9" },
      },
    ];
    const merged = mergeHermesUIMessages(stored, rt.messages);
    expect(merged.filter((m) => m.role === "user")).toHaveLength(1);
    expect(merged.filter((m) => m.role === "assistant")).toHaveLength(1);
  });

  it("delta coalescer preserves first offset and splits on attempt/segment/non-contiguous offset changes", () => {
    const delivered: GatewayEvent[] = [];
    const callbacks: Array<() => void> = [];
    const coalescer = createDeltaCoalescer((ev) => delivered.push(ev), {
      requestFrame: (cb) => {
        callbacks.push(cb);
        return callbacks.length;
      },
      cancelFrame: () => {},
    });

    // Two contiguous deltas in attempt 1: offsets 0 ("ab") + 2 ("cd") -> merged with offset 0, text "abcd".
    coalescer.dispatch({
      type: "message.delta",
      session_id: "im-1",
      turn_id: "t1",
      session_seq: 1,
      payload: { turn_id: "t1", attempt: 1, segment: 0, offset: 0, text: "ab" },
    } as GatewayEvent);
    coalescer.dispatch({
      type: "message.delta",
      session_id: "im-1",
      turn_id: "t1",
      session_seq: 2,
      payload: { turn_id: "t1", attempt: 1, segment: 0, offset: 2, text: "cd" },
    } as GatewayEvent);
    // Attempt 2 at offset 0 MUST flush attempt 1 first, never concatenate across attempts!
    coalescer.dispatch({
      type: "message.delta",
      session_id: "im-1",
      turn_id: "t1",
      session_seq: 3,
      payload: { turn_id: "t1", attempt: 2, segment: 0, offset: 0, text: "retry" },
    } as GatewayEvent);
    coalescer.flush();

    expect(delivered).toHaveLength(2);
    expect(delivered[0]?.payload).toMatchObject({ attempt: 1, segment: 0, offset: 0, text: "abcd" });
    expect(delivered[1]?.payload).toMatchObject({ attempt: 2, segment: 0, offset: 0, text: "retry" });
  });
});
