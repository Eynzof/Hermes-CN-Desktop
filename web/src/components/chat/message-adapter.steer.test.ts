import { describe, expect, it } from "vitest";
import type { HermesUIMessage, SessionMessage } from "@hermes/protocol";
import {
  hermesUIMessagesToChatMessages,
  legacySessionMessagesToHermesUIMessages,
  mergeHermesUIMessages,
  splitSteerInjections,
  steerRowText,
} from "./message-adapter";

const ui = (overrides: Partial<HermesUIMessage>): HermesUIMessage => ({
  id: "x",
  sessionId: "s1",
  role: "assistant",
  createdAt: 1,
  status: "complete",
  parts: [],
  ...overrides,
});

function shape(messages: HermesUIMessage[]) {
  return messages.map((message) => [
    message.role,
    message.parts.map((part) => `${part.type}:${"text" in part ? part.text : ""}`).join("|"),
  ]);
}

function row(overrides: Partial<SessionMessage>): SessionMessage {
  return {
    id: 1,
    session_id: "s1",
    role: "assistant",
    content: null,
    tool_call_id: null,
    tool_calls: null,
    tool_name: null,
    timestamp: 100,
    token_count: null,
    finish_reason: null,
    reasoning: null,
    reasoning_details: null,
    codex_reasoning_items: null,
    reasoning_content: null,
    ...overrides,
  } as SessionMessage;
}

const call = (id: string, name: string) => ({
  id,
  type: "function" as const,
  function: { name, arguments: JSON.stringify({ command: "ls" }) },
});

describe("splitSteerInjections", () => {
  it("returns content untouched without a marker", () => {
    expect(splitSteerInjections("plain output")).toEqual({ content: "plain output", steers: [] });
    expect(splitSteerInjections(null)).toEqual({ content: null, steers: [] });
  });

  it("splits one or more Core steer injections off a tool result", () => {
    expect(
      splitSteerInjections("exit 0\n\nUser injection prompt: 改用 pnpm\n\nUser injection prompt: User injection prompt: 顺便跑 lint"),
    ).toEqual({ content: "exit 0", steers: ["改用 pnpm", "顺便跑 lint"] });
  });
});

describe("stored steer restoration", () => {
  it("restores a steer delivered during tools as a bubble after that tool batch, in the same turn", () => {
    const messages = legacySessionMessagesToHermesUIMessages([
      row({ id: 1, role: "user", content: "整理一下仓库" }),
      row({ id: 2, role: "assistant", content: "先看看。", tool_calls: [call("c1", "terminal"), call("c2", "read_file")] }),
      row({ id: 3, role: "tool", tool_call_id: "c1", tool_name: "terminal", content: "a.txt" }),
      row({ id: 4, role: "tool", tool_call_id: "c2", tool_name: "read_file", content: "hello\n\nUser injection prompt: 别动 a.txt" }),
      row({ id: 5, role: "assistant", content: "好的，不动 a.txt。" }),
    ]);

    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(messages[1]!.parts.map((part) => part.type)).toEqual(["text", "tool", "tool", "steer", "text"]);
    const tool = messages[1]!.parts[2];
    expect(tool).toMatchObject({ type: "tool", output: "hello" });

    const chat = hermesUIMessagesToChatMessages(messages);
    expect(chat[1]!.blocks?.map((block) => block.type)).toEqual(["text", "tool", "tool", "steer", "text"]);
    expect(chat[1]!.blocks?.[3]).toEqual({ type: "steer", text: "别动 a.txt" });
    // 复制回复时不夹带用户的补充
    expect(chat[1]!.text).toBe("先看看。好的，不动 a.txt。");
  });
});

