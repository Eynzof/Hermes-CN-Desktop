import { describe, expect, it } from "vitest";
import type { HermesUIMessage, SessionSummary } from "@hermes/protocol";
import {
  dayGroupOf,
  deriveRowStatus,
  groupSessionsByDay,
  lastAssistantText,
  lastAssistantTextFromLog,
  matchesFilter,
  rowTimeLabel,
  runningActivityText,
  summarizeReply,
  type SidebarRuntime,
} from "./sidebar-rows";
import { toolActivityText } from "@/lib/activity";

// 2026-12-05 是星期六。
const NOW = new Date(2026, 11, 5, 15, 30);
const at = (month: number, day: number, hour = 12, minute = 0) =>
  new Date(2026, month - 1, day, hour, minute).getTime() / 1000;

function session(id: string, activeAt: number, extra: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    model: "model",
    title: id,
    started_at: activeAt - 60,
    ended_at: activeAt,
    last_active: activeAt,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    ...extra,
  };
}

function message(role: HermesUIMessage["role"], parts: HermesUIMessage["parts"]): HermesUIMessage {
  return { id: `${role}-${parts.length}`, sessionId: "s", role, createdAt: 0, status: "complete", parts };
}

function runtime(extra: Partial<SidebarRuntime> = {}): SidebarRuntime {
  return { streamStatus: "streaming", messages: [], pendingApprovals: [], pendingClarifications: [], ...extra };
}

describe("dayGroupOf", () => {
  it("labels today, yesterday, weekdays within a week, and earlier", () => {
    expect(dayGroupOf(at(12, 5, 0, 1), NOW).label).toBe("今天");
    expect(dayGroupOf(at(12, 4, 23, 59), NOW).label).toBe("昨天");
    expect(dayGroupOf(at(12, 3), NOW).label).toBe("星期四");
    expect(dayGroupOf(at(11, 29), NOW).label).toBe("星期日");
    expect(dayGroupOf(at(11, 28), NOW).label).toBe("更早");
  });

  it("treats a clock-skewed future timestamp as today", () => {
    expect(dayGroupOf(at(12, 6), NOW).key).toBe("today");
  });
});

describe("groupSessionsByDay", () => {
  it("sorts by last activity and keeps group order newest first", () => {
    const groups = groupSessionsByDay(
      [session("old", at(11, 1)), session("today-a", at(12, 5, 9)), session("yday", at(12, 4)), session("today-b", at(12, 5, 14))],
      NOW,
    );
    expect(groups.map((group) => [group.label, group.items.map((item) => item.id)])).toEqual([
      ["今天", ["today-b", "today-a"]],
      ["昨天", ["yday"]],
      ["更早", ["old"]],
    ]);
  });
});

describe("rowTimeLabel", () => {
  it("shows HH:MM today, 昨天, 周X within a week, M/D earlier", () => {
    expect(rowTimeLabel(at(12, 5, 9, 5), NOW)).toBe("09:05");
    expect(rowTimeLabel(at(12, 4), NOW)).toBe("昨天");
    expect(rowTimeLabel(at(12, 2), NOW)).toBe("周三");
    expect(rowTimeLabel(at(10, 9), NOW)).toBe("10/9");
  });
});

describe("summarizeReply", () => {
  it("flattens markdown into one line", () => {
    expect(summarizeReply("## 结论\n\n已提交修复到 `main`（**fdf9d2c**），[详情](http://x)\n```sh\npnpm check\n```")).toBe(
      "结论 已提交修复到 main（fdf9d2c），详情",
    );
  });

  it("truncates with an ellipsis", () => {
    expect(summarizeReply("一二三四五六七八九十", 6)).toBe("一二三四五…");
  });
});

describe("last assistant text", () => {
  it("takes the last non-empty text part of the last assistant message", () => {
    const messages = [
      message("user", [{ type: "text", text: "问" }]),
      message("assistant", [
        { type: "text", text: "先看看" },
        { type: "tool", toolCallId: "1", name: "terminal", state: "done" },
        { type: "text", text: "做完了" },
        { type: "reasoning", text: "想" },
      ]),
    ];
    expect(lastAssistantText(messages)).toBe("做完了");
  });

  it("reads the persisted log", () => {
    expect(
      lastAssistantTextFromLog([
        { role: "assistant", content: "旧回复" },
        { role: "user", content: "再来" },
        { role: "tool", content: "{}" },
        { role: "assistant", content: "新回复" },
      ]),
    ).toBe("新回复");
    expect(lastAssistantTextFromLog([{ role: "user", content: "只有问题" }])).toBeNull();
  });
});

