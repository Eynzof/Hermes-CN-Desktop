import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./chat-types";
import { buildTurnNavigatorItems, stabilizeTurnNavigatorItems } from "./turn-navigator";

function msg(overrides: Partial<ChatMessage> & Pick<ChatMessage, "id" | "role">): ChatMessage {
  return {
    createdAt: 1000,
    status: "complete",
    text: "",
    ...overrides,
  };
}

describe("turn-navigator caching and stabilization", () => {
  it("produces identical results between cold and warm caches", () => {
    const messages: ChatMessage[] = [
      msg({ id: "u1", role: "user", text: "first   question\nwith spaces" }),
      msg({
        id: "a1",
        role: "assistant",
        text: "first reply",
        tools: [{ id: "tc1", name: "bash", status: "complete" }] as never,
      }),
      msg({
        id: "u2",
        role: "user",
        text: "",
        images: [{ url: "data:image/png;base64,AA", mimeType: "image/png" }] as never,
      }),
      msg({ id: "a2", role: "assistant", text: "second reply" }),
      msg({ id: "u-skill", role: "user", text: "/skill-hidden" }),
    ];

    const exclude = (m: ChatMessage) => m.text === "/skill-hidden";
    const cold = buildTurnNavigatorItems(messages, exclude);
    const warm = buildTurnNavigatorItems(messages, exclude);
    const fresh = buildTurnNavigatorItems(structuredClone(messages), exclude);

    expect(warm).toEqual(cold);
    expect(warm).toEqual(fresh);
    expect(warm).toHaveLength(2);
    expect(warm[0]?.turnLength).toBe(
      "first   question\nwith spaces".length + "first reply".length + 60,
    );
    expect(warm[1]?.summary).toBe("（图片）");
  });

  it("stabilizes TurnNavigatorItem references and ignores length growth past 480 saturation", () => {
    const u1 = msg({ id: "u1", role: "user", text: "q1" });
    const a1 = msg({ id: "a1", role: "assistant", text: "r".repeat(500) });
    const u2 = msg({ id: "u2", role: "user", text: "q2" });
    const a2Short = msg({ id: "a2", role: "assistant", text: "x".repeat(490), status: "streaming" });
    const a2Longer = msg({ id: "a2", role: "assistant", text: "x".repeat(650), status: "streaming" });

    const prev = buildTurnNavigatorItems([u1, a1, u2, a2Short]);
    const nextPastSat = buildTurnNavigatorItems([u1, a1, u2, a2Longer]);
    const stabilized = stabilizeTurnNavigatorItems(prev, nextPastSat);

    expect(stabilized).toBe(prev);

    // Below 480 saturation or when searchText changes, a new item is returned while earlier turn refs stay intact.
    const a2Below = msg({ id: "a2", role: "assistant", text: "short", status: "streaming" });
    const prevBelow = buildTurnNavigatorItems([u1, a1, u2, a2Below]);
    const a2Grown = msg({ id: "a2", role: "assistant", text: "short more", status: "streaming" });
    const nextBelow = buildTurnNavigatorItems([u1, a1, u2, a2Grown]);
    const stabilizedBelow = stabilizeTurnNavigatorItems(prevBelow, nextBelow);

    expect(stabilizedBelow).not.toBe(prevBelow);
    expect(stabilizedBelow[0]).toBe(prevBelow[0]);
    expect(stabilizedBelow[1]).not.toBe(prevBelow[1]);

    // Appending a new turn preserves earlier item refs.
    const u3 = msg({ id: "u3", role: "user", text: "q3" });
    const withThird = stabilizeTurnNavigatorItems(prev, buildTurnNavigatorItems([u1, a1, u2, a2Short, u3]));
    expect(withThird).toHaveLength(3);
    expect(withThird[0]).toBe(prev[0]);
    expect(withThird[1]).toBe(prev[1]);
  });
});
