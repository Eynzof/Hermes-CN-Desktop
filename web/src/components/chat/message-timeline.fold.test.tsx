import ReactDOMServer from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { MessageTimeline } from "./message-timeline";
import type { ChatMessage, ChatToolItem } from "./chat-types";

const render = (messages: ChatMessage[]) =>
  ReactDOMServer.renderToStaticMarkup(
    <MemoryRouter>
      <MessageTimeline messages={messages} />
    </MemoryRouter>,
  );

function tool(overrides: Partial<ChatToolItem>): ChatToolItem {
  return {
    tool_id: overrides.tool_id ?? "t",
    name: "terminal",
    status: "done",
    startedAt: 1_000,
    completedAt: 1_200,
    ...overrides,
  };
}

function assistant(blocks: ChatMessage["blocks"], status: ChatMessage["status"] = "complete"): ChatMessage {
  return { id: "a1", role: "assistant", createdAt: 1_000, status, blocks };
}

describe("MessageTimeline technical-detail folding", () => {
  it("folds a tool run with interleaved reasoning into one summary and keeps prose visible", () => {
    const html = render([
      { id: "u1", role: "user", createdAt: 900, text: "帮我修 bug" },
      assistant([
        { type: "text", text: "我先看看日志。" },
        { type: "tool", tool: tool({ tool_id: "t1", context: "SECRET_CMD_ONE" }) },
        { type: "reasoning", text: "INNER_THOUGHT" },
        { type: "tool", tool: tool({ tool_id: "t2", name: "web_search", context: "SECRET_QUERY" }) },
        { type: "tool", tool: tool({ tool_id: "t3", context: "SECRET_CMD_TWO" }) },
        { type: "text", text: "修好了。" },
      ]),
    ]);

    expect(html).toContain("我先看看日志。");
    expect(html).toContain("修好了。");
    // 三个工具 + 中间推理只出现一行摘要
    expect(html.match(/运行了 3 个工具/g)).toHaveLength(1);
    expect(html).toContain("2 条终端命令、1 次搜索");
    // 明细默认折叠
    expect(html).not.toContain("SECRET_CMD_ONE");
    expect(html).not.toContain("SECRET_QUERY");
    expect(html).not.toContain("INNER_THOUGHT");
    expect(html).toContain('aria-expanded="false"');
  });

  it("keeps failures visible while the group stays collapsed", () => {
    const html = render([
      assistant([
        { type: "tool", tool: tool({ tool_id: "t1", context: "SECRET_CMD" }) },
        { type: "tool", tool: tool({ tool_id: "t2", name: "read_file", status: "error", error: "permission denied" }) },
      ]),
    ]);

    expect(html).toContain("运行了 2 个工具，1 个失败");
    expect(html).toContain("permission denied");
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("SECRET_CMD");
  });

  it("renders a mid-reply steer as a user bubble between the outputs", () => {
    const html = render([
      assistant([
        { type: "text", text: "BEFORE_STEER" },
        { type: "steer", text: "STEER_TEXT" },
        { type: "text", text: "AFTER_STEER" },
      ]),
    ]);

    expect(html).toContain("回复途中补充");
    const before = html.indexOf("BEFORE_STEER");
    const steer = html.indexOf("STEER_TEXT");
    const after = html.indexOf("AFTER_STEER");
    expect(before).toBeGreaterThan(-1);
    expect(steer).toBeGreaterThan(before);
    expect(after).toBeGreaterThan(steer);
  });

  it("does not fold CLI delegations or separate tool runs split by prose", () => {
    const html = render([
      assistant([
        { type: "tool", tool: tool({ tool_id: "t1" }) },
        { type: "text", text: "中间说明" },
        { type: "tool", tool: tool({ tool_id: "t2" }) },
      ]),
    ]);

    expect(html.match(/运行了终端命令/g)).toHaveLength(2);
  });
});