describe("runningActivityText", () => {
  it("names the running tool the same way as the chat line and execution history", () => {
    const tool = { name: "terminal", input: { command: "pnpm test" } };
    const rt = runtime({
      messages: [message("assistant", [{ type: "tool", toolCallId: "1", ...tool, state: "running" }])],
    });
    const said = runningActivityText(rt);
    expect(said).toBe(toolActivityText({ name: tool.name, args: tool.input }));
    expect(said.startsWith("正在")).toBe(true);
    const mcp = runningActivityText(
      runtime({ messages: [message("assistant", [{ type: "tool", toolCallId: "1", name: "mcp__gh__read_file", state: "running" }])] }),
    );
    expect(mcp).toBe(toolActivityText({ name: "mcp__gh__read_file", args: null }));
  });

  it("reports waiting for the model, thinking and writing", () => {
    expect(runningActivityText(runtime({ streamStatus: "connecting" }))).toBe("已发送请求，等待模型响应");
    expect(runningActivityText(runtime({ messages: [message("assistant", [{ type: "reasoning", text: "…" }])] }))).toBe(
      "正在思考…",
    );
    expect(runningActivityText(runtime({ messages: [message("assistant", [{ type: "text", text: "…" }])] }))).toBe(
      "正在输出…",
    );
  });
});

describe("deriveRowStatus", () => {
  const base = session("a", at(12, 5), { preview: "帮我整理发布清单" });

  it("shows a breathing running dot and the live activity", () => {
    const status = deriveRowStatus({ session: base, runtime: runtime(), running: true, unread: false });
    expect(status).toMatchObject({ dot: "running", kind: "running", text: "正在思考…" });
  });

  it("puts a waiting question first, as 待处理", () => {
    const status = deriveRowStatus({
      session: base,
      runtime: runtime({ pendingClarifications: [{ question: "要清理磁盘吗？" }] }),
      running: true,
      unread: false,
    });
    expect(status).toMatchObject({ dot: "waiting", kind: "waiting", lead: "待处理", text: "要清理磁盘吗？" });
    expect(matchesFilter("attention", status, false)).toBe(true);
  });

  it("summarises a finished turn as 已完成", () => {
    const status = deriveRowStatus({
      session: base,
      running: false,
      unread: true,
      lastReply: "已经把三个步骤整理成一页文档。",
    });
    expect(status).toMatchObject({ dot: "unread", kind: "done", lead: "已完成", text: "已经把三个步骤整理成一页文档。" });
  });

  it("falls back to the first-message preview without a cached reply", () => {
    const status = deriveRowStatus({ session: base, running: false, unread: false });
    expect(status).toMatchObject({ dot: null, kind: "preview", lead: null, text: "帮我整理发布清单" });
  });

  it("shows the message count when the preview just repeats the title", () => {
    const status = deriveRowStatus({
      session: { ...base, title: "帮我整理发布清单 3f2a1c", preview: "帮我整理发布清单", message_count: 6 },
      running: false,
      unread: false,
    });
    expect(status).toMatchObject({ kind: "empty", text: "6 条消息" });
  });

  it("reads the first question of a batch clarify", () => {
    const status = deriveRowStatus({
      session: base,
      runtime: runtime({ pendingClarifications: [{ question: "", questions: [{ question: "选择平台" }] }] }),
      running: true,
      unread: false,
    });
    expect(status).toMatchObject({ kind: "waiting", text: "选择平台" });
  });

  it("marks errored sessions red", () => {
    const status = deriveRowStatus({ session: { ...base, end_reason: "error" }, running: false, unread: false });
    expect(status.dot).toBe("failed");
    expect(matchesFilter("attention", status, false)).toBe(true);
    expect(matchesFilter("running", status, false)).toBe(false);
  });

  it("trusts a newer completed runtime over a stale error end_reason", () => {
    const status = deriveRowStatus({
      session: { ...base, end_reason: "error" },
      runtime: runtime({ streamStatus: "complete" }),
      running: false,
      unread: false,
    });
    expect(status.failed).toBe(false);
  });
});

describe("matchesFilter", () => {
  const done = deriveRowStatus({ session: session("a", at(12, 5)), running: false, unread: false });
  it("keeps archived sessions out of every list but 已归档", () => {
    expect(matchesFilter("all", done, true)).toBe(false);
    expect(matchesFilter("archived", done, true)).toBe(true);
    expect(matchesFilter("archived", done, false)).toBe(false);
    expect(matchesFilter("all", done, false)).toBe(true);
  });
});
