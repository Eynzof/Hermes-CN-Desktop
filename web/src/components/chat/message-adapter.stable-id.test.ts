import { describe, expect, it } from "vitest";
import type { GatewayEvent, HermesUIMessage, SessionMessage } from "@hermes/protocol";
import { createEmptyChatRuntime, reduceGatewayEvent } from "@/stores/chat";
import { legacySessionMessagesToHermesUIMessages, mergeHermesUIMessages } from "./message-adapter";

const row = (overrides: Partial<SessionMessage> & Record<string, unknown>): SessionMessage => ({
  session_id: "s1", content: null, tool_call_id: null, tool_calls: null, tool_name: null,
  timestamp: 100, token_count: null, finish_reason: null, reasoning: null, reasoning_details: null,
  codex_reasoning_items: null, reasoning_content: null, ...overrides,
}) as SessionMessage;

describe("P0-1 stable message ids (P0-2 protocol)", () => {
  it("reads message_id from persisted rows and message.start", () => {
    const [user, assistant] = legacySessionMessagesToHermesUIMessages([
      row({ id: 1, role: "user", content: "问", message_id: "m-u" }),
      row({ id: 2, role: "assistant", content: "答", finish_reason: "stop", message_id: "m-a", turn_id: "t1" }),
    ]);
    expect(user?.metadata?.messageId).toBe("m-u");
    expect(assistant?.metadata).toMatchObject({ messageId: "m-a", gatewayTurnId: "t1" });

    const runtime = reduceGatewayEvent(createEmptyChatRuntime(0),
      { type: "message.start", session_id: "s1", payload: { turn_id: "t1", message_id: "m-a" } } as GatewayEvent, 10);
    expect(runtime.messages.at(-1)?.metadata).toMatchObject({ messageId: "m-a", gatewayTurnId: "t1" });
  });

  it("aligns on a matching stable id even when the visible text diverged", () => {
    const stored = legacySessionMessagesToHermesUIMessages([
      row({ id: 2, role: "assistant", content: "最终回复（落库版）", finish_reason: "stop", message_id: "m-a" }),
    ]);
    const live: HermesUIMessage[] = [{
      id: "live-a", sessionId: "s1", role: "assistant", createdAt: 100_000, status: "complete",
      parts: [{ type: "text", text: "最终回复（流式版，空格丢了）" }], metadata: { messageId: "m-a" },
    }];
    const merged = mergeHermesUIMessages(stored, live);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.parts).toEqual([{ type: "text", text: "最终回复（落库版）" }]);
  });

  it("falls back to the existing alignment when ids are absent", () => {
    const stored = legacySessionMessagesToHermesUIMessages([
      row({ id: 2, role: "assistant", content: "好的。", finish_reason: "stop" }),
    ]);
    const live: HermesUIMessage[] = [{
      id: "live-a", sessionId: "s1", role: "assistant", createdAt: 100_000, status: "complete",
      parts: [{ type: "text", text: "好的。" }],
    }];
    expect(mergeHermesUIMessages(stored, live)).toHaveLength(1);
  });
});
