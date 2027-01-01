import { describe, expect, it } from "vitest";
import { createStore } from "jotai";
import {
  HermesUIMessage as HermesUIMessageSchema,
  MessagesResponse,
  type GatewayEvent,
  type HermesUIMessage,
  type SessionMessage,
} from "@hermes/protocol";
import {
  ACTIVE_ASSISTANT_FALLBACK_PROGRESS,
  attachTurnStatsMetadata,
  chatMessageProjectionOptionsFromRuntime,
  deriveAssistantStats,
  hermesUIMessageToChatMessage,
  hermesUIMessagesToChatMessages,
  legacySessionMessagesToHermesUIMessages,
  mergeHermesUIMessages,
  messagesResponseToHermesUIMessages,
  storedMessageToChatMessage,
  storedMessagesToChatMessages,
} from "./message-adapter";
import { stableTextHash } from "@/lib/ui-store";
import {
  bindPromptReceiptAtom,
  chatRuntimeBySessionAtom,
  createEmptyChatRuntime,
  markSessionInterruptedAtom,
  reduceGatewayEvent,
  startPromptAtom,
} from "@/stores/chat";

function sessionMessage(overrides: Partial<SessionMessage>): SessionMessage {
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

function toolCall(id: string, name: string, args: Record<string, unknown>) {
  return {
    id,
    function: {
      name,
      arguments: JSON.stringify(args),
    },
  };
}

function uiMessage(overrides: Partial<HermesUIMessage> = {}): HermesUIMessage {
  return {
    id: "m1",
    sessionId: "s1",
    role: "assistant",
    createdAt: 1_000,
    status: "complete",
    parts: [{ type: "text", text: "hi" }],
    ...overrides,
  };
}

describe("protocol schemas", () => {
  it("validates canonical Hermes UI messages with text, reasoning, tool, notice, and metadata", () => {
    const parsed = HermesUIMessageSchema.parse(uiMessage({
      parts: [
        { type: "reasoning", text: "plan" },
        { type: "tool", toolCallId: "call-1", name: "read_file", state: "done", output: "ok" },
        { type: "image", url: "https://example.test/chart.png", alt: "chart" },
        { type: "text", text: "done" },
        { type: "notice", level: "warning", text: "quota low" },
      ],
      metadata: {
        usage: { tokensInput: 10, tokensOutput: 20, tokensTotal: 30 },
        timing: { startedAt: 100, firstTokenAt: 250, completedAt: 900 },
        model: "gpt-5.4",
        finishReason: "stop",
        costUsd: 0.01,
        costStatus: "estimated",
        persistedId: 42,
      },
    }));

    expect(parsed.parts.map((part) => part.type)).toEqual([
      "reasoning",
      "tool",
      "image",
      "text",
      "notice",
    ]);
    expect(parsed.metadata?.persistedId).toBe(42);
  });

  it("keeps MessagesResponse compatible with legacy messages and optional ui_messages", () => {
    const legacy = MessagesResponse.parse({
      session_id: "s1",
      messages: [sessionMessage({ id: 1, content: "legacy" })],
    });
    const canonical = MessagesResponse.parse({
      session_id: "s1",
      ui_messages: [uiMessage({ id: "ui-1" })],
    });

    expect(legacy.messages).toHaveLength(1);
    expect(canonical.messages).toEqual([]);
    expect(canonical.ui_messages?.[0]?.id).toBe("ui-1");
  });
});

describe("tool card results", () => {
  const args = { path: "out.txt", content: "hello" };
  const start = { type: "tool.start", session_id: "s1", payload: { tool_id: "c1", name: "write_file", args, context: "out.txt" } } as const;

  it.each([
    [{ error: "path is required" }, "path is required"],
    [{ success: false, note: "not a regular file" }, "not a regular file"],
    [{ status: "error", message: "delivery stopped" }, "delivery stopped"],
    [{ status: "failed" }, "工具执行失败"],
    [{ error: null, success: true }, undefined],
    [{ error: " ", message: "error example" }, undefined],
    ["output about an error", undefined],
  ] as const)("keeps live and restored outcomes consistent for %j", (result, expectedError) => {
    const started = reduceGatewayEvent(createEmptyChatRuntime(1), start, 100);
    const finished = reduceGatewayEvent(started, {
      type: "tool.complete", session_id: "s1", payload: { tool_id: "c1", name: "write_file", result },
    }, 200);
    const content = typeof result === "string" ? result : JSON.stringify(result);
    const tool = sessionMessage({ id: 2, role: "tool", tool_name: "write_file", tool_call_id: "c1", content });
    const [history] = storedMessagesToChatMessages([
      sessionMessage({ tool_calls: [toolCall("c1", "write_file", args)] }), tool,
    ]);
    const [live] = hermesUIMessagesToChatMessages(finished.messages);
    for (const view of [live, history]) {
      expect(view.tools?.[0]).toMatchObject({ status: expectedError ? "error" : "done", arguments: args });
      expect(view.tools?.[0]?.error).toBe(expectedError);
    }
    expect(storedMessageToChatMessage(tool)?.tools?.[0]?.error).toBe(expectedError);
  });

  it("preserves context-only events from older gateways", () => {
    const runtime = reduceGatewayEvent(createEmptyChatRuntime(1), {
      ...start, payload: { tool_id: "c1", name: "write_file", context: "legacy path" },
    }, 100);
    expect(hermesUIMessagesToChatMessages(runtime.messages)[0].tools?.[0]?.arguments).toEqual({ context: "legacy path" });
  });
});

describe("message adapter", () => {
  it("drops historical CLI spinner reasoning placeholders", () => {
    const messages = storedMessagesToChatMessages([
      sessionMessage({
        id: 1,
        content: "任务完成。",
        reasoning_content: "ಠ_ಠ deliberating... (⌐■_■) contemplating...",
      }),
    ]);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      text: "任务完成。",
      reasoning: undefined,
    });
    expect(messages[0]?.blocks?.map((block) => block.type)).toEqual(["text"]);
  });

  it("keeps historical real reasoning", () => {
    const messages = storedMessagesToChatMessages([
      sessionMessage({
        id: 1,
        content: "任务完成。",
        reasoning_content: "我在检查上下文和约束。",
      }),
    ]);

    expect(messages[0]).toMatchObject({
      text: "任务完成。",
      reasoning: "我在检查上下文和约束。",
    });
    // 推理发生在正文之前，按真实顺序展示。
    expect(messages[0]?.blocks?.map((block) => block.type)).toEqual([
      "reasoning",
      "text",
    ]);
  });

  it("prefers ui_messages over legacy messages in response adapters", () => {
    const messages = messagesResponseToHermesUIMessages({
      session_id: "s1",
      messages: [sessionMessage({ id: 1, content: "legacy" })],
      ui_messages: [
        uiMessage({ id: "ui-1", parts: [{ type: "text", text: "canonical" }] }),
      ],
    });

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      id: "ui-1",
      parts: [{ type: "text", text: "canonical" }],
    });
  });

  it("hides image transport context when rendering stored user prompts", () => {
    const message = hermesUIMessageToChatMessage(uiMessage({
      id: "stored-user-image",
      role: "user",
      parts: [{
        type: "text",
        text: [
          "[Hermes UI Image]",
          "name=ga.png",
          "description:",
          "This image shows a Google Analytics dashboard.",
          "[/Hermes UI Image]",
          "",
          "阅读这张图片的内容",
        ].join("\n"),
      }],
    }));

    expect(message?.text).toBe("阅读这张图片的内容");
    expect(message?.attachments).toEqual([
      expect.objectContaining({ kind: "image", name: "ga.png" }),
    ]);
  });

  it("extracts stored image attached-at paths without rendering the transport line", () => {
    const path = "/Users/enzo/Library/Application Support/cn.org.hermesagent.desktop/runtime/hermes-home/images/upload.png";
    const message = storedMessageToChatMessage(sessionMessage({
      id: 10,
      session_id: "s1",
      role: "user",
      content: [
        "[Hermes UI Image]",
        "name=upload.png",
        "description:",
        "[User attached image: upload.png]",
        "[/Hermes UI Image]",
        "",
        "图里是什么？",
        "",
        `[Image attached at: ${path}]`,
        "[screenshot]",
      ].join("\n"),
    }));

    expect(message?.text).toBe("图里是什么？");
    expect(message?.images?.[0]?.url).toBe(path);
    expect(message?.attachments).toBeUndefined();
  });

  it("extracts Core native image refs with their original composer label", () => {
    const path = "/opt/hermes/images/upload_20260815_1.png";
    const message = storedMessageToChatMessage(sessionMessage({
      id: 11,
      session_id: "s1",
      role: "user",
      content: [
        "[Hermes UI Image]",
        "name=shot.png",
        "description:",
        "[User attached image: upload_20260815_1.png]",
        "[/Hermes UI Image]",
        "",
        "图里是什么？",
        `@image:${path}`,
        "[screenshot]",
      ].join("\n"),
    }));

    expect(message?.text).toBe("图里是什么？");
    expect(message?.images).toEqual([
      expect.objectContaining({ url: path, name: "shot.png", alt: "shot.png" }),
    ]);
    expect(message?.attachments).toBeUndefined();
  });

  it("extracts structured file and directory cards for stored user turns without leaking raw markers (H367)", () => {
    const withProse = storedMessageToChatMessage(sessionMessage({
      id: 12,
      session_id: "s1",
      role: "user",
      content: [
        "[User attached file: /Users/enzo/docs/report.pdf]",
        "[User attached directory: /Users/enzo/work/logs]",
        "",
        "帮我对比报告和日志",
      ].join("\n"),
    }));
    expect(withProse?.text).toBe("帮我对比报告和日志");
    expect(withProse?.attachments).toEqual([
      expect.objectContaining({ kind: "file", name: "report.pdf", path: "/Users/enzo/docs/report.pdf" }),
      expect.objectContaining({ kind: "directory", name: "logs", path: "/Users/enzo/work/logs" }),
    ]);
    expect(withProse?.preservedAttachmentMarkers).toEqual([
      "[User attached file: /Users/enzo/docs/report.pdf]",
      "[User attached directory: /Users/enzo/work/logs]",
    ]);

    const attachmentOnly = storedMessageToChatMessage(sessionMessage({
      id: 13,
      session_id: "s1",
      role: "user",
      content: "[User attached directory: /Users/enzo/work/logs]",
    }));
    expect(attachmentOnly).not.toBeNull();
    expect(attachmentOnly?.text).toBeUndefined();
    expect(attachmentOnly?.attachments).toEqual([
      expect.objectContaining({ kind: "directory", name: "logs", path: "/Users/enzo/work/logs" }),
    ]);
  });

  it("P2-3: does not falsely merge a user turn with attachments against a plain text turn with identical prose", () => {
    const stored = legacySessionMessagesToHermesUIMessages([
      sessionMessage({
        id: 21,
        session_id: "s1",
        role: "user",
        timestamp: 100,
        content: "[User attached file: /Users/enzo/docs/report.pdf]\n\n帮我看看",
      }),
    ]);
    const live = [
      uiMessage({
        id: "live-plain-user",
        role: "user",
        createdAt: 100_500,
        parts: [{ type: "text", text: "帮我看看" }],
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);
    expect(merged).toHaveLength(2);
  });

  it("normalizes injected Skill instructions from user to system messages", () => {
    const message = hermesUIMessageToChatMessage(uiMessage({
      id: "skill-invocation",
      role: "user",
      parts: [{
        type: "text",
        text: '[IMPORTANT: The user has invoked the "codex" skill, indicating they want you to follow its instructions.]',
      }],
    }));

    expect(message).toMatchObject({
      id: "skill-invocation",
      role: "system",
    });
  });

  it("deduplicates stored image transport prompts against live display prompts", () => {
    const stored = [
      uiMessage({
        id: "stored-user-image",
        role: "user",
        parts: [{
          type: "text",
          text: [
            "[The user attached an image but analysis failed.]",
            "[You can examine it with vision_analyze using image_url: /Users/enzo/Downloads/ga.png]",
            "",
            "[Hermes UI Workspace]",
            "workspace=/Users/enzo/Documents/GithubProjects/hermes/hermes-agent-cn-desktop",
            "instruction=Treat this as the active workspace/root for file paths and shell commands.",
            "[/Hermes UI Workspace]",
            "",
            "[Hermes UI Image]",
            "name=ga.png",
            "description:",
            "[User attached image: ga.png]",
            "[/Hermes UI Image]",
            "",
            "看一下这张图里面是什么内容",
          ].join("\n"),
        }],
      }),
      uiMessage({
        id: "stored-assistant-image",
        role: "assistant",
        parts: [{ type: "text", text: "我已经阅读了这张图片。" }],
      }),
    ];
    const live = [
      uiMessage({
        id: "live-user-image",
        role: "user",
        parts: [{ type: "text", text: "看一下这张图里面是什么内容\n\n附件：ga.png" }],
      }),
      uiMessage({
        id: "live-assistant-image",
        role: "assistant",
        parts: [{ type: "text", text: "我已经阅读了这张图片。" }],
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);
    const chat = hermesUIMessagesToChatMessages(merged);

    expect(merged.map((message) => message.id)).toEqual([
      "live-user-image",
      "live-assistant-image",
    ]);
    expect(chat.map((message) => message.text)).toEqual([
      "看一下这张图里面是什么内容\n\n附件：ga.png",
      "我已经阅读了这张图片。",
    ]);
  });

  it("reconciles a Core native image ref with the current optimistic image turn", () => {
    const stored = legacySessionMessagesToHermesUIMessages([
      sessionMessage({
        id: 12,
        session_id: "s1",
        role: "user",
        timestamp: 100,
        content: [
          "[Hermes UI Image]",
          "name=shot.png",
          "description:",
          "[User attached image: upload_20260815_1.png]",
          "[/Hermes UI Image]",
          "",
          "图里是什么？",
          "@image:/opt/hermes/images/upload_20260815_1.png",
          "[screenshot]",
        ].join("\n"),
      }),
    ]);
    const live = [
      uiMessage({
        id: "live-user-image",
        role: "user",
        createdAt: 100_500,
        parts: [
          { type: "text", text: "图里是什么？\n\n附件：shot.png" },
          { type: "image", url: "data:image/png;base64,AAAA", name: "shot.png", alt: "shot.png" },
        ],
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);
    const chat = hermesUIMessagesToChatMessages(merged);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe("live-user-image");
    expect(chat[0]?.images?.[0]?.url).toBe("data:image/png;base64,AAAA");
  });

  it("keeps canonical progress as a streaming progress block", () => {
    const message = hermesUIMessageToChatMessage(uiMessage({
      id: "live-assistant-1",
      status: "streaming",
      parts: [
        { type: "progress", text: "ಠ_ಠ deliberating..." },
      ],
    }));

    expect(message).toMatchObject({
      text: undefined,
      reasoning: undefined,
      status: "streaming",
    });
    expect(message?.blocks).toEqual([{ type: "progress", text: "ಠ_ಠ deliberating..." }]);
  });

  it("preserves structured image parts as renderable chat images", () => {
    const message = hermesUIMessageToChatMessage(uiMessage({
      id: "assistant-image",
      parts: [
        { type: "text", text: "这是图片：" },
        { type: "image", url: "https://example.test/result.png", alt: "生成结果" },
      ],
    }));

    expect(message?.text).toBe("这是图片：");
    expect(message?.images).toEqual([
      expect.objectContaining({
        url: "https://example.test/result.png",
        alt: "生成结果",
      }),
    ]);
    expect(message?.blocks?.map((block) => block.type)).toEqual(["text", "image"]);
  });

  it("preserves a stored turn ID for completion recovery when Core provides it", () => {
    const rows = legacySessionMessagesToHermesUIMessages([
      sessionMessage({ content: "已完成", turn_id: "turn-2" }),
    ]);
    expect(rows[0]?.metadata?.gatewayTurnId).toBe("turn-2");
  });

  it("turns legacy message images fields into image parts instead of dropping them", () => {
    const messages = legacySessionMessagesToHermesUIMessages([
      sessionMessage({
        id: 1,
        role: "user",
        content: "看这张图",
        images: [{ url: "/api/session/s1/files/chart.png", alt: "chart" }],
      }),
    ]);
    const chat = hermesUIMessagesToChatMessages(messages);

    expect(messages[0]?.parts.map((part) => part.type)).toEqual(["text", "image"]);
    expect(chat[0]?.images?.[0]).toMatchObject({
      url: "/api/session/s1/files/chart.png",
      alt: "chart",
    });
  });

  it("merges historical tool call/result pairs into one compact assistant turn", () => {
    const messages = legacySessionMessagesToHermesUIMessages([
      sessionMessage({
        id: 1,
        role: "user",
        content: "配置搜索",
        timestamp: 100,
      }),
      sessionMessage({
        id: 2,
        content: "我先检查配置。",
        tool_calls: [toolCall("call-1", "search_files", { path: "~/.hermes" })],
        timestamp: 101,
      }),
      sessionMessage({
        id: 3,
        role: "tool",
        content: "found .env",
        tool_call_id: "call-1",
        tool_name: "search_files",
        timestamp: 103.5,
      }),
      sessionMessage({
        id: 4,
        tool_calls: [toolCall("call-2", "terminal", { command: "cat ~/.hermes/.env" })],
        timestamp: 104,
      }),
      sessionMessage({
        id: 5,
        role: "tool",
        content: "TAVILY_API_KEY missing",
        tool_call_id: "call-2",
        tool_name: "terminal",
        timestamp: 105.25,
      }),
      sessionMessage({
        id: 6,
        content: "需要补充环境变量。",
        timestamp: 106,
      }),
    ]);

    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({ role: "assistant" });
    expect(messages[1]?.parts.map((part) => part.type)).toEqual([
      "text",
      "tool",
      "tool",
      "text",
    ]);

    const chat = hermesUIMessagesToChatMessages(messages);
    expect(chat[1]?.tools).toEqual([
      expect.objectContaining({
        tool_id: "call-1",
        status: "done",
        summary: "found .env",
        startedAt: 101_000,
        completedAt: 103_500,
      }),
      expect.objectContaining({
        tool_id: "call-2",
        status: "done",
        summary: "TAVILY_API_KEY missing",
        startedAt: 104_000,
        completedAt: 105_250,
      }),
    ]);
  });

  it("canonical conversion preserves stats, tool cards, reasoning, and copyable text blocks", () => {
    const chat = hermesUIMessageToChatMessage(uiMessage({
      id: "live-assistant-1",
      parts: [
        { type: "reasoning", text: "先分析。" },
        { type: "tool", toolCallId: "read-1", name: "read_file", state: "done", input: { path: "app.tsx" }, output: "ok", startedAt: 100, completedAt: 300 },
        { type: "text", text: "结论。" },
      ],
      metadata: {
        usage: { tokensInput: 10, tokensOutput: 20, tokensTotal: 30 },
        timing: { startedAt: 0, firstTokenAt: 100, completedAt: 1000 },
        model: "gpt-5.4",
        finishReason: "stop",
      },
    }));

    expect(chat).toMatchObject({
      id: "live-assistant-1",
      reasoning: "先分析。",
      text: "结论。",
      stats: {
        ttftMs: 100,
        durationMs: 1000,
        tokensTotal: 30,
        tokensInput: 10,
        tokensOutput: 20,
        model: "gpt-5.4",
        finishReason: "stop",
      },
    });
    expect(chat?.blocks?.map((block) => block.type)).toEqual(["reasoning", "tool", "text"]);
    expect(chat?.tools?.[0]).toMatchObject({
      tool_id: "read-1",
      name: "read_file",
      status: "done",
      context: "app.tsx",
      summary: "ok",
    });
  });

  it("prefers matching live canonical rows over stored rows to preserve stable ids and stats", () => {
    const stored = legacySessionMessagesToHermesUIMessages([
      sessionMessage({
        id: 1,
        role: "user",
        content: "你好",
        timestamp: 100,
      }),
      sessionMessage({
        id: 2,
        role: "assistant",
        content: "你好，有什么可以帮你？",
        timestamp: 101,
      }),
    ]);
    const live = [
      uiMessage({
        id: "live-user-1",
        role: "user",
        createdAt: 100_000,
        parts: [{ type: "text", text: "你好" }],
      }),
      uiMessage({
        id: "live-assistant-1",
        createdAt: 101_000,
        parts: [{ type: "text", text: "你好，有什么可以帮你？" }],
        metadata: {
          usage: { tokensInput: 10, tokensOutput: 20, tokensTotal: 30 },
          timing: { startedAt: 100_000, firstTokenAt: 100_200, completedAt: 101_000 },
        },
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);
    const chat = hermesUIMessagesToChatMessages(merged);

    expect(merged.map((message) => message.id)).toEqual([
      "live-user-1",
      "live-assistant-1",
    ]);
    expect(chat[1]?.stats).toMatchObject({
      ttftMs: 200,
      durationMs: 1_000,
      tokensTotal: 30,
    });
  });

  it("lets the persisted completion replace a corrupt live prefix plus final duplicate", () => {
    const finalText = "这是数据库中唯一正确的最终回复。";
    const reasoning = "同一段完整推理";
    const stored = [
      uiMessage({
        id: "stored-assistant-5874",
        createdAt: 10_000,
        status: "complete",
        parts: [
          { type: "text", text: finalText },
          { type: "reasoning", text: reasoning },
        ],
        metadata: { persistedId: 5_874 },
      }),
    ];
    const live = [
      uiMessage({
        id: "live-assistant-corrupt",
        createdAt: 1_000,
        status: "complete",
        parts: [
          { type: "reasoning", text: reasoning },
          { type: "text", text: `乱序流式前缀${finalText}` },
        ],
        metadata: {
          timing: { startedAt: 1_000, firstTokenAt: 1_100, completedAt: 10_100 },
        },
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe("stored-assistant-5874");
    expect(merged[0]?.parts).toEqual(stored[0]?.parts);
    expect(merged[0]?.metadata?.timing).toEqual(live[0]?.metadata?.timing);
  });

  // Regression for issue #98: once a reply completes the stored refetch carries
  // the persisted assistant turn, but the live user prompt can fail to match a
  // stored row (its canonical text diverged), so it was appended *after* the
  // assistant and rendered below the reply. The merge now re-orders by createdAt.
  it("keeps the user prompt above the assistant reply after a completed turn", () => {
    const stored = [
      uiMessage({
        id: "stored-assistant",
        role: "assistant",
        createdAt: 5_001,
        parts: [{ type: "text", text: "这是回复。" }],
      }),
    ];
    const live = [
      uiMessage({
        id: "live-user",
        role: "user",
        createdAt: 5_000,
        parts: [{ type: "text", text: "帮我开发一个项目" }],
      }),
      uiMessage({
        id: "live-assistant",
        role: "assistant",
        status: "streaming",
        createdAt: 5_001,
        parts: [{ type: "text", text: "这是回复。" }],
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);

    expect(merged.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(merged[0]?.id).toBe("live-user");
  });

  // The optimistic user + assistant get the same `now` from startPromptAtom, so
  // the createdAt sort relies on a user-before-assistant tiebreak on exact ties.
  it("orders the user before the assistant when their createdAt ties", () => {
    const stored = [
      uiMessage({
        id: "stored-assistant",
        role: "assistant",
        createdAt: 7_000,
        parts: [{ type: "text", text: "答复" }],
      }),
    ];
    const live = [
      uiMessage({
        id: "live-user",
        role: "user",
        createdAt: 7_000,
        parts: [{ type: "text", text: "问题" }],
      }),
      uiMessage({
        id: "live-assistant",
        role: "assistant",
        status: "streaming",
        createdAt: 7_000,
        parts: [{ type: "text", text: "答复" }],
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);

    expect(merged.map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  it("does not duplicate a stored refetch that matches a live assistant response", () => {
    const stored = legacySessionMessagesToHermesUIMessages([
      sessionMessage({ id: 1, role: "assistant", content: "完成", timestamp: 100 }),
    ]);
    const live = [
      uiMessage({
        id: "live-assistant-10",
        parts: [{ type: "text", text: "完成" }],
        metadata: {
          usage: { tokensOutput: 5 },
          timing: { startedAt: 0, firstTokenAt: 1, completedAt: 10 },
        },
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe("live-assistant-10");
  });

  it.each([false, true])("keeps identical replies in their own user turns (same prompt: %s)", (samePrompt) => {
    const oldPrompt = "Remember PROFILE070-MAC and number 942";
    const newPrompt = samePrompt ? oldPrompt : "Recall the token and number after upgrading";
    const stored = legacySessionMessagesToHermesUIMessages([
      sessionMessage({ id: 1, role: "user", content: oldPrompt, timestamp: 1789902394.091031 }),
      sessionMessage({ id: 2, role: "assistant", content: "PROFILE070-MAC 942", timestamp: 1789902395.505761 }),
      sessionMessage({ id: 3, role: "user", content: newPrompt, timestamp: 1789957064.578698 }),
      sessionMessage({ id: 4, role: "assistant", content: "PROFILE070-MAC 942", timestamp: 1789957066.286207 }),
    ]);
    const live = [
      uiMessage({ id: "live-user", role: "user", createdAt: 1789957064500, parts: [{ type: "text", text: newPrompt }] }),
      uiMessage({ id: "live-assistant", createdAt: 1789957065000, parts: [{ type: "text", text: "PROFILE070-MAC 942" }] }),
    ];

    const merged = mergeHermesUIMessages(stored, live);

    expect(merged.map((message) => message.id)).toEqual(["stored-1", "stored-2", "live-user", "live-assistant"]);
    expect(merged.slice(0, 2)).toEqual(stored.slice(0, 2));
    expect(merged[3]?.metadata?.persistedId).toBe(4);
    expect(hermesUIMessagesToChatMessages(merged).map((message) => message.text)).toEqual([
      oldPrompt, "PROFILE070-MAC 942", newPrompt, "PROFILE070-MAC 942",
    ]);
  });

  it.each([false, true])("does not replace an older reply before the new user turn is persisted (same prompt: %s)", (samePrompt) => {
    const stored = legacySessionMessagesToHermesUIMessages([
      sessionMessage({ id: 1, role: "user", content: "Old question", timestamp: 100 }),
      sessionMessage({ id: 2, role: "assistant", content: "Same answer", timestamp: 101 }),
    ]);
    const live = [
      uiMessage({ id: "live-user", role: "user", createdAt: 200_000, parts: [{ type: "text", text: samePrompt ? "Old question" : "New question" }], metadata: { historyBoundaryId: "stored-2" } }),
      uiMessage({ id: "live-assistant", createdAt: 201_000, parts: [{ type: "text", text: "Same answer" }], status: "streaming" }),
    ];

    const merged = mergeHermesUIMessages(stored, live);

    expect(merged).toEqual([...stored, ...live]);
  });

  it("uses persisted identity to distinguish identical replies without live user anchors", () => {
    const stored = legacySessionMessagesToHermesUIMessages([
      sessionMessage({ id: 2, role: "assistant", content: "Same answer", timestamp: 100 }),
      sessionMessage({ id: 3, role: "user", content: "Another question", timestamp: 200 }),
      sessionMessage({ id: 4, role: "assistant", content: "Same answer", timestamp: 201 }),
    ]);
    const live = [uiMessage({
      id: "live-assistant", createdAt: 200_000,
      parts: [{ type: "text", text: "Same answer" }], metadata: { persistedId: 4 },
    })];

    const merged = mergeHermesUIMessages(stored, live);

    expect(merged.map((message) => message.id)).toEqual(["stored-2", "stored-3", "live-assistant"]);
    expect(merged[0]).toEqual(stored[0]);
  });

  it("dedups an interrupted live assistant against the stored tool transcript", () => {
    const stored = [
      uiMessage({
        id: "stored-interrupted-turn",
        parts: [
          { type: "text", text: "好，先装 MCP SDK，然后写一个 context7 工具集。" },
          {
            type: "tool",
            toolCallId: "call-install",
            name: "terminal",
            state: "done",
            output: "ERROR: No matching distribution found for mcp",
            startedAt: 1_000,
            completedAt: 2_000,
          },
        ],
        metadata: { persistedId: 417 },
      }),
    ];
    const live = [
      uiMessage({
        id: "live-interrupted-turn",
        parts: [
          { type: "text", text: "好，先装 MCP SDK，然后写一个 context7 工具集。" },
          {
            type: "tool",
            toolCallId: "call-install",
            name: "terminal",
            state: "done",
            startedAt: 1_000,
            completedAt: 2_000,
          },
          { type: "text", text: "Operation interrupted: waiting for model response (1.7s elapsed)." },
        ],
        metadata: {
          finishReason: "interrupted",
          timing: { startedAt: 100, firstTokenAt: 200, completedAt: 1_700 },
        },
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);
    const chat = hermesUIMessagesToChatMessages(merged);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe("live-interrupted-turn");
    expect(chat).toHaveLength(1);
    expect(chat[0]?.text).toContain("Operation interrupted");
    expect(chat[0]?.stats?.finishReason).toBe("interrupted");
  });

  it("drops a reconnect/replay duplicate live turn against the stored canonical turn", () => {
    // 16:09 canonical turn — persisted with text + a tool call.
    const stored = [
      uiMessage({
        id: "stored-canonical",
        createdAt: 1_000,
        status: "complete",
        parts: [
          { type: "text", text: "Now let me dig into the core source files." },
          { type: "tool", toolCallId: "call-read-1", name: "read_file", state: "done", output: "ok", startedAt: 1_000, completedAt: 1_500 },
        ],
        metadata: { persistedId: 42 },
      }),
    ];
    // 16:10 reconnect/session.resume replay: a fresh client id, only the SAME
    // tool call so far (no text streamed yet), still streaming — the recurring
    // duplicate that text-based matching and the interrupted-only drop miss.
    const live = [
      uiMessage({
        id: "live-replay-2",
        createdAt: 2_000,
        status: "streaming",
        parts: [
          { type: "tool", toolCallId: "call-read-1", name: "read_file", state: "running", startedAt: 2_000 },
        ],
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe("stored-canonical");
  });

  it("keeps a genuinely new turn whose tool ids differ from the stored turn", () => {
    const stored = [
      uiMessage({
        id: "stored-canonical",
        createdAt: 1_000,
        status: "complete",
        parts: [
          { type: "tool", toolCallId: "call-A", name: "read_file", state: "done", output: "ok", startedAt: 1_000, completedAt: 1_500 },
        ],
      }),
    ];
    // Same tool NAME but a fresh tool id → a real follow-up turn, not a replay.
    const live = [
      uiMessage({
        id: "live-new-turn",
        createdAt: 2_000,
        status: "streaming",
        parts: [
          { type: "tool", toolCallId: "call-B", name: "read_file", state: "running", startedAt: 2_000 },
        ],
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);

    expect(merged).toHaveLength(2);
  });

  it("drops a completed consolidated live turn already persisted across multiple stored assistant rows", () => {
    // Backend persists ONE agent turn as SEVERAL assistant rows: leading
    // commentary + a tool call, a tool-only middle row, then the final answer.
    const stored = [
      uiMessage({
        id: "stored-lead",
        createdAt: 1_000,
        status: "complete",
        parts: [
          { type: "text", text: "好的，我来做一次全面的代码审查。先从项目结构开始。" },
          { type: "tool", toolCallId: "call-read", name: "read_file", state: "done", output: "ok", startedAt: 1_000, completedAt: 1_200 },
        ],
        metadata: { persistedId: 516 },
      }),
      uiMessage({
        id: "stored-mid",
        createdAt: 1_300,
        status: "complete",
        parts: [
          { type: "tool", toolCallId: "call-term", name: "terminal", state: "done", output: "ok", startedAt: 1_300, completedAt: 1_400 },
        ],
        metadata: { persistedId: 540 },
      }),
      uiMessage({
        id: "stored-final",
        createdAt: 1_500,
        status: "complete",
        parts: [{ type: "text", text: "# 代码审查报告\n\n概述：整体质量良好。" }],
        metadata: { persistedId: 553 },
      }),
    ];
    // The live runtime consolidated the WHOLE turn into ONE assistant bubble
    // (a single live-assistant client id, all parts, completed). Its text is the
    // lead + final answer concatenated, so it exact-matches NEITHER stored text
    // row — the pre-fix duplicate that lands the report twice.
    const live = [
      uiMessage({
        id: "live-assistant-1783430115706",
        createdAt: 1_000,
        status: "complete",
        parts: [
          { type: "text", text: "好的，我来做一次全面的代码审查。先从项目结构开始。" },
          { type: "tool", toolCallId: "call-read", name: "read_file", state: "done", output: "ok", startedAt: 1_000, completedAt: 1_200 },
          { type: "tool", toolCallId: "call-term", name: "terminal", state: "done", output: "ok", startedAt: 1_300, completedAt: 1_400 },
          { type: "text", text: "# 代码审查报告\n\n概述：整体质量良好。" },
        ],
        metadata: { timing: { startedAt: 1_000, firstTokenAt: 1_050, completedAt: 1_600 } },
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);
    const chat = hermesUIMessagesToChatMessages(merged);

    // The final report renders exactly once (pre-fix: twice — the stored answer
    // row plus the un-deduped consolidated live bubble).
    const reportBubbles = chat.filter((message) => (message.text ?? "").includes("代码审查报告"));
    expect(reportBubbles).toHaveLength(1);
    // The consolidated live bubble is dropped; the canonical stored rows win.
    expect(merged.some((message) => message.id.startsWith("live-assistant"))).toBe(false);
    expect(merged.map((message) => message.id)).toEqual(["stored-lead", "stored-mid", "stored-final"]);
  });

  it("hides stale interrupted live replies once a later stored assistant answer exists", () => {
    const stored = legacySessionMessagesToHermesUIMessages([
      sessionMessage({
        id: 875,
        role: "user",
        content: "爱为何物？",
        timestamp: 1_000,
      }),
      sessionMessage({
        id: 910,
        role: "user",
        content:
          '[IMPORTANT: Background process proc_99f1ebe876c0 matched watch pattern "Local:".\n' +
          "Command: pnpm dev:web\n" +
          "Matched output:\n" +
          "\x1b[36m@acme/web:dev: \x1b[0m- Local:         http://localhost:3000]",
        timestamp: 1_054,
      }),
      sessionMessage({
        id: 911,
        role: "assistant",
        content: "爱是长期选择。\n\n顺便：你的 web dev server 已起来了，地址是 `http://localhost:3000`。",
        timestamp: 1_069,
      }),
    ]);
    const live = [
      uiMessage({
        id: "live-interrupted-turn",
        createdAt: 1_025_000,
        parts: [{ type: "text", text: "Operation interrupted: waiting for model response (45.4s elapsed)." }],
        metadata: { finishReason: "interrupted" },
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);
    const chat = hermesUIMessagesToChatMessages(merged);

    expect(merged.map((message) => message.id)).toEqual(["stored-875", "stored-910", "stored-911"]);
    expect(chat.map((message) => message.role)).toEqual(["user", "system", "assistant"]);
    expect(chat.map((message) => message.text).join("\n")).not.toContain("Operation interrupted");
    expect(chat[1]?.text).toContain("后台进程通知：");
    expect(chat[1]?.text).not.toContain("\x1b[36m");
  });

  it("keeps persisted stats when a matching live message has no metadata", () => {
    const stored = [
      uiMessage({
        id: "stored-assistant-10",
        parts: [{ type: "text", text: "完成" }],
        metadata: {
          usage: { tokensInput: 10, tokensOutput: 20, tokensTotal: 30 },
          timing: { startedAt: 1_000, firstTokenAt: 1_250, completedAt: 2_000 },
          model: "deepseek-v4-flash",
        },
      }),
    ];
    const live = [
      uiMessage({
        id: "live-assistant-10",
        parts: [{ type: "text", text: "完成" }],
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);
    const chat = hermesUIMessagesToChatMessages(merged);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe("live-assistant-10");
    expect(chat[0]?.stats).toMatchObject({
      ttftMs: 250,
      durationMs: 1_000,
      tokensTotal: 30,
      model: "deepseek-v4-flash",
    });
  });

  it("enriches stored messages from turn stats metadata and scalar columns", () => {
    const messages = [
      uiMessage({
        id: "stored-assistant-20",
        parts: [{ type: "text", text: "完成" }],
        metadata: { finishReason: "stop" },
      }),
    ];

    const enriched = attachTurnStatsMetadata(messages, [
      {
        id: "stat-1",
        sessionId: "s1",
        turnIndex: 1,
        metadata: { usage: { tokensTotal: 30 } },
        model: "deepseek-v4-flash",
        ttftMs: 250,
        durationMs: 1_000,
      },
    ]);
    const chat = hermesUIMessagesToChatMessages(enriched);

    expect(chat[0]?.stats).toMatchObject({
      ttftMs: 250,
      durationMs: 1_000,
      tokensTotal: 30,
      model: "deepseek-v4-flash",
      finishReason: "stop",
    });
  });

  it("prefers content-hash match over turn-index fallback", () => {
    const messages = [
      uiMessage({ id: "a-1", parts: [{ type: "text", text: "第一回合" }] }),
      uiMessage({ id: "a-2", parts: [{ type: "text", text: "第二回合" }] }),
    ];

    // turnIndex 故意指向第 1 条，contentHash 指向第 2 条——hash 必须赢，
    // 否则历史合并重排后统计会贴错消息。
    const enriched = attachTurnStatsMetadata(messages, [
      {
        id: "stat-2",
        sessionId: "s1",
        turnIndex: 1,
        contentHash: stableTextHash("第二回合"),
        ttftMs: 500,
      },
    ]);
    const chat = hermesUIMessagesToChatMessages(enriched);

    expect(chat[0]?.stats?.ttftMs).toBeUndefined();
    expect(chat[1]?.stats?.ttftMs).toBe(500);
  });

  it("attaches a split turn's stats to its final answer row, not the leading commentary", () => {
    // ui_messages splits ONE agent turn into several assistant rows (leading
    // commentary + tool, then the final answer). The turn's single stat carries
    // turnIndex in live space (turn #1) and a whole-turn contentHash that
    // matches no single stored row, so it falls to the turnIndex pass — which
    // must land on the final answer row, not the opening commentary row.
    const messages = [
      uiMessage({ id: "u", role: "user", createdAt: 1_000, parts: [{ type: "text", text: "审查一下这个项目" }] }),
      uiMessage({
        id: "a-lead",
        createdAt: 1_100,
        parts: [
          { type: "text", text: "好的，先从项目结构看起。" },
          { type: "tool", toolCallId: "call-1", name: "read_file", state: "done", output: "ok" },
        ],
      }),
      uiMessage({
        id: "a-final",
        createdAt: 1_500,
        parts: [{ type: "text", text: "# 审查报告\n\n结论：整体质量良好。" }],
      }),
    ];

    const enriched = attachTurnStatsMetadata(messages, [
      {
        id: "s1:live-assistant-1",
        sessionId: "s1",
        turnIndex: 1,
        contentHash: stableTextHash("整条合并回合的哈希-对不上任何单行"),
        ttftMs: 700,
        durationMs: 61_000,
        metadata: { usage: { tokensTotal: 4_509 } },
      },
    ]);
    const chat = hermesUIMessagesToChatMessages(enriched);

    const lead = chat.find((message) => (message.text ?? "").includes("先从项目结构"));
    const final = chat.find((message) => (message.text ?? "").includes("审查报告"));
    expect(lead?.stats?.ttftMs).toBeUndefined();
    expect(final?.stats?.ttftMs).toBe(700);
    expect(final?.stats?.tokensTotal).toBe(4_509);
  });

  it("keeps scalar history stats when no local turn stats match", () => {
    // 非本机流式过的历史会话没有 ui-store 回合统计——服务端历史只有
    // token_count，统计栏应降级为只显示 tokens 而不是整体消失。
    const messages = [
      uiMessage({
        id: "a-1",
        parts: [{ type: "text", text: "无本地统计的历史回合" }],
        metadata: { usage: { tokensTotal: 42 } },
      }),
    ];

    const enriched = attachTurnStatsMetadata(messages, [
      {
        id: "stat-x",
        sessionId: "s1",
        turnIndex: 9,
        contentHash: stableTextHash("别的回合"),
        ttftMs: 123,
      },
    ]);
    const chat = hermesUIMessagesToChatMessages(enriched);

    expect(chat[0]?.stats?.ttftMs).toBeUndefined();
    expect(chat[0]?.stats?.tokensTotal).toBe(42);
  });

  it("prefers stored complete assistant over a stale streaming partial", () => {
    const stored = [
      uiMessage({
        id: "stored-2",
        status: "complete",
        parts: [
          {
            type: "text",
            text: "我是 **MiniMax-M2.7**，通过 **minimax-cn** provider 运行的。你有什么需要帮忙的吗？",
          },
        ],
      }),
    ];
    const live = [
      uiMessage({
        id: "live-assistant-10",
        status: "streaming",
        parts: [
          { type: "text", text: "我是 MiniMax-M2.7" },
          { type: "progress", text: "思考中(耗时较长) 20.4k tokens · MiniMax-M2.7" },
        ],
      }),
    ];

    const merged = mergeHermesUIMessages(stored, live);
    const chat = hermesUIMessagesToChatMessages(merged);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe("stored-2");
    expect(merged[0]?.status).toBe("complete");
    expect(chat[0]?.text).toBe("我是 **MiniMax-M2.7**，通过 **minimax-cn** provider 运行的。你有什么需要帮忙的吗？");
    expect(chat[0]?.blocks?.map((block) => block.type)).toEqual(["text"]);
  });

  // Regression for issue #11: stored builds the assistant from multiple
  // non-adjacent text parts (text → tools → text → ...) so textFromParts
  // joins with "" (no separator). The live path can produce the same
  // material with adjacent text parts that `mergeParts` folds with `\n\n`.
  // Before the fix, canonicalText differed by exactly the seam whitespace
  // ("代码。好的" vs "代码。\n\n好的" → after old comparableText collapsing
  // to "代码。 好的") so `===` failed and the assistant rendered twice.
  it("dedups stored vs live assistant when only inter-part whitespace differs", () => {
    const storedAssistant = uiMessage({
      id: "stored-1",
      parts: [
        { type: "text", text: "好的，我先全面了解一下这个项目的结构和代码。" },
        { type: "tool", toolCallId: "c1", name: "read", state: "done" },
        { type: "tool", toolCallId: "c2", name: "read", state: "done" },
        { type: "text", text: "好的，我已经阅读了项目的核心代码。" },
      ],
      metadata: { persistedId: 200 },
    });
    const liveAssistant = uiMessage({
      id: "live-1",
      parts: [
        {
          type: "text",
          text: "好的，我先全面了解一下这个项目的结构和代码。\n\n好的，我已经阅读了项目的核心代码。",
        },
        { type: "tool", toolCallId: "c1", name: "read", state: "done" },
        { type: "tool", toolCallId: "c2", name: "read", state: "done" },
      ],
    });

    const merged = mergeHermesUIMessages([storedAssistant], [liveAssistant]);

    expect(merged).toHaveLength(1);
    // Live wins because it carries richer metadata (the same reason
    // mergeHermesUIMessages prefers consolidated live entries elsewhere).
    expect(merged[0]?.id).toBe("live-1");
  });
});

/** 按网关事件推进一个会话；prompt 是用户在第一轮之前发的提问。 */
function liveSession(prompt?: string) {
  const session = {
    runtime: createEmptyChatRuntime(0),
    apply(type: string, payload: Record<string, unknown>, now: number) {
      const event = { type, session_id: "s1", payload } as unknown as GatewayEvent;
      session.runtime = reduceGatewayEvent(session.runtime, event, now);
    },
  };
  if (prompt) {
    session.runtime.messages = [uiMessage({
      id: "live-user", role: "user", createdAt: 50_000, parts: [{ type: "text", text: prompt }],
    })];
  }
  return session;
}

describe("没有新提问时由后台开始的回复", () => {
  const prompt = "统计仓库里的测试文件";
  const history = [
    sessionMessage({ id: 11, role: "user", content: prompt, timestamp: 50 }),
    sessionMessage({ id: 12, content: "先数一下。", tool_calls: [toolCall("count-1", "terminal", { command: "ls" })], timestamp: 60 }),
    sessionMessage({ id: 13, role: "tool", content: "42", tool_call_id: "count-1", tool_name: "terminal", timestamp: 61 }),
    sessionMessage({ id: 14, content: "一共 42 个，已交给子任务复查。", timestamp: 62 }),
  ];
  const backgroundRows = [
    sessionMessage({ id: 15, role: "user", content: "子任务结束", display_kind: "async_delegation_complete", timestamp: 90 }),
    sessionMessage({ id: 16, content: "复查完毕，数量无误。", timestamp: 95 }),
  ];
  const playFirstTurn = (session: ReturnType<typeof liveSession>) => {
    session.apply("message.start", {}, 60_000);
    session.apply("message.delta", { text: "先数一下。" }, 60_100);
    session.apply("tool.start", { tool_id: "count-1", name: "terminal" }, 60_200);
    session.apply("tool.complete", { tool_id: "count-1", output: "42" }, 61_000);
    session.apply("message.delta", { text: "一共 42 个，已交给子任务复查。" }, 61_500);
    session.apply("message.complete", { text: "一共 42 个，已交给子任务复查。", status: "complete" }, 62_000);
  };
  const assistantsOf = (stored: SessionMessage[], session: ReturnType<typeof liveSession>) => {
    const merged = mergeHermesUIMessages(legacySessionMessagesToHermesUIMessages(stored), session.runtime.messages);
    expect(merged.filter((message) => message.role === "user")).toHaveLength(1);
    return merged.filter((message) => message.role === "assistant");
  };
  const textsOf = (message: HermesUIMessage) =>
    message.parts.flatMap((part) => part.type === "text" ? [part.text] : []);

  it.each(["streaming", "complete"] as const)("第一轮已落库，第二轮 %s 时仍是两条互不混合的回复", (status) => {
    const session = liveSession(prompt);
    playFirstTurn(session);
    session.apply("message.start", {}, 90_000);
    session.apply("message.delta", { text: "复查完毕，" }, 91_000);
    if (status === "complete") {
      session.apply("message.delta", { text: "数量无误。" }, 92_000);
      session.apply("message.complete", { text: "复查完毕，数量无误。", status: "complete" }, 95_000);
    }

    const assistants = assistantsOf(history, session);
    expect(assistants).toHaveLength(2);
    const [first, second] = assistants;
    expect(textsOf(first)).toEqual(["先数一下。", "一共 42 个，已交给子任务复查。"]);
    expect(first.parts.flatMap((part) => part.type === "tool" ? [[part.toolCallId, part.state]] : [])).toEqual([["count-1", "done"]]);
    expect(first).toMatchObject({ status: "complete", createdAt: 60_000 });
    expect(textsOf(second)).toEqual([status === "complete" ? "复查完毕，数量无误。" : "复查完毕，"]);
    expect(second.parts.some((part) => part.type === "tool")).toBe(false);
    expect(second).toMatchObject({ status, createdAt: 90_000 });
    if (status === "complete") expect(second.metadata?.timing?.startedAt).toBe(90_000);
  });

  it("两轮都落库后再合并，仍是两条且顺序不变", () => {
    const session = liveSession(prompt);
    playFirstTurn(session);
    session.apply("message.start", {}, 90_000);
    session.apply("message.delta", { text: "复查完毕，数量无误。" }, 91_000);
    session.apply("message.complete", { text: "复查完毕，数量无误。", status: "complete" }, 95_000);

    expect(assistantsOf([...history, ...backgroundRows], session).map(textsOf)).toEqual([
      ["先数一下。", "一共 42 个，已交给子任务复查。"],
      ["复查完毕，数量无误。"],
    ]);
  });

  it("第一轮出错不影响第二轮的状态", () => {
    const session = liveSession();
    session.apply("message.start", {}, 60_000);
    session.apply("message.delta", { text: "正在统计" }, 60_100);
    session.apply("message.complete", { text: "正在统计", status: "error" }, 61_000);
    session.apply("message.start", {}, 90_000);
    session.apply("message.delta", { text: "重新统计中" }, 91_000);

    const replies = hermesUIMessagesToChatMessages(session.runtime.messages).filter((message) => message.role === "assistant");
    expect(replies).toHaveLength(2);
    expect(replies[0]).toMatchObject({ text: "正在统计", status: "error", error: true });
    expect(replies[1]).toMatchObject({ text: "重新统计中", status: "streaming", error: false });
  });

  // 重新打开对话后，线上只有事件、没有用户提问；历史也只拿到第一轮的回复。
  const reportRow = [
    sessionMessage({ id: 31, content: "报告草稿已保存。", tool_calls: [toolCall("save-1", "write_file", { path: "报告.md" })], timestamp: 200 }),
    sessionMessage({ id: 32, role: "tool", content: "已写入", tool_call_id: "save-1", tool_name: "write_file", timestamp: 201 }),
  ];
  const playEventsOnly = (finished: boolean, withTools: boolean) => {
    const session = liveSession();
    session.apply("message.start", {}, 200_000);
    session.apply("message.delta", { text: "报告草稿已保存。" }, 200_100);
    if (withTools) {
      session.apply("tool.start", { tool_id: "save-1", name: "write_file" }, 200_200);
      session.apply("tool.complete", { tool_id: "save-1", output: "已写入" }, 201_000);
    }
    session.apply("message.complete", { text: "报告草稿已保存。", status: "complete" }, 202_000);
    session.apply("message.start", {}, 300_000);
    if (withTools) {
      session.apply("tool.start", { tool_id: "fetch-1", name: "web_search" }, 300_200);
      if (finished) session.apply("tool.complete", { tool_id: "fetch-1", output: "三条结果" }, 301_000);
    }
    session.apply("message.delta", { text: "补充了三条引用" }, 302_000);
    if (finished) session.apply("message.complete", { text: "补充了三条引用。", status: "complete" }, 303_000);
    return session.runtime.messages;
  };

  it.each([
    { phase: "流式中", finished: false },
    { phase: "已完成", finished: true },
  ])("线上没有用户提问、历史只有第一轮回复时仍是两条（第二轮$phase）", ({ finished }) => {
    const stored = legacySessionMessagesToHermesUIMessages([sessionMessage({ id: 31, content: "报告草稿已保存。", timestamp: 200 })]);
    const merged = mergeHermesUIMessages(stored, playEventsOnly(finished, false));
    expect(merged.map((message) => [message.role, message.status, textsOf(message)])).toEqual([
      ["assistant", "complete", ["报告草稿已保存。"]],
      ["assistant", finished ? "complete" : "streaming", [finished ? "补充了三条引用。" : "补充了三条引用"]],
    ]);
  });

  it.each([
    { phase: "流式中", finished: false },
    { phase: "已完成", finished: true },
  ])("线上没有用户提问时，两轮的工具各归各的（第二轮$phase）", ({ finished }) => {
    const merged = mergeHermesUIMessages(legacySessionMessagesToHermesUIMessages(reportRow), playEventsOnly(finished, true));
    expect(merged.map(textsOf)).toEqual([["报告草稿已保存。"], [finished ? "补充了三条引用。" : "补充了三条引用"]]);
    expect(merged.map((message) => message.parts.flatMap((part) =>
      part.type === "tool" ? [[part.toolCallId, part.name, part.state]] : []))).toEqual([
      [["save-1", "write_file", "done"]],
      [["fetch-1", "web_search", finished ? "done" : "running"]],
    ]);
  });

  it("出错的第一轮落库后再合并，错误留在第一轮，第二轮照常流式", () => {
    const question = "把日志压缩一下";
    const session = liveSession(question);
    session.apply("message.start", {}, 60_000);
    session.apply("message.delta", { text: "压缩到一半" }, 60_100);
    session.apply("message.complete", { text: "压缩到一半", status: "error" }, 61_000);
    session.apply("message.start", {}, 90_000);
    session.apply("message.delta", { text: "换个办法继续" }, 91_000);
    const stored = legacySessionMessagesToHermesUIMessages([
      sessionMessage({ id: 41, role: "user", content: question, timestamp: 50 }),
      sessionMessage({ id: 42, content: "压缩到一半", timestamp: 60 }),
    ]);

    const replies = hermesUIMessagesToChatMessages(mergeHermesUIMessages(stored, session.runtime.messages))
      .filter((message) => message.role === "assistant");
    expect(replies).toHaveLength(2);
    expect(replies[0]).toMatchObject({ text: "压缩到一半", status: "error", error: true });
    expect(replies[1]).toMatchObject({ text: "换个办法继续", status: "streaming", error: false });
  });

  it("uses the stored delegation notice as a system row, preserving a human's identical text", () => {
    const content = "[ASYNC DELEGATION BATCH COMPLETE — deleg_123]\nChild finished";
    const user = sessionMessage({ role: "user", content });
    const notice = sessionMessage({ role: "user", content, display_kind: "async_delegation_complete" });
    const messages = legacySessionMessagesToHermesUIMessages([user, notice]);
    expect(messages.map(m => m.role)).toEqual(["user", "system"]);
    expect(messages[1]?.parts).toEqual([{ type: "notice", level: "system", text: content }]);
  });

  it("classifies batched background process completions as collapsible system notices instead of blue user bubbles", () => {
    const batchContent = [
      "[IMPORTANT: 2 background processes completed. Treat these results as one batch and give one consolidated response; preserve failures and actionable results.]",
      "",
      "[IMPORTANT: Background process proc_9d92c85296b0 completed normally (exit code 0).",
      "Command: cargo check --quiet 2>&1 | tail -5",
      "Output:",
      "\x1b[32mok\x1b[0m",
      "]",
      "",
      "[IMPORTANT: Background process proc_ec6598c07414 completed normally (exit code 0).",
      "Command: pnpm typecheck 2>&1 | tail -15",
      "Output:",
      "4px grid & soft-radius check passed",
      "]",
    ].join("\n");

    const stored = legacySessionMessagesToHermesUIMessages([
      sessionMessage({ id: 501, role: "user", content: batchContent }),
    ]);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.role).toBe("system");
    expect(stored[0]?.parts[0]).toMatchObject({ type: "notice", level: "system" });

    const chat = hermesUIMessagesToChatMessages(stored);
    expect(chat).toHaveLength(1);
    expect(chat[0]?.role).toBe("system");
    expect(chat[0]?.text?.split("\n")[0]).toBe("后台进程通知：2 个后台进程已完成");
    expect(chat[0]?.text).toContain("proc_9d92c85296b0");
    expect(chat[0]?.text).toContain("proc_ec6598c07414");
    expect(chat[0]?.text).not.toContain("\x1b[32m");

    // Also covers ui_messages / live path where a raw user UIMessage arrives directly.
    const liveChat = hermesUIMessageToChatMessage(
      uiMessage({
        id: "live-batch-notice",
        role: "user",
        parts: [{ type: "text", text: batchContent }],
      }),
    );
    expect(liveChat?.role).toBe("system");
    expect(liveChat?.text?.split("\n")[0]).toBe("后台进程通知：2 个后台进程已完成");
  });

  it("classifies untagged Core async delegation complete/failed notices as system rows without affecting skill invocations", () => {
    const delegComplete = [
      "[ASYNC DELEGATION COMPLETE — deleg_999]",
      "A background subagent you dispatched earlier has finished. You may have moved on since dispatching it.",
      "Status: completed",
    ].join("\n");
    const delegFailed = [
      "[ASYNC DELEGATION TASK FAILED — deleg_999, task 2/4]",
      "One subagent in a background fan-out you dispatched has failed while its siblings are still running.",
      "Error: timeout",
    ].join("\n");
    const skillPrompt = '[IMPORTANT: The user has invoked the "codex" skill, indicating they want you to follow its instructions.]';

    const messages = legacySessionMessagesToHermesUIMessages([
      sessionMessage({ id: 601, role: "user", content: delegComplete }),
      sessionMessage({ id: 602, role: "user", content: delegFailed }),
      sessionMessage({ id: 603, role: "user", content: skillPrompt }),
    ]);
    expect(messages.map((m) => m.role)).toEqual(["system", "system", "user"]);

    const chat = hermesUIMessagesToChatMessages(messages);
    expect(chat.map((m) => m.role)).toEqual(["system", "system", "system"]);
    expect(chat[0]?.text?.split("\n")[0]).toBe("异步委派通知：子任务已完成（deleg_999）");
    expect(chat[1]?.text?.split("\n")[0]).toBe("异步委派通知：子任务执行失败（deleg_999, task 2/4）");
    // Skill invocation text must remain untouched for SkillInvocationMessage rendering.
    expect(chat[2]?.text).toBe(skillPrompt);
  });

  it("keeps normal streamed text and multiple tools in one assistant message", () => {
    const session = liveSession();
    const { apply } = session;
    apply("message.start", {}, 1000);
    apply("message.delta", { text: "First " }, 1010);
    apply("message.delta", { text: "step" }, 1020);
    for (const [index, word] of ["Middle", "End"].entries()) {
      const tool_id = "tool-" + index;
      apply("tool.start", { tool_id, name: "terminal" }, 1030 + index * 30);
      apply("tool.complete", { tool_id, output: "ok" }, 1040 + index * 30);
      apply("message.delta", { text: word }, 1050 + index * 30);
    }
    apply("message.complete", { text: "End" }, 1100);
    const messages = hermesUIMessagesToChatMessages(session.runtime.messages);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.blocks?.filter(b => b.type === "text").map(b => b.text)).toEqual(["First step", "Middle", "End"]);
    expect(messages[0]?.tools?.map(t => t.tool_id)).toEqual(["tool-0", "tool-1"]);
  });

});

describe("assistant stats derivation", () => {
  it("derives full stats when metadata usage and timing are present", () => {
    const stats = deriveAssistantStats(
      uiMessage({
        metadata: {
          timing: {
            startedAt: 1_000,
            firstTokenAt: 1_420,
            completedAt: 5_200,
          },
          usage: {
            tokensInput: 920,
            tokensOutput: 312,
            tokensTotal: 1232,
            cacheRead: 736,
            cacheWrite: 12,
            apiCalls: 3,
          },
          model: "gpt-5.4",
          costUsd: 0.018,
          costStatus: "ok",
          finishReason: "stop",
        },
      }),
    );

    expect(stats).toMatchObject({
      ttftMs: 420,
      durationMs: 4200,
      tokensTotal: 1232,
      tokensInput: 920,
      tokensOutput: 312,
      cacheRead: 736,
      cacheWrite: 12,
      apiCalls: 3,
      model: "gpt-5.4",
      costUsd: 0.018,
      finishReason: "stop",
    });
    expect(stats?.tokPerSec).toBeCloseTo(312 / 4.2, 2);
  });

  it("keeps metadata costUsd for displayable statuses", () => {
    const estimated = deriveAssistantStats(
      uiMessage({
        metadata: {
          usage: { tokensOutput: 50 },
          costUsd: 0.5,
          costStatus: "estimated",
        },
      }),
    );
    const included = deriveAssistantStats(
      uiMessage({
        metadata: {
          usage: { tokensOutput: 50 },
          costUsd: 0.2,
          costStatus: "included",
        },
      }),
    );

    expect(estimated?.costUsd).toBe(0.5);
    expect(included?.costUsd).toBe(0.2);
  });

  it("omits costUsd when costStatus is explicitly stale or unknown", () => {
    const stats = deriveAssistantStats(
      uiMessage({
        metadata: {
          timing: { startedAt: 1_000, firstTokenAt: 1_100, completedAt: 2_000 },
          usage: { tokensOutput: 50 },
          costUsd: 0.5,
          costStatus: "stale_pricing",
        },
      }),
    );
    expect(stats?.costUsd).toBeUndefined();
  });

  it("falls back gracefully when first token never recorded", () => {
    const stats = deriveAssistantStats(
      uiMessage({
        metadata: {
          timing: { startedAt: 1_000, completedAt: 3_500 },
          usage: { tokensInput: 100, tokensOutput: 200 },
        },
      }),
    );
    expect(stats?.ttftMs).toBeUndefined();
    expect(stats?.durationMs).toBe(2_500);
    expect(stats?.tokPerSec).toBeCloseTo(200 / 2.5, 2);
  });

  it("returns undefined for non-assistant roles", () => {
    expect(
      deriveAssistantStats(uiMessage({
        role: "user",
        parts: [{ type: "text", text: "hi" }],
        metadata: { usage: { tokensInput: 10 } },
      })),
    ).toBeUndefined();
  });

  it("returns undefined when neither usage nor timing exists", () => {
    expect(deriveAssistantStats(uiMessage())).toBeUndefined();
  });

  it("attaches stats on canonical assistant messages", () => {
    const chat = hermesUIMessageToChatMessage(uiMessage({
      metadata: {
        timing: { startedAt: 0, firstTokenAt: 200, completedAt: 1_000 },
        usage: { tokensInput: 10, tokensOutput: 20, tokensTotal: 30 },
      },
    }));
    expect(chat?.stats).toMatchObject({
      ttftMs: 200,
      durationMs: 1_000,
      tokensTotal: 30,
    });
  });

  it("exposes positive reasoningTokens from hydrated turn stats without double-counting tokensOutput or tokensTotal", () => {
    const base = uiMessage({
      id: "assistant-r1",
      metadata: { gatewayTurnId: "turn-r1" },
    });
    const [enriched] = attachTurnStatsMetadata([base], [
      {
        id: "s1:assistant-r1",
        sessionId: "s1",
        tokensInput: 900,
        tokensOutput: 450,
        tokensTotal: 1350,
        reasoningTokens: 1200,
        durationMs: 3_000,
        metadata: { gatewayTurnId: "turn-r1" },
      },
    ]);

    const stats = deriveAssistantStats(enriched!);
    expect(stats).toMatchObject({
      tokensInput: 900,
      tokensOutput: 450,
      tokensTotal: 1350,
      reasoningTokens: 1200,
    });
    // tokPerSec and tokensOutput must NOT add reasoningTokens on top of tokensOutput.
    expect(stats?.tokPerSec).toBeCloseTo(450 / 3, 2);
  });

  it("omits zero or absent reasoningTokens to avoid presenting unknown values as zero", () => {
    const zeroStats = deriveAssistantStats(
      uiMessage({
        metadata: {
          usage: { tokensInput: 100, tokensOutput: 50, tokensTotal: 150, reasoningTokens: 0 },
        },
      }),
    );
    expect(zeroStats?.reasoningTokens).toBeUndefined();
    expect(zeroStats?.tokensOutput).toBe(50);

    const missingStats = deriveAssistantStats(
      uiMessage({
        metadata: {
          usage: { tokensInput: 100, tokensOutput: 50, tokensTotal: 150 },
        },
      }),
    );
    expect(missingStats?.reasoningTokens).toBeUndefined();
  });

  it("falls back to hydrated metadata.turnUsage.reasoning when top-level reasoningTokens is absent", () => {
    const base = uiMessage({
      id: "assistant-r2",
      metadata: { gatewayTurnId: "turn-r2" },
    });
    const [enriched] = attachTurnStatsMetadata([base], [
      {
        id: "s1:assistant-r2",
        sessionId: "s1",
        tokensInput: 200,
        tokensOutput: 100,
        tokensTotal: 300,
        metadata: {
          gatewayTurnId: "turn-r2",
          turnUsage: { input: 200, output: 100, total: 300, cacheRead: 0, cacheWrite: 0, reasoning: 640, calls: 1, scope: "core" },
        },
      },
    ]);

    const stats = deriveAssistantStats(enriched!);
    expect(stats?.reasoningTokens).toBe(640);
    expect(stats?.tokensOutput).toBe(100);
  });

  it("carries legacy token_count into basic stored stats", () => {
    const stored = storedMessageToChatMessage(
      sessionMessage({
        id: 9,
        role: "assistant",
        content: "old reply",
        timestamp: 100,
        token_count: 42,
      }),
    );
      expect(stored?.stats).toMatchObject({ tokensTotal: 42 });
  });

  describe("metadata filter — legacySessionMessageToHermesUIMessage", () => {
    it("drops model-switch system marker", () => {
      const msg = {
        id: 1, session_id: "s1", role: "user" as const,
        content: "[System: The active model for this chat has changed to gpt-5 via provider openai. From this point forward, use this runtime metadata when answering questions about what model/provider is active.]",
        timestamp: 1700000000,
      };
      // We check via storedMessageToChatMessage which calls legacySessionMessageToHermesUIMessage
      const result = storedMessagesToChatMessages([msg]);
      expect(result).toHaveLength(0);
    });

    it("drops gateway model-switch note", () => {
      const msg = {
        id: 2, session_id: "s1", role: "user" as const,
        content: "[Note: model was just switched from gpt-4 to gpt-5 via openai. Adjust your self-identification accordingly.]",
        timestamp: 1700000000,
      };
      const result = storedMessagesToChatMessages([msg]);
      expect(result).toHaveLength(0);
    });

    it("keeps normal user messages", () => {
      const msg = {
        id: 3, session_id: "s1", role: "user" as const,
        content: "Hello!",
        timestamp: 1700000000,
      };
      const result = storedMessagesToChatMessages([msg]);
      expect(result).toHaveLength(1);
    });
  });
});

describe("实时工具结果与尚未写全的历史快照", () => {
  it.each(["done", "error"] as const)("在下一次模型回复前显示同一调用的 %s 状态", (state) => {
    const stored: HermesUIMessage = {
      id: "stored-8", role: "assistant", sessionId: "s1", createdAt: 100, status: "complete",
      parts: [{ type: "tool", toolCallId: "write-2", name: "write_file", state: "running", input: { path: "hello.txt" } }],
    };
    const live: HermesUIMessage = {
      ...stored, id: "live-3", status: "streaming",
      parts: [{ type: "tool", toolCallId: "write-2", name: "write_file", state, completedAt: 235,
        output: state === "done" ? "file written" : undefined, errorText: state === "error" ? "missing path" : undefined }],
    };
    const merged = mergeHermesUIMessages([stored], [live]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: "stored-8", parts: [{ state, input: { path: "hello.txt" }, completedAt: 235 }] });
    expect(hermesUIMessagesToChatMessages(merged)[0]?.tools?.[0]).toMatchObject(
      state === "done" ? { status: state, summary: "file written" } : { status: state, error: "missing path" },
    );
  });
  it.each(["running", "error"] as const)("保留已入库的成功结果，实时状态为 %s", (liveState) => {
    const saved: HermesUIMessage = {
      id: "saved", role: "assistant", sessionId: "s1", createdAt: 100, status: "complete",
      parts: [{ type: "tool", toolCallId: "call", name: "write_file", state: "done", output: "stored bytes" }],
    };
    const live: HermesUIMessage = {
      ...saved, id: "live", status: "complete",
      parts: [{ type: "tool", toolCallId: "call", name: "write_file", state: liveState, errorText: "old live error" }],
    };
    const [message] = mergeHermesUIMessages([saved], [live]);
    expect(message?.parts[0]).toMatchObject({ state: "done", output: "stored bytes" });
    expect(hermesUIMessagesToChatMessages([message!])[0]?.tools?.[0]?.error).toBeUndefined();
  });

  it("同一工具的不同调用各自保留状态", () => {
    const saved: HermesUIMessage = {
      id: "saved", role: "assistant", sessionId: "s", createdAt: 100, status: "complete",
      parts: [{ type: "tool", name: "write_file", toolCallId: "a", state: "running" }],
    };
    const live: HermesUIMessage = { ...saved, id: "live", status: "streaming",
      parts: [{ type: "tool", name: "write_file", toolCallId: "b", state: "done" }] };
    const merged = hermesUIMessagesToChatMessages(mergeHermesUIMessages([saved], [live]));
    expect(merged.flatMap((message) => message.tools ?? []).map((tool) => [tool.tool_id, tool.status]))
      .toEqual([["a", "running"], ["b", "done"]]);
  });

});

describe("H164: active streaming assistant never vanishes during empty progress gaps", () => {
  const projectRuntime = (
    runtime: ReturnType<typeof createEmptyChatRuntime>,
    stored: HermesUIMessage[] = [],
  ) => {
    const canonical = mergeHermesUIMessages(stored, runtime.messages);
    return hermesUIMessagesToChatMessages(
      canonical,
      chatMessageProjectionOptionsFromRuntime(runtime),
    );
  };

  it("keeps assistant row 1→1→1 with stable id/timestamp and accurate TTFT across provider_wait → empty thinking.delta → 6s silence → retry → output → complete", () => {
    const store = createStore();
    const sessionId = "s-h164";
    store.set(startPromptAtom, {
      sessionId,
      text: "帮我检查日志",
      now: 1_000,
      historyBoundaryId: null,
      clientMessageId: "cm-1",
    });

    let rt = store.get(chatRuntimeBySessionAtom)[sessionId]!;
    const initialAssistant = projectRuntime(rt).filter((m) => m.role === "assistant");
    expect(initialAssistant).toHaveLength(1);
    const assistantId = initialAssistant[0]!.id;
    const assistantCreatedAt = initialAssistant[0]!.createdAt;
    expect(rt.turnFirstTokenAt).toBeUndefined();

    // 1. Provider wait notice via legacy thinking.delta
    rt = reduceGatewayEvent(
      rt,
      {
        type: "thinking.delta",
        session_id: sessionId,
        payload: { text: "⏳ waiting on demo-model — 3s waiting for response (attempt 3/3)" },
      },
      2_000,
    );
    const afterWait = projectRuntime(rt).filter((m) => m.role === "assistant");
    expect(afterWait).toHaveLength(1);
    expect(afterWait[0]!.id).toBe(assistantId);
    expect(afterWait[0]!.createdAt).toBe(assistantCreatedAt);
    expect(rt.turnFirstTokenAt).toBeUndefined();

    // 2. Empty thinking.delta clears the only progress part (triggers primary_recovery 6s silence)
    rt = reduceGatewayEvent(
      rt,
      { type: "thinking.delta", session_id: sessionId, payload: { text: "" } },
      3_000,
    );
    const canonicalActive = rt.messages.find((m) => m.id === assistantId)!;
    // Invariant 2: canonical message.parts is NOT polluted with fake progress.
    expect(canonicalActive.parts).toEqual([]);
    // Invariant 3: TTFT is NOT polluted.
    expect(rt.turnFirstTokenAt).toBeUndefined();

    // Projected view keeps assistant row count at 1 with display-only fallback progress.
    const duringSilence = projectRuntime(rt).filter((m) => m.role === "assistant");
    expect(duringSilence).toHaveLength(1);
    expect(duringSilence[0]!.id).toBe(assistantId);
    expect(duringSilence[0]!.createdAt).toBe(assistantCreatedAt);
    expect(duringSilence[0]!.blocks).toEqual([
      { type: "progress", text: ACTIVE_ASSISTANT_FALLBACK_PROGRESS },
    ]);
    // Re-check canonical parts remain untouched after projection.
    expect(canonicalActive.parts).toEqual([]);

    // 3. History hydration arrives during the 6s silence with only [user].
    const storedUserOnly = legacySessionMessagesToHermesUIMessages([
      sessionMessage({ id: 101, session_id: sessionId, role: "user", content: "帮我检查日志", timestamp: 1 }),
    ]);
    const duringHydration = projectRuntime(rt, storedUserOnly).filter((m) => m.role === "assistant");
    expect(duringHydration).toHaveLength(1);
    expect(duringHydration[0]!.id).toBe(assistantId);
    expect(duringHydration[0]!.createdAt).toBe(assistantCreatedAt);
    expect(duringHydration[0]!.blocks).toEqual([
      { type: "progress", text: ACTIVE_ASSISTANT_FALLBACK_PROGRESS },
    ]);

    // 4. Next provider_wait arrives after 6s recovery wait
    rt = reduceGatewayEvent(
      rt,
      {
        type: "thinking.delta",
        session_id: sessionId,
        payload: { text: "⚠ no output from provider — reconnecting..." },
      },
      9_000,
    );
    const afterNextWait = projectRuntime(rt, storedUserOnly).filter((m) => m.role === "assistant");
    expect(afterNextWait).toHaveLength(1);
    expect(afterNextWait[0]!.id).toBe(assistantId);
    expect(afterNextWait[0]!.createdAt).toBe(assistantCreatedAt);
    expect(rt.turnFirstTokenAt).toBeUndefined();

    // 5. First real reasoning + tool + text arrive
    rt = reduceGatewayEvent(
      rt,
      { type: "reasoning.delta", session_id: sessionId, payload: { text: "先定位日志目录" } },
      12_000,
    );
    expect(rt.turnFirstTokenAt).toBe(12_000);
    rt = reduceGatewayEvent(
      rt,
      { type: "tool.start", session_id: sessionId, payload: { tool_id: "t1", name: "read_file" } },
      12_500,
    );
    rt = reduceGatewayEvent(
      rt,
      { type: "tool.complete", session_id: sessionId, payload: { tool_id: "t1", name: "read_file", summary: "ok" } },
      13_000,
    );
    rt = reduceGatewayEvent(
      rt,
      { type: "message.delta", session_id: sessionId, payload: { text: "日志已检查完毕。" } },
      13_500,
    );
    const duringOutput = projectRuntime(rt, storedUserOnly).filter((m) => m.role === "assistant");
    expect(duringOutput).toHaveLength(1);
    expect(duringOutput[0]!.id).toBe(assistantId);
    expect(duringOutput[0]!.createdAt).toBe(assistantCreatedAt);
    expect(duringOutput[0]!.blocks?.some((b) => b.type === "progress")).toBe(false);

    // 6. Completion clears progress cleanly and preserves exact TTFT (12_000 - 1_000 = 11_000ms).
    rt = reduceGatewayEvent(
      rt,
      { type: "message.complete", session_id: sessionId, payload: { text: "日志已检查完毕。", status: "complete" } },
      14_000,
    );
    const completed = projectRuntime(rt, storedUserOnly).filter((m) => m.role === "assistant");
    expect(completed).toHaveLength(1);
    expect(completed[0]!.id).toBe(assistantId);
    expect(completed[0]!.status).toBe("complete");
    expect(completed[0]!.blocks?.some((b) => b.type === "progress")).toBe(false);
    expect(completed[0]!.stats?.ttftMs).toBe(11_000);
  });

  it("keeps active assistant visible across status.update(provider_wait) → status.update(ready) and fresh message.start", () => {
    // Fresh message.start creates parts: []
    let rt = reduceGatewayEvent(
      createEmptyChatRuntime(0),
      { type: "message.start", session_id: "s1", payload: { turn_id: "turn-new" } },
      1_000,
    );
    const id = rt.activeAssistantId!;
    expect(rt.messages.find((m) => m.id === id)?.parts).toEqual([]);

    let assistants = projectRuntime(rt).filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0]!.id).toBe(id);
    expect(assistants[0]!.blocks).toEqual([{ type: "progress", text: ACTIVE_ASSISTANT_FALLBACK_PROGRESS }]);

    // New Core status.update(provider_wait) → status.update(ready)
    rt = reduceGatewayEvent(
      rt,
      { type: "status.update", session_id: "s1", payload: { kind: "provider_wait", text: "仍在等待模型响应…" } },
      2_000,
    );
    rt = reduceGatewayEvent(
      rt,
      { type: "status.update", session_id: "s1", payload: { kind: "ready", text: "ready" } },
      3_000,
    );
    expect(rt.messages.find((m) => m.id === id)?.parts).toEqual([]);
    assistants = projectRuntime(rt).filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0]!.id).toBe(id);
    expect(assistants[0]!.blocks).toEqual([{ type: "progress", text: ACTIVE_ASSISTANT_FALLBACK_PROGRESS }]);

    // Reuses non-error statusMessage (e.g. tool.generating) when parts are still empty
    rt = reduceGatewayEvent(
      rt,
      { type: "tool.generating", session_id: "s1", payload: { name: "terminal" } },
      4_000,
    );
    assistants = projectRuntime(rt).filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0]!.blocks).toEqual([{ type: "progress", text: "正在准备运行终端命令…" }]);
    expect(rt.turnFirstTokenAt).toBeUndefined();
  });

  it("never renders a ghost placeholder row on Stop, error, completion, approval/clarification blocker, or queued prompt", () => {
    const sessionId = "s-guard";

    // 1. Stop during empty silence or progress-only state
    const stopStore = createStore();
    stopStore.set(startPromptAtom, { sessionId, text: "hello", now: 1_000 });
    let rt = stopStore.get(chatRuntimeBySessionAtom)[sessionId]!;
    rt = reduceGatewayEvent(
      rt,
      { type: "thinking.delta", session_id: sessionId, payload: { text: "⏳ waiting on model..." } },
      2_000,
    );
    rt = reduceGatewayEvent(
      rt,
      { type: "thinking.delta", session_id: sessionId, payload: { text: "" } },
      3_000,
    );
    expect(projectRuntime(rt).filter((m) => m.role === "assistant")).toHaveLength(1);

    stopStore.set(chatRuntimeBySessionAtom, { [sessionId]: rt });
    stopStore.set(markSessionInterruptedAtom, sessionId);
    const interruptedRt = stopStore.get(chatRuntimeBySessionAtom)[sessionId]!;
    expect(projectRuntime(interruptedRt).filter((m) => m.role === "assistant")).toHaveLength(0);

    // Also when interrupted while optimistic progress is still in parts
    const stopProgressStore = createStore();
    stopProgressStore.set(startPromptAtom, { sessionId, text: "hello", now: 1_000 });
    stopProgressStore.set(markSessionInterruptedAtom, sessionId);
    const interruptedProgressRt = stopProgressStore.get(chatRuntimeBySessionAtom)[sessionId]!;
    expect(projectRuntime(interruptedProgressRt).filter((m) => m.role === "assistant")).toHaveLength(0);

    // 2. Error event during silence leaves no ghost assistant row (only error notice)
    const erroredRt = reduceGatewayEvent(
      rt,
      { type: "error", session_id: sessionId, payload: { error: "upstream timeout" } },
      4_000,
    );
    expect(projectRuntime(erroredRt).filter((m) => m.role === "assistant")).toHaveLength(0);
    expect(projectRuntime(erroredRt).some((m) => m.role === "system" && m.error)).toBe(true);

    // 3. Empty message.complete leaves no ghost assistant row
    const emptyCompletedRt = reduceGatewayEvent(
      rt,
      { type: "message.complete", session_id: sessionId, payload: { text: "", status: "complete" } },
      4_000,
    );
    expect(projectRuntime(emptyCompletedRt).filter((m) => m.role === "assistant")).toHaveLength(0);

    // 4. Approval blocker with empty assistant parts leaves no ghost assistant row
    const approvalRt = reduceGatewayEvent(
      rt,
      {
        type: "approval.request",
        session_id: sessionId,
        payload: { request_id: "req-1", command: "rm -rf /tmp/demo" },
      },
      4_000,
    );
    expect(projectRuntime(approvalRt).filter((m) => m.role === "assistant")).toHaveLength(0);

    // 5. Pure queued prompt (metadata.promptQueued === true) with empty parts leaves no ghost assistant row
    const queuedStore = createStore();
    queuedStore.set(startPromptAtom, { sessionId, text: "queued msg", now: 5_000, clientMessageId: "cm-q" });
    queuedStore.set(bindPromptReceiptAtom, { sessionId, clientMessageId: "cm-q", receipt: { status: "queued" } });
    let queuedRt = queuedStore.get(chatRuntimeBySessionAtom)[sessionId]!;
    queuedRt = {
      ...queuedRt,
      messages: queuedRt.messages.map((m) =>
        m.id === queuedRt.activeAssistantId ? { ...m, parts: [] } : m,
      ),
    };
    expect(projectRuntime(queuedRt).filter((m) => m.role === "assistant")).toHaveLength(0);

    // 6. Error/warn statusMessage is never reused as fallback progress text
    const fallbackWarn = hermesUIMessageToChatMessage(
      uiMessage({ id: "live-warn", status: "streaming", parts: [] }),
      { activeAssistantId: "live-warn", statusKind: "warn", statusMessage: "旧告警" },
    );
    expect(fallbackWarn?.blocks).toEqual([{ type: "progress", text: ACTIVE_ASSISTANT_FALLBACK_PROGRESS }]);
  });
});
