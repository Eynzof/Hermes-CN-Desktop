import { describe, expect, it } from "vitest";
import type { HermesUIMessage } from "@hermes/protocol";
import { activityEventMessageIds, toActivityEvents, turnActivitySummaries } from "./activity-events";

const T = 1_796_400_000_000;

function msg(overrides: Partial<HermesUIMessage> & Pick<HermesUIMessage, "id" | "role" | "parts">): HermesUIMessage {
  return { sessionId: "s", createdAt: T, status: "complete", ...overrides } as HermesUIMessage;
}

const user = msg({ id: "u1", role: "user", parts: [{ type: "text", text: "跑一下测试" }] });
const assistant = msg({
  id: "a1",
  role: "assistant",
  createdAt: T + 1000,
  parts: [
    { type: "reasoning", text: "先看看" },
    { type: "text", text: "我先跑一遍。" },
    { type: "tool", toolCallId: "c1", name: "terminal", state: "done", input: { command: "pnpm test" }, output: "ok", startedAt: T + 2000, completedAt: T + 5000 },
    { type: "steer", text: "顺便看下 lint" },
    { type: "tool", toolCallId: "c2", name: "terminal", state: "error", input: { command: "pnpm lint" }, errorText: "boom", startedAt: T + 6000, completedAt: T + 7000 },
    { type: "text", text: "都跑完了。" },
  ],
});

describe("toActivityEvents", () => {
  it("maps every part in order, with the last text after the last tool marked final", () => {
    const events = toActivityEvents([user, assistant]);
    expect(events.map((e) => e.kind)).toEqual(["user", "reasoning", "assistant_text", "tool", "user", "tool", "assistant_text"]);
    const texts = events.filter((e) => e.kind === "assistant_text");
    expect(texts.map((e) => e.kind === "assistant_text" && e.final)).toEqual([false, true]);
    const steer = events[4];
    expect(steer).toMatchObject({ kind: "user", steer: true, text: "顺便看下 lint" });
    expect(events[3]).toMatchObject({ id: "tool:c1", status: "ok", result: "ok", durationMs: 3000, args: { command: "pnpm test" } });
    expect(events[5]).toMatchObject({ id: "tool:c2", status: "error", result: "boom" });
  });

  it("keeps time monotonic even when parts share a timestamp", () => {
    const events = toActivityEvents([user, assistant]);
    for (let i = 1; i < events.length; i += 1) expect(events[i].at).toBeGreaterThan(events[i - 1].at);
  });

  it("marks nothing final while the reply is still streaming", () => {
    const events = toActivityEvents([user, { ...assistant, status: "streaming" }]);
    expect(events.some((e) => e.kind === "assistant_text" && e.final)).toBe(false);
    expect(events.find((e) => e.id === "tool:c1")).toBeDefined();
  });

  it("uses the core message_id when present", () => {
    const events = toActivityEvents([{ ...assistant, metadata: { messageId: "m-42" } }]);
    expect(events[0].id).toBe("m-42:0");
  });

  it("turns errors into a state event", () => {
    const failed = msg({ id: "a2", role: "assistant", status: "error", parts: [{ type: "text", text: "半截" }] });
    const notice = msg({ id: "n1", role: "system", parts: [{ type: "notice", level: "error", text: "额度用完了" }] });
    const events = toActivityEvents([user, failed, notice]);
    expect(events.filter((e) => e.kind === "state").map((e) => e.kind === "state" && e.detail)).toEqual([undefined, "额度用完了"]);
  });
});

describe("turnActivitySummaries", () => {
  it("adds one line per finished turn with hidden work, keyed by its last assistant message", () => {
    const plain = msg({ id: "a3", role: "assistant", parts: [{ type: "text", text: "你好" }] });
    const user2 = msg({ id: "u2", role: "user", parts: [{ type: "text", text: "嗨" }] });
    const summaries = turnActivitySummaries([user, assistant, user2, plain]);
    expect([...summaries.keys()]).toEqual(["a1"]);
    const line = summaries.get("a1")!;
    expect(line.focusId).toBe("u1:user");
    expect(line.text).toContain("用时");
    expect(line.text).toContain("运行 2 条命令");
  });

  it("skips a turn that is still running", () => {
    expect(turnActivitySummaries([user, { ...assistant, status: "streaming" }]).size).toBe(0);
  });
});

describe("tool descriptions (P1-1)", () => {
  it("passes Core's tool.start description through to the event", () => {
    const withDescription = msg({
      id: "a9",
      role: "assistant",
      parts: [{ type: "tool", toolCallId: "c9", name: "terminal", state: "running", input: {}, description: "运行 pnpm test" } as never],
    });
    expect(toActivityEvents([withDescription])[0]).toMatchObject({ kind: "tool", description: "运行 pnpm test" });
  });
});


describe("activityEventMessageIds", () => {
  it("maps every event id back to its chat message", () => {
    const ids = activityEventMessageIds([user, assistant]);
    for (const event of toActivityEvents([user, assistant])) expect(ids.get(event.id), event.id).toBeDefined();
    expect(ids.get("tool:c2")).toBe("a1");
    expect(ids.get("u1:user")).toBe("u1");
  });
});