describe("live steer vs persisted history", () => {
  const liveRedirected = [
    ui({ id: "live-user-5", role: "user", createdAt: 5_000, parts: [{ type: "text", text: "写个脚本" }], metadata: { historyBoundaryId: null } }),
    ui({
      id: "live-assistant-5",
      createdAt: 5_000,
      status: "streaming",
      parts: [{ type: "text", text: "好的，我先" }, { type: "steer", text: "改用 Python" }, { type: "text", text: "用 Python 写。" }],
    }),
  ];
  const storedRedirected = [
    ui({ id: "stored-1", role: "user", createdAt: 5_000, parts: [{ type: "text", text: "写个脚本" }] }),
    ui({ id: "stored-2", createdAt: 6_000, parts: [{ type: "text", text: "好的，我先" }] }),
    ui({ id: "stored-3", role: "user", createdAt: 7_000, parts: [{ type: "text", text: "改用 Python" }] }),
    ui({ id: "stored-4", createdAt: 8_000, parts: [{ type: "text", text: "用 Python 写。" }] }),
  ];
  const expected = [
    ["user", "text:写个脚本"],
    ["assistant", "text:好的，我先"],
    ["user", "text:改用 Python"],
    ["assistant", "text:用 Python 写。"],
  ];

  it("does not duplicate a redirect correction that Core persisted as a user row", () => {
    expect(shape(mergeHermesUIMessages(storedRedirected, liveRedirected))).toEqual(expected);
  });

  it("does not duplicate it on a mid-turn history refetch either", () => {
    expect(shape(mergeHermesUIMessages(storedRedirected.slice(0, 3), liveRedirected))).toEqual(expected);
  });

  it("keeps the steer inline while it is not persisted yet", () => {
    expect(shape(mergeHermesUIMessages(storedRedirected.slice(0, 1), liveRedirected))).toEqual([
      ["user", "text:写个脚本"],
      ["assistant", "text:好的，我先|steer:改用 Python|text:用 Python 写。"],
    ]);
  });
});

describe("新内核独立落库的 steer 行（display_kind = steer）", () => {
  const marker = (text: string) =>
    "[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position; not tool output and not a new delivery when replayed from conversation history]\n"
    + `User injection prompt: ${text}\n[/OUT-OF-BAND USER MESSAGE]`;
  const row = (extra: Record<string, unknown>): SessionMessage => ({
    id: 7, session_id: "s1", role: "user", content: marker("改用 Python"), timestamp: 10, display_kind: "steer", ...extra,
  } as SessionMessage);

  it("优先用 REST 给的 display_content", () => {
    expect(steerRowText(row({ display_content: "改用 Python" }))).toBe("改用 Python");
  });

  it("没有 display_content 时去掉带外标记", () => {
    expect(steerRowText(row({}))).toBe("改用 Python");
    const [message] = legacySessionMessagesToHermesUIMessages([row({})]);
    expect(message).toMatchObject({ role: "user", parts: [{ type: "text", text: "改用 Python" }] });
  });

  it("普通 user 行不受影响", () => {
    expect(steerRowText(row({ display_kind: undefined }))).toBeUndefined();
  });
});

