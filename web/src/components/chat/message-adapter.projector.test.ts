import { describe, expect, it } from "vitest";
import type { HermesUIMessage } from "@hermes/protocol";
import { createChatMessageProjector, hermesUIMessagesToChatMessages } from "./message-adapter";

function user(id: string, text: string, createdAt = 1): HermesUIMessage {
  return { id, role: "user", createdAt, status: "complete", parts: [{ type: "text", text }] } as HermesUIMessage;
}

function assistant(id: string, text: string, status: HermesUIMessage["status"] = "complete", createdAt = 2): HermesUIMessage {
  return { id, role: "assistant", createdAt, status, parts: [{ type: "text", text }] } as HermesUIMessage;
}

describe("createChatMessageProjector", () => {
  it("matches the stateless projection", () => {
    const project = createChatMessageProjector();
    const input = [user("u1", "你好"), assistant("a1", "在的")];
    expect(project(input)).toEqual(hermesUIMessagesToChatMessages(input));
  });

  it("returns the same array when nothing changed", () => {
    const project = createChatMessageProjector();
    const input = [user("u1", "你好"), assistant("a1", "在的")];
    const first = project(input);
    expect(project(input)).toBe(first);
    expect(project([...input])).toBe(first);
  });

  it("keeps unchanged messages by reference and rebuilds only the streaming one", () => {
    const project = createChatMessageProjector();
    const u1 = user("u1", "第一问");
    const a1 = assistant("a1", "第一答");
    const u2 = user("u2", "第二问", 3);
    const first = project([u1, a1, u2, assistant("a2", "流", "streaming", 4)]);
    const second = project([u1, a1, u2, assistant("a2", "流式输出", "streaming", 4)]);
    expect(second).not.toBe(first);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(second[2]).toBe(first[2]);
    expect(second[3]).not.toBe(first[3]);
    expect(second[3]!.text).toBe("流式输出");
  });

  it("reuses a message whose input object was rebuilt with equal content", () => {
    const project = createChatMessageProjector();
    const first = project([user("u1", "你好"), assistant("a1", "在的")]);
    const second = project([user("u1", "你好"), assistant("a1", "在的")]);
    expect(second).toBe(first);
  });

  it("drops removed messages and appends new ones", () => {
    const project = createChatMessageProjector();
    const u1 = user("u1", "你好");
    const first = project([u1, assistant("a1", "在的")]);
    const second = project([u1]);
    expect(second).toHaveLength(1);
    expect(second[0]).toBe(first[0]);
    const third = project([u1, assistant("a1", "换了")]);
    expect(third[0]).toBe(first[0]);
    expect(third[1]!.text).toBe("换了");
  });
});
