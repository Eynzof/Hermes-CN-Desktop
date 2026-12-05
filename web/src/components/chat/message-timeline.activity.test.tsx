import ReactDOMServer from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { MessageTimeline, type TimelineActivity } from "./message-timeline";
import type { ChatMessage, ChatToolItem } from "./chat-types";

const tool = (tool_id: string, context: string): ChatToolItem => ({
  tool_id,
  name: "terminal",
  status: "done",
  startedAt: 1_000,
  completedAt: 1_200,
  context,
});

const render = (messages: ChatMessage[], activity: TimelineActivity) =>
  ReactDOMServer.renderToStaticMarkup(
    <MemoryRouter>
      <MessageTimeline messages={messages} activity={activity} />
    </MemoryRouter>,
  );

const blocks: ChatMessage["blocks"] = [
  { type: "reasoning", text: "INNER_THOUGHT" },
  { type: "text", text: "NARRATION_BEFORE_TOOL" },
  { type: "tool", tool: tool("t1", "SECRET_CMD") },
  { type: "steer", text: "顺便看下 lint" },
  { type: "text", text: "FINAL_REPLY" },
];

describe("MessageTimeline in activity-panel mode (spec §7)", () => {
  it("keeps only the final reply and steer, plus the turn summary link", () => {
    const html = render(
      [
        { id: "u1", role: "user", createdAt: 900, text: "跑一下" },
        { id: "a1", role: "assistant", createdAt: 1_000, status: "complete", blocks },
      ],
      { summaries: new Map([["a1", { text: "用时 2 分 13 秒 · 运行 1 条命令", focusId: "u1:user" }]]), onOpen: () => {} },
    );
    expect(html).toContain("FINAL_REPLY");
    expect(html).toContain("顺便看下 lint");
    expect(html).toContain("用时 2 分 13 秒 · 运行 1 条命令");
    expect(html).not.toContain("NARRATION_BEFORE_TOOL");
    expect(html).not.toContain("INNER_THOUGHT");
    expect(html).not.toContain("SECRET_CMD");
    expect(html).not.toContain("运行了 1 个工具");
  });

  it("shows the activity line instead of the progress block while streaming", () => {
    const html = render(
      [
        { id: "u1", role: "user", createdAt: 900, text: "跑一下" },
        {
          id: "a1",
          role: "assistant",
          createdAt: 1_000,
          status: "streaming",
          blocks: [{ type: "text", text: "NARRATION" }, { type: "tool", tool: { ...tool("t1", "X"), status: "running" } }],
        },
      ],
      { summaries: new Map(), line: <span>ACTIVITY_LINE</span>, onOpen: () => {} },
    );
    expect(html).toContain("ACTIVITY_LINE");
    expect(html).not.toContain("NARRATION");
  });
});