describe("前置 steer 归位与同文本去重", () => {
  it("后台通知回合被用户抢先打断且空助手行丢弃后，历史回放与实时合并都不会把提问变成重复的回复途中补充", () => {
    const turnId = "turn-bg-interrupt";
    const storedRows: SessionMessage[] = [
      row({
        id: 101,
        role: "user",
        content: "[IMPORTANT: 2 background processes completed. Treat these results as one batch.]",
        display_kind: "process_complete",
        turn_id: turnId,
        message_id: `${turnId}:user:101`,
        timestamp: 200,
      } as Partial<SessionMessage>),
      row({
        id: 102,
        role: "assistant",
        content: "",
        display_kind: "hidden",
        turn_id: turnId,
        message_id: `${turnId}:assistant`,
        timestamp: 205,
      } as Partial<SessionMessage>),
      row({
        id: 103,
        role: "user",
        content: "检查这一项",
        turn_id: turnId,
        message_id: `${turnId}:user`,
        timestamp: 206,
      } as Partial<SessionMessage>),
      row({
        id: 104,
        role: "assistant",
        content: "已经检查完成。",
        reasoning_content: "先核对目标条目。",
        finish_reason: "stop",
        turn_id: turnId,
        message_id: `${turnId}:assistant`,
        timestamp: 210,
      } as Partial<SessionMessage>),
    ];

    const stored = legacySessionMessagesToHermesUIMessages(storedRows);
    const storedChat = hermesUIMessagesToChatMessages(stored);
    const userTexts = storedChat.filter((m) => m.role === "user").map((m) => m.text);
    expect(userTexts.filter((text) => text === "检查这一项")).toHaveLength(1);
    const storedAssistant = storedChat.find((m) => m.role === "assistant");
    expect(storedAssistant?.blocks?.some((b) => b.type === "steer")).toBe(false);
    expect(storedAssistant?.text).toBe("已经检查完成。");

    const live: HermesUIMessage[] = [
      ui({
        id: "live-user-206",
        role: "user",
        createdAt: 206_000,
        parts: [{ type: "text", text: "检查这一项" }],
        metadata: { gatewayTurnId: turnId },
      }),
      ui({
        id: "live-assistant-206",
        role: "assistant",
        createdAt: 206_000,
        status: "complete",
        parts: [{ type: "text", text: "已经检查完成。" }],
        metadata: { gatewayTurnId: turnId, messageId: `${turnId}:assistant` },
      }),
    ];

    const mergedChat = hermesUIMessagesToChatMessages(mergeHermesUIMessages(stored, live));
    expect(mergedChat.filter((m) => m.role === "user" && m.text === "检查这一项")).toHaveLength(1);
    const mergedAssistant = mergedChat.find((m) => m.role === "assistant");
    expect(mergedAssistant?.blocks?.some((b) => b.type === "steer")).toBe(false);
    expect(mergedAssistant?.text).toBe("已经检查完成。");
  });

  it("助手气泡最开头的 steer 与前一条独立用户气泡同文本时直接去重，不同文本时归位为独立用户气泡", () => {
    const duplicated = hermesUIMessagesToChatMessages([
      ui({ id: "u1", role: "user", createdAt: 1_000, parts: [{ type: "text", text: "检查这一项" }] }),
      ui({
        id: "a1",
        role: "assistant",
        createdAt: 2_000,
        parts: [
          { type: "reasoning", text: "先分析范围。" },
          { type: "steer", text: "检查这一项" },
          { type: "text", text: "已完成检查。" },
        ],
      }),
    ]);
    expect(duplicated.map((m) => [m.role, m.text, m.blocks?.map((b) => b.type)])).toEqual([
      ["user", "检查这一项", undefined],
      ["assistant", "已完成检查。", ["reasoning", "text"]],
    ]);

    const hoisted = hermesUIMessagesToChatMessages([
      ui({
        id: "a2",
        role: "assistant",
        createdAt: 3_000,
        parts: [
          { type: "steer", text: "检查这一项" },
          { type: "text", text: "已完成检查。" },
        ],
      }),
    ]);
    expect(hoisted.map((m) => [m.role, m.text, m.blocks?.map((b) => b.type)])).toEqual([
      ["user", "检查这一项", undefined],
      ["assistant", "已完成检查。", ["text"]],
    ]);
  });

  it("历史行中位于任何助手输出之前的 display_kind=steer 行保持为独立用户气泡且不重复", () => {
    const messages = legacySessionMessagesToHermesUIMessages([
      row({ id: 1, role: "user", content: "检查这一项", turn_id: "t1", message_id: "t1:user", timestamp: 10 } as Partial<SessionMessage>),
      row({ id: 2, role: "user", content: "检查这一项", display_kind: "steer", turn_id: "t1", message_id: "t1:user:2", timestamp: 11 } as Partial<SessionMessage>),
      row({ id: 3, role: "assistant", content: "已确认。", turn_id: "t1", message_id: "t1:assistant", timestamp: 12 } as Partial<SessionMessage>),
    ]);
    expect(shape(messages)).toEqual([
      ["user", "text:检查这一项"],
      ["assistant", "text:已确认。"],
    ]);
  });
});
