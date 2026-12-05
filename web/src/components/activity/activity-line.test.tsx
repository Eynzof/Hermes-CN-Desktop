import ReactDOMServer from "react-dom/server";
import { describe, expect, it } from "vitest";
import { codingSession, liveTurn } from "@/lib/activity/__fixtures__/sessions";
import type { ActivityEvent, ToolEvent } from "@/lib/activity";
import { getDefaultStore } from "jotai";
import { turnPhaseBySessionAtom } from "@/stores/turn-phase";
import { ActivityLine, commonPrefixLength, preferTurnPhase } from "./activity-line";
import { ToolStepDetail } from "./tool-step-detail";

const html = (node: React.ReactElement) => ReactDOMServer.renderToStaticMarkup(node);

describe("commonPrefixLength", () => {
  it("keeps the shared head of two status texts", () => {
    expect(commonPrefixLength("正在运行 pnpm check", "正在运行 pnpm build")).toBe("正在运行 pnpm ".length);
    expect(commonPrefixLength("正在读取 a.ts", "正在思考")).toBe(2);
    expect(commonPrefixLength("", "正在思考")).toBe(0);
  });

  it("never splits a surrogate pair", () => {
    expect(commonPrefixLength("看 😀 a", "看 😃 a")).toBe(2);
  });
});

describe("ActivityLine", () => {
  it("renders nothing when idle without idleText", () => {
    expect(html(<ActivityLine events={codingSession} running={false} />)).toBe("");
  });

  it("shows idleText when not running", () => {
    const out = html(<ActivityLine events={codingSession} running={false} variant="list" idleText="已完成：修好了构建" />);
    expect(out).toContain('data-state="idle"');
    expect(out).toContain("已完成：修好了构建");
  });

  it("shows the steadied current step while running", () => {
    const out = html(<ActivityLine events={liveTurn} running onOpen={() => undefined} onStop={() => undefined} />);
    expect(out).toContain('role="status"');
    expect(out).toContain('data-state="running"');
    expect(out).toContain("正在运行 pnpm check");
    expect(out).toContain("停止");
    expect(out).toContain('title="打开执行历史"');
  });

  it("infers running from the events when the prop is omitted", () => {
    expect(html(<ActivityLine events={liveTurn} />)).toContain("正在运行 pnpm check");
    expect(html(<ActivityLine events={codingSession} />)).toBe("");
  });

  it("uses the waiting tone while waiting for the user", () => {
    const waiting: ActivityEvent[] = [
      { kind: "user", id: "u", at: 1, text: "升级依赖" },
      { kind: "state", id: "w", at: 2, state: "waiting_user", detail: "要不要现在就升级？" },
    ];
    const out = html(<ActivityLine events={waiting} running />);
    expect(out).toContain('data-state="waiting"');
    expect(out).toContain("等待你的决定：要不要现在就升级？");
  });

  it("falls back to a generic line when running with no events yet", () => {
    expect(html(<ActivityLine events={[]} running variant="list" />)).toContain("正在处理");
  });
});

describe("turn phase", () => {
  it("prefers the Core phase unless a tool is running or the user is asked", () => {
    expect(preferTurnPhase(null, null)).toBe(false);
    expect(preferTurnPhase({ phase: "streaming" }, null)).toBe(false);
    expect(preferTurnPhase({ phase: "connecting" }, null)).toBe(true);
    expect(preferTurnPhase({ phase: "retrying" }, { tool: false })).toBe(true);
    expect(preferTurnPhase({ phase: "retrying" }, { tool: true, endedAt: 5 })).toBe(true);
    expect(preferTurnPhase({ phase: "retrying" }, { tool: true })).toBe(false);
    expect(preferTurnPhase({ phase: "compacting" }, { waiting: true })).toBe(false);
  });

  it("shows the phase text with a countdown while retrying", () => {
    const store = getDefaultStore();
    store.set(turnPhaseBySessionAtom, {
      "gw-1": { phase: "retrying", text: "重试第 2 次（超时），5 秒后", since: Date.now(), retryInS: 5 },
    });
    try {
      const waiting: ActivityEvent[] = [{ kind: "user", id: "u", at: Date.now(), text: "你好" }];
      const out = html(<ActivityLine events={waiting} running sessionId="gw-1" />);
      expect(out).toContain('data-phase="retrying"');
      expect(out).toContain('data-state="retrying"');
      // 原话里的「5 秒后」去掉，秒数只由倒计时给。
      expect(out).toContain("重试第 2 次（超时）");
      expect(out).not.toContain("（超时），5 秒后");
      expect(out).toContain("5 秒后重试");
      // 别的会话不受影响。
      expect(html(<ActivityLine events={waiting} running sessionId="gw-2" />)).not.toContain("data-phase");
    } finally {
      store.set(turnPhaseBySessionAtom, {});
    }
  });

  it("counts as running when only the phase is known", () => {
    const store = getDefaultStore();
    store.set(turnPhaseBySessionAtom, { "gw-1": { phase: "connecting", text: "连接模型中", since: Date.now() } });
    try {
      expect(html(<ActivityLine events={[]} sessionId="gw-1" />)).toContain("连接模型中");
    } finally {
      store.set(turnPhaseBySessionAtom, {});
    }
  });
});

function tool(id: string): ToolEvent {
  const event = codingSession.find((e): e is ToolEvent => e.kind === "tool" && e.id === id);
  if (!event) throw new Error(id);
  return event;
}

describe("ToolStepDetail", () => {
  it("shows a command and its failed output", () => {
    const out = html(<ToolStepDetail event={tool("t1")} />);
    expect(out).toContain("命令");
    expect(out).toContain("pnpm build");
    expect(out).toContain("退出码");
    expect(out).toContain('data-tone="failed"');
  });

  it("renders a patch as diff rows", () => {
    const out = html(<ToolStepDetail event={tool("t5")} />);
    expect(out).toContain('data-mark="+"');
    expect(out).toContain('data-mark="-"');
    expect(out).toContain("colors.legacy");
    // 调用和结果各有一份 diff 时只显示结果那份。
    expect(out.match(/aria-label="改动"/g)).toHaveLength(1);
  });

  it("says the result is pending while running", () => {
    const running = liveTurn.find((e): e is ToolEvent => e.kind === "tool" && e.status === "running")!;
    expect(html(<ToolStepDetail event={running} />)).toContain("还在运行");
  });

  it("frames highlighted code with a language label and a copy button", () => {
    const out = html(<ToolStepDetail event={tool("t3")} />);
    expect(out).toContain('data-kind="code"');
    expect(out).toContain(">ts<");
    expect(out).toContain("src/theme/index.ts");
    expect(out).toContain("1–40 行");
  });

  it("renders a todo as a checklist with a count and copy", () => {
    const out = html(<ToolStepDetail event={tool("t8")} />);
    expect(out).toContain('data-kind="checklist"');
    expect(out).toContain("清单 2/3");
    expect(out).toContain("完成");
    expect(out).not.toContain(">todos<");
  });

  it("lists sub-agent calls under a delegate step", () => {
    const children = codingSession.filter((e): e is ToolEvent => e.kind === "tool" && e.parentId === "t12");
    const out = html(<ToolStepDetail event={tool("t12")} childEvents={children} />);
    expect(out).toContain(`子 agent 里的 ${children.length} 个调用`);
  });
});
