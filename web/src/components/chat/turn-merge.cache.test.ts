import { describe, expect, it } from "vitest";
import type { HermesUIMessage } from "@hermes/protocol";
import {
  hermesUIMessagesToChatMessages,
  legacySessionMessagesToHermesUIMessages,
  mergeHermesUIMessages,
} from "./message-adapter";

function makeFixture(settledTurns: number) {
  const rows: Array<Record<string, unknown>> = [];
  const live: HermesUIMessage[] = [];

  for (let i = 0; i < settledTurns; i++) {
    const turnId = `t${i}`;
    rows.push({
      id: i * 2 + 1,
      session_id: "s1",
      role: "user",
      content: `question ${i}`,
      timestamp: 1000 + i * 10,
      turn_id: turnId,
      message_id: `${turnId}:user`,
    });
    rows.push({
      id: i * 2 + 2,
      session_id: "s1",
      role: "assistant",
      content: `answer ${i} `.repeat(40),
      timestamp: 1001 + i * 10,
      turn_id: turnId,
      finish_reason: "stop",
    });
    live.push({
      id: `lu-${i}`,
      sessionId: "s1",
      role: "user",
      createdAt: 1000 + i * 10,
      status: "complete",
      parts: [{ type: "text", text: `question ${i}` }],
      metadata: { gatewayTurnId: turnId },
    });
    live.push({
      id: `la-${i}`,
      sessionId: "s1",
      role: "assistant",
      createdAt: 1001 + i * 10,
      status: i === 2 ? "error" : "complete",
      parts: [{ type: "text", text: `answer ${i} `.repeat(40) }],
      metadata: { gatewayTurnId: turnId },
    });
  }

  const stored = legacySessionMessagesToHermesUIMessages(rows as never);
  return { stored, live };
}

describe("turn-merge identity cache", () => {
  it("preserves ChatMessage object identity for all settled turns across streaming frames", () => {
    const { stored, live } = makeFixture(20);
    const activeUser: HermesUIMessage = {
      id: "lu-active",
      sessionId: "s1",
      role: "user",
      createdAt: 9_000_000,
      status: "complete",
      parts: [{ type: "text", text: "now" }],
      metadata: { gatewayTurnId: "t-active" },
    };
    const makeFrame = (delta: string): HermesUIMessage[] => [
      ...live,
      activeUser,
      {
        id: "la-active",
        sessionId: "s1",
        role: "assistant",
        createdAt: 9_000_001,
        status: "streaming",
        parts: [{ type: "text", text: delta }],
        metadata: { gatewayTurnId: "t-active" },
      },
    ];

    const frame1 = hermesUIMessagesToChatMessages(mergeHermesUIMessages(stored, makeFrame("a")));
    const frame2 = hermesUIMessagesToChatMessages(mergeHermesUIMessages(stored, makeFrame("ab")));

    expect(frame1.length).toBe(42);
    expect(frame2.length).toBe(42);
    for (let i = 0; i < 41; i++) {
      expect(frame2[i]).toBe(frame1[i]);
    }
    expect(frame2[41]).not.toBe(frame1[41]);
  });

  it("matches uncached structuredClone merge results across state transitions", () => {
    const baseStored: HermesUIMessage[] = [
      {
        id: "s-u1",
        sessionId: "s1",
        role: "user",
        createdAt: 100,
        status: "complete",
        parts: [{ type: "text", text: "run tool" }],
        metadata: { gatewayTurnId: "t1", turnOpen: true },
      },
      {
        id: "s-a1",
        sessionId: "s1",
        role: "assistant",
        createdAt: 101,
        status: "streaming",
        parts: [{ type: "tool", toolCallId: "tc1", name: "bash", state: "running", input: { cmd: "ls" } }],
        metadata: { gatewayTurnId: "t1", turnOpen: true },
      },
    ];
    const liveStep1: HermesUIMessage[] = [
      {
        id: "l-u1",
        sessionId: "s1",
        role: "user",
        createdAt: 100,
        status: "complete",
        parts: [{ type: "text", text: "run tool" }],
        metadata: { gatewayTurnId: "t1" },
      },
      {
        id: "l-a1",
        sessionId: "s1",
        role: "assistant",
        createdAt: 101,
        status: "streaming",
        parts: [{ type: "tool", toolCallId: "tc1", name: "bash", state: "running", input: { cmd: "ls" } }],
        metadata: { gatewayTurnId: "t1", joinedMidway: true },
      },
    ];
    const liveStep2: HermesUIMessage[] = [
      liveStep1[0]!,
      {
        id: "l-a1",
        sessionId: "s1",
        role: "assistant",
        createdAt: 101,
        status: "complete",
        parts: [
          { type: "tool", toolCallId: "tc1", name: "bash", state: "done", input: { cmd: "ls" }, output: "ok" },
          { type: "steer", text: "also check status" },
          { type: "text", text: "done" },
        ],
        metadata: { gatewayTurnId: "t1", persistedId: "p-1", finishReason: "stop" },
      },
    ];
    const closedStored: HermesUIMessage[] = [
      { ...baseStored[0]!, metadata: { gatewayTurnId: "t1" } },
      {
        ...baseStored[1]!,
        status: "complete",
        parts: [
          { type: "tool", toolCallId: "tc1", name: "bash", state: "done", input: { cmd: "ls" }, output: "ok" },
          { type: "text", text: "done" },
        ],
        metadata: { gatewayTurnId: "t1", persistedId: "p-1", finishReason: "stop" },
      },
    ];
    const errorLive: HermesUIMessage[] = [
      liveStep1[0]!,
      {
        id: "l-a1",
        sessionId: "s1",
        role: "assistant",
        createdAt: 101,
        status: "error",
        parts: [{ type: "text", text: "unsaved partial output" }],
        metadata: { gatewayTurnId: "t1" },
      },
    ];

    const sequence: Array<[HermesUIMessage[], HermesUIMessage[]]> = [
      [baseStored, liveStep1],
      [baseStored, liveStep1],
      [baseStored, liveStep2],
      [closedStored, liveStep2],
      [closedStored, errorLive],
    ];

    for (const [stored, live] of sequence) {
      const cached = mergeHermesUIMessages(stored, live);
      const fresh = mergeHermesUIMessages(structuredClone(stored), structuredClone(live));
      expect(cached).toEqual(fresh);
    }
  });
});
