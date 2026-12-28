import { describe, expect, it } from "vitest";
import type { HermesUIMessage } from "@hermes/protocol";
import { reduceGatewayEvent } from "./reducer";
import { applyPromptReceipt } from "./turn-routing";
import { createEmptyChatRuntime } from "./types";

const reply: HermesUIMessage = {
  id: "optimistic", sessionId: "s", role: "assistant", createdAt: 100,
  status: "streaming", parts: [], metadata: { clientMessageId: "local" },
};

describe("admission ownership", () => {
  it.each(["streaming", "complete"] as const)("rejects a %s timestamp candidate with a foreign admission", (status) => {
    const other: HermesUIMessage = {
      ...reply, id: "other", status, parts: [{ type: "text", text: "foreign" }],
      metadata: { gatewayTurnId: "turn-Y", admissionId: "Y" },
    };
    const runtime = { ...createEmptyChatRuntime(), messages: [other, reply], activeAssistantId: other.id };
    const receipt = { status: "started", admission_id: "X" };
    const after = applyPromptReceipt(runtime, reply, receipt);
    expect(after.messages).toHaveLength(2);
    expect(after.messages[0]).toEqual(other);
    expect(after.messages[1]?.parts).toEqual([]);
    expect(after.messages[1]?.metadata?.admissionId).toBe("X");
    expect(after.messages[1]?.metadata?.gatewayTurnId).toBeUndefined();
  });

  it.each(["started", "queued"])("rejects a conflicting %s receipt even with a matching early candidate", (status) => {
    const local = { ...reply, metadata: { ...reply.metadata, admissionId: "X" } };
    const other = { ...reply, id: "other", metadata: { gatewayTurnId: "turn-Y", admissionId: "Y" } };
    const runtime = { ...createEmptyChatRuntime(), messages: [other, local] };
    const receipt = { status, turn_id: "turn-Y", admission_id: "Y" };
    expect(applyPromptReceipt(runtime, local, receipt)).toBe(runtime);
  });

  it.each([undefined, "turn-X"])("drops conflicting deltas on the active assistant (turn=%s)", (turn) => {
    const local = { ...reply, metadata: { gatewayTurnId: "turn-X", admissionId: "X" } };
    const runtime = { ...createEmptyChatRuntime(), messages: [local], activeAssistantId: local.id };
    const after = reduceGatewayEvent(runtime, {
      type: "message.delta", session_id: "s", payload: { turn_id: turn, admission_id: "Y", text: "foreign" },
    });
    expect(after.messages).toEqual([local]);
  });
});
