import { describe, expect, it, vi } from "vitest";
import type { ContextInventoryResult, HermesUIMessage, SessionMessage } from "@hermes/protocol";
import type { UiTurnStats } from "@/lib/ui-store";
import type { SubagentProgress } from "@/stores/subagents";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn(),
  };
});

import { fetchJSON } from "@/lib/transport";
import {
  buildTraceSessionView,
  computeWaterfallLayout,
  exportTraceToLangfuseJson,
  exportTraceToOtlpJson,
  fetchSessionMessageFull,
  filterTraceSpans,
  formatSpanJson,
} from "./trace-model";

const BASE_SEC = 1_798_382_000;

function makeRawConversation(): SessionMessage[] {
  return [
    {
      id: 101,
      session_id: "sess-trace-1",
      role: "user",
      content: "帮我排查生产包体积过大的原因\n<system-reminder>cwd=/Users/dev/acme-docs-site · branch=main</system-reminder>",
      timestamp: BASE_SEC,
      token_count: 32,
    },
    {
      id: 102,
      session_id: "sess-trace-1",
      role: "assistant",
      content: "先运行生产构建分析主 chunk 体积分布。",
      reasoning_content: "先通过 Vite 构建产物查看 chunk 大小，再定位静态全量导入。",
      tool_calls: [
        {
          id: "call_bash_1",
          type: "function",
          function: {
            name: "bash",
            arguments: JSON.stringify({ command: "pnpm run build -- --mode analyze", timeout_ms: 60000 }),
          },
        },
      ],
      finish_reason: "tool_calls",
      timestamp: BASE_SEC + 2,
      token_count: 140,
    },
    {
      id: 103,
      session_id: "sess-trace-1",
      role: "tool",
      tool_name: "bash",
      tool_call_id: "call_bash_1",
      content: JSON.stringify({
        exit_code: 0,
        duration_s: 2.412,
        output: "dist/assets/index-8a3f.js 1,428.42 kB\n[完整输出已落盘: ~/.hermes/outputs/call_bash_1.log]",
        truncated: true,
        output_path: "~/.hermes/outputs/call_bash_1.log",
      }),
      timestamp: BASE_SEC + 5,
    },
    {
      id: 104,
      session_id: "sess-trace-1",
      role: "assistant",
      content: "主 chunk 超 1.4MB，并行委派子 Agent 排查慢查询。",
      tool_calls: [
        {
          id: "call_delegate_1",
          type: "function",
          function: {
            name: "delegate_task",
            arguments: JSON.stringify({ name: "sql-audit", goal: "扫描 server/routes/ 查询与索引" }),
          },
        },
      ],
      finish_reason: "tool_calls",
      timestamp: BASE_SEC + 7,
      token_count: 190,
    },
    {
      id: 105,
      session_id: "sess-trace-1",
      role: "tool",
      tool_name: "delegate_task",
      tool_call_id: "call_delegate_1",
      content: JSON.stringify({ summary: "orders.ts:48 缺少 (tenant_id, created_at DESC) 联合索引" }),
      timestamp: BASE_SEC + 12,
    },
    {
      id: 106,
      session_id: "sess-trace-1",
      role: "assistant",
      content: "已完成构建产物分析与 API 查询排查。",
      finish_reason: "stop",
      timestamp: BASE_SEC + 14,
      token_count: 260,
    },
  ];
}

const SAMPLE_INVENTORY: ContextInventoryResult = {
  status: "ready",
  groups: [
    {
      id: "system_prompt",
      tokens: 2900,
      items: [{ id: "prompt:identity", kind: "prompt_section", name: "identity", tokens: 2900, has_text: true }],
    },
    {
      id: "tools",
      tokens: 1300,
      items: [
        {
          id: "toolset:terminal",
          kind: "toolset",
          name: "terminal",
          tokens: 1300,
          has_text: false,
          tools: [{ id: "tool:bash", name: "bash", tokens: 386 }],
        },
      ],
    },
    {
      id: "skills",
      tokens: 410,
      items: [{ id: "skill:vite-audit", kind: "skill", name: "vite-audit", tokens: 410, has_text: true }],
    },
    { id: "conversation", tokens: 620, items: [] },
  ],
  deferred: [],
  estimated_total: 5230,
  context_max: 200000,
  context_percent: 2.6,
  context_used: 5230,
  context_estimated: false,
  model: "claude-sonnet",
};

describe("buildTraceSessionView", () => {
  it("establishes generation -> tool parent-child hierarchy and extracts system prompt + reminders", () => {
    const turnStats: UiTurnStats[] = [
      {
        id: "stat-1",
        sessionId: "sess-trace-1",
        turnIndex: 1,
        model: "claude-sonnet",
        ttftMs: 418,
        durationMs: 14200,
        tokensInput: 148200,
        tokensOutput: 3800,
        tokensTotal: 152000,
        cacheRead: 130400,
        cacheWrite: 4100,
        costUsd: 0.041,
        finishReason: "stop",
      },
    ];

    const view = buildTraceSessionView({
      sessionId: "sess-trace-1",
      rawMessages: makeRawConversation(),
      turnStats,
      contextInventory: SAMPLE_INVENTORY,
    });

    expect(view.systemSpan).not.toBeNull();
    expect(view.systemSpan?.kind).toBe("context_inject");
    expect(view.systemSpan?.skillCount).toBe(1);
    expect(view.systemSpan?.toolSchemaCount).toBe(1);

    const reminderSpan = view.spans.find((sp) => sp.contextSubtype === "system_reminder");
    expect(reminderSpan).toBeTruthy();
    expect(reminderSpan?.summary).toContain("acme-docs-site");

    const gen1 = view.spans.find((sp) => sp.spanId === "span-gen-102");
    const bashTool = view.spans.find((sp) => sp.spanId === "span-tool-103");
    expect(gen1?.kind).toBe("generation");
    expect(bashTool?.kind).toBe("tool");
    expect(bashTool?.parentSpanId).toBe(gen1?.spanId);
    expect(bashTool?.persistedMessageId).toBe(103);
    expect(bashTool?.durationMs).toBe(2412);
    expect(bashTool?.timingEstimated).toBe(false);
    expect(bashTool?.toolExitCode).toBe(0);
    expect(bashTool?.toolOutputTruncated).toBe(true);
    expect(bashTool?.toolTruncatedPath).toBe("~/.hermes/outputs/call_bash_1.log");

    expect(view.kpi.turnCount).toBe(1);
    expect(view.kpi.totalDurationMs).toBe(14200);
    expect(view.kpi.totalTokens).toBe(152000);
    expect(view.kpi.cacheHitPct).toBeCloseTo(88.0, 0);
    expect(view.kpi.totalCostUsd).toBe(0.041);
  });

  it("mounts nested SubagentNode tree and stream steps under the matching delegate_task tool span", () => {
    const subagents: SubagentProgress[] = [
      {
        id: "sub-sql-audit",
        parentId: null,
        goal: "扫描 server/routes/ 查询与索引",
        model: "claude-sonnet",
        status: "completed",
        taskCount: 1,
        taskIndex: 0,
        startedAt: (BASE_SEC + 7) * 1000,
        updatedAt: (BASE_SEC + 12) * 1000,
        durationSeconds: 5.1,
        inputTokens: 12400,
        outputTokens: 980,
        costUsd: 0.008,
        toolCount: 2,
        filesRead: ["server/routes/orders.ts", "server/db/schema.sql"],
        filesWritten: [],
        summary: "orders.ts:48 缺少联合索引",
        stream: [
          { at: (BASE_SEC + 8) * 1000, kind: "tool", text: 'search_files("SELECT .* FROM in server/routes/")' },
          { at: (BASE_SEC + 9) * 1000, kind: "tool", text: 'read_file("server/db/schema.sql")' },
          { at: (BASE_SEC + 11) * 1000, kind: "summary", text: "汇总: orders.ts:48 缺联合索引" },
        ],
      },
      {
        id: "sub-child-index",
        parentId: "sub-sql-audit",
        goal: "核验索引选择性",
        status: "completed",
        taskCount: 1,
        taskIndex: 0,
        startedAt: (BASE_SEC + 10) * 1000,
        updatedAt: (BASE_SEC + 11) * 1000,
        durationSeconds: 0.9,
        filesRead: [],
        filesWritten: [],
        stream: [],
      },
    ];

    const view = buildTraceSessionView({
      sessionId: "sess-trace-1",
      rawMessages: makeRawConversation(),
      subagents,
    });

    const delegateTool = view.spans.find((sp) => sp.toolName === "delegate_task");
    const rootSub = view.spans.find((sp) => sp.spanId === "span-subagent-sub-sql-audit");
    const childSub = view.spans.find((sp) => sp.spanId === "span-subagent-sub-child-index");
    const streamChildren = view.spans.filter((sp) => sp.parentSpanId === rootSub?.spanId);

    expect(delegateTool).toBeTruthy();
    expect(rootSub?.parentSpanId).toBe(delegateTool?.spanId);
    expect(rootSub?.depth).toBe(1);
    expect(rootSub?.durationMs).toBe(5100);
    expect(childSub?.parentSpanId).toBe(rootSub?.spanId);
    expect(childSub?.depth).toBe(2);
    expect(streamChildren.length).toBe(4); // 3 stream steps + 1 nested subagent
    expect(view.hasSubagents).toBe(true);
    expect(view.kpi.substepCount).toBeGreaterThanOrEqual(4);
  });

  it("filters out decorative CLI kaomoji and spinner thinking lines from subagent generation spans while keeping real tools and substantive progress", () => {
    const subagents: SubagentProgress[] = [
      {
        id: "sub-spinner-noise",
        parentId: null,
        goal: "扫描 server/routes/ 查询与索引",
        status: "completed",
        taskCount: 1,
        taskIndex: 0,
        startedAt: (BASE_SEC + 7) * 1000,
        updatedAt: (BASE_SEC + 12) * 1000,
        durationSeconds: 5.0,
        filesRead: [],
        filesWritten: [],
        stream: [
          { at: (BASE_SEC + 7) * 1000, kind: "progress", text: "ಠ_ಠ brainstorming..." },
          { at: (BASE_SEC + 8) * 1000, kind: "progress", text: "🔀 [set 1 · 3/4] read_file, search_files" },
          { at: (BASE_SEC + 9) * 1000, kind: "tool", text: 'Read File("use-agents.ts")' },
          { at: (BASE_SEC + 9) * 1000, kind: "thinking", text: "°□°) contemplating..." },
          { at: (BASE_SEC + 10) * 1000, kind: "progress", text: "deliberating..." },
          { at: (BASE_SEC + 10) * 1000, kind: "progress", text: "(｡◕‿◕｡) pondering..." },
          { at: (BASE_SEC + 11) * 1000, kind: "tool", text: 'Search Files("export function notifyFromGatewayEvent")' },
          { at: (BASE_SEC + 12) * 1000, kind: "summary", text: "已定位 2 处热路径瓶颈" },
        ],
      },
    ];

    const view = buildTraceSessionView({
      sessionId: "sess-trace-1",
      rawMessages: makeRawConversation(),
      subagents,
    });

    const subSpan = view.spans.find((sp) => sp.spanId === "span-subagent-sub-spinner-noise");
    const children = view.spans.filter((sp) => sp.parentSpanId === subSpan?.spanId);

    expect(subSpan?.subagentChildSpanCount).toBe(4);
    expect(children.map((sp) => sp.summary)).toEqual([
      "🔀 [set 1 · 3/4] read_file, search_files",
      'Read File("use-agents.ts")',
      'Search Files("export function notifyFromGatewayEvent")',
      "已定位 2 处热路径瓶颈",
    ]);
  });

  it("anchors clock-skewed replayed subagents inside parent delegate_task window and preserves exact tool duration_s", () => {
    const skewedSubagents: SubagentProgress[] = [
      {
        id: "sub-skewed",
        parentId: null,
        goal: "扫描 server/routes/ 查询与索引",
        status: "completed",
        taskCount: 1,
        taskIndex: 0,
        startedAt: (BASE_SEC + 1800) * 1000, // 30 minutes later than historical message row
        updatedAt: (BASE_SEC + 1805) * 1000,
        durationSeconds: 5.1,
        filesRead: [],
        filesWritten: [],
        stream: [{ at: (BASE_SEC + 1802) * 1000, kind: "tool", text: 'read_file("schema.sql")' }],
      },
    ];

    const view = buildTraceSessionView({
      sessionId: "sess-trace-1",
      rawMessages: makeRawConversation(),
      chatMessages: [
        {
          id: "stored-102",
          role: "assistant",
          createdAt: (BASE_SEC + 2) * 1000,
          tools: [
            {
              tool_id: "call_bash_1",
              name: "bash",
              status: "done",
              startedAt: (BASE_SEC + 2) * 1000,
              completedAt: (BASE_SEC + 5) * 1000, // coarse 3.0s stored timestamp
            },
          ],
        },
      ],
      subagents: skewedSubagents,
    });

    // Exact duration_s (2412ms) from tool output must NOT be overridden by coarse chatMessages timing (3000ms)
    expect(view.spans.find((sp) => sp.spanId === "span-tool-103")?.durationMs).toBe(2412);
    // Skewed subagent must anchor inside turn window so waterfall total stays realistic (~14-15s, not 1800s!)
    const layout = computeWaterfallLayout(view, "duration", true);
    expect(layout.totalMs).toBeLessThan(30_000);
  });

  it("gracefully estimates historical offline durations when ms timing is missing and supports equal-step call mode", () => {
    const coarseRows: SessionMessage[] = [
      { id: 1, session_id: "offline-1", role: "user", content: "检查目录结构", timestamp: BASE_SEC },
      {
        id: 2,
        session_id: "offline-1",
        role: "assistant",
        content: "",
        tool_calls: [{ id: "c1", function: { name: "list_dir", arguments: '{"path":"."}' } }],
        timestamp: BASE_SEC,
      },
      { id: 3, session_id: "offline-1", role: "tool", tool_name: "list_dir", tool_call_id: "c1", content: "src/\npackage.json", timestamp: BASE_SEC },
      { id: 4, session_id: "offline-1", role: "assistant", content: "目录检查完成。", timestamp: BASE_SEC },
    ];

    const view = buildTraceSessionView({
      sessionId: "offline-1",
      rawMessages: coarseRows,
    });

    expect(view.kpi.timingEstimated).toBe(true);
    expect(view.kpi.totalDurationMs).toBeGreaterThan(0);
    const toolSpan = view.spans.find((sp) => sp.kind === "tool");
    expect(toolSpan?.timingEstimated).toBe(true);
    expect(toolSpan?.durationMs).toBeGreaterThan(0);

    const callLayout = computeWaterfallLayout(view, "call", false);
    expect(callLayout.lanes.map((l) => l.id)).toEqual(["input", "model", "tool"]);
    expect(callLayout.bars).toHaveLength(view.spans.length);
    expect(callLayout.bars[0]!.widthPct).toBeCloseTo(callLayout.bars[1]!.widthPct, 1);

    const wideLayout = computeWaterfallLayout(view, "duration", true);
    expect(wideLayout.lanes.map((l) => l.id)).toEqual(["input", "model", "tool", "subagent"]);
  });

  it("upgrades tool durations with exact live runtimeMessages ms timing when available", () => {
    const runtimeMessages: HermesUIMessage[] = [
      {
        id: "rt-a1",
        sessionId: "sess-trace-1",
        role: "assistant",
        createdAt: BASE_SEC * 1000,
        status: "complete",
        parts: [
          {
            type: "tool",
            toolCallId: "call_delegate_1",
            name: "delegate_task",
            state: "done",
            startedAt: BASE_SEC * 1000 + 7000,
            completedAt: BASE_SEC * 1000 + 12345,
          },
        ],
      },
    ];

    const view = buildTraceSessionView({
      sessionId: "sess-trace-1",
      rawMessages: makeRawConversation(),
      runtimeMessages,
      isLiveSession: true,
    });

    const delegateSpan = view.spans.find((sp) => sp.toolCallId === "call_delegate_1");
    expect(delegateSpan?.durationMs).toBe(5345);
    expect(delegateSpan?.timingEstimated).toBe(false);
  });

  it("exports valid OTLP/JSON and Langfuse JSON bundles and supports filtering + single-message fetch", async () => {
    const view = buildTraceSessionView({
      sessionId: "sess-trace-1",
      rawMessages: makeRawConversation(),
      contextInventory: SAMPLE_INVENTORY,
    });

    const otlp = exportTraceToOtlpJson(view);
    const otlpSpans = otlp.resourceSpans[0]!.scopeSpans[0]!.spans;
    expect(otlpSpans).toHaveLength(view.spans.length);
    for (const sp of otlpSpans) {
      expect(sp.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(sp.spanId).toMatch(/^[0-9a-f]{16}$/);
    }
    const bashOtlp = otlpSpans.find((sp) => sp.name === "bash");
    expect(bashOtlp?.parentSpanId).toMatch(/^[0-9a-f]{16}$/);
    expect(bashOtlp?.attributes.some((a) => a.key === "gen_ai.tool.name" && a.value.stringValue === "bash")).toBe(true);

    const langfuse = exportTraceToLangfuseJson(view);
    expect(langfuse.schema).toBe("hermes.trace.v1");
    expect(langfuse.traces).toHaveLength(1);
    expect(langfuse.observations.some((o) => o.type === "TOOL" && o.name === "bash")).toBe(true);
    expect(langfuse.observations.some((o) => o.type === "GENERATION")).toBe(true);
    expect(langfuse.observations.some((o) => o.type === "EVENT")).toBe(true);

    const spanJson = JSON.parse(formatSpanJson(view.spans.find((sp) => sp.toolName === "bash")!));
    expect(spanJson.langfuseType).toBe("TOOL");
    expect(spanJson.otelOperation).toBe("execute_tool");

    expect(filterTraceSpans(view.spans, "tool", "analyze")).toHaveLength(1);
    expect(filterTraceSpans(view.spans, "model", "")).toHaveLength(3);

    vi.mocked(fetchJSON).mockResolvedValueOnce({
      session_id: "sess-trace-1",
      profile: "work",
      message: {
        id: 103,
        session_id: "sess-trace-1",
        role: "tool",
        content: "FULL UNTRUNCATED LOG LINE 1\nFULL UNTRUNCATED LOG LINE 2",
        timestamp: BASE_SEC + 5,
      },
    });
    const full = await fetchSessionMessageFull("sess-trace-1", 103, "work");
    expect(vi.mocked(fetchJSON)).toHaveBeenCalledWith(
      "/api/sessions/sess-trace-1/messages/103?inline_images=false&profile=work",
      { signal: undefined },
      expect.anything(),
    );
    expect(full.content).toContain("FULL UNTRUNCATED LOG LINE 2");
  });

  it("folds >5s idle gaps in multi-hour high-density sessions and supports local single-turn focus", () => {
    const rawMessages: SessionMessage[] = [];
    // Construct a 5-turn, >1 hour (4,200s wall-clock) session with 155+ spans:
    // Turn gaps: 45m (2700s), 10m (600s), 8m (480s), 7m (420s).
    const turnStarts = [0, 2740, 3380, 3900, 4360];
    let msgId = 1000;
    for (let t = 0; t < turnStarts.length; t += 1) {
      let cur = BASE_SEC + turnStarts[t]!;
      rawMessages.push({
        id: msgId++,
        session_id: "sess-long-1",
        role: "user",
        content: `第 ${t + 1} 轮任务：核查模块与性能指标`,
        timestamp: cur,
      });
      // 15 assistant->tool pairs per turn => 5 * (1 user + 30 gen/tool + 1 final) = 160 spans
      for (let step = 0; step < 15; step += 1) {
        const callId = `call_t${t + 1}_s${step + 1}`;
        cur += 1;
        rawMessages.push({
          id: msgId++,
          session_id: "sess-long-1",
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: callId,
              type: "function",
              function: { name: "read_file", arguments: JSON.stringify({ path: `src/mod_${t}_${step}.ts` }) },
            },
          ],
          finish_reason: "tool_calls",
          timestamp: cur,
        });
        cur += 1;
        rawMessages.push({
          id: msgId++,
          session_id: "sess-long-1",
          role: "tool",
          tool_name: "read_file",
          tool_call_id: callId,
          content: JSON.stringify({ duration_s: 0.45, output: `ok ${step}` }),
          timestamp: cur,
        });
      }
      cur += 1;
      rawMessages.push({
        id: msgId++,
        session_id: "sess-long-1",
        role: "assistant",
        content: `第 ${t + 1} 轮分析完成。`,
        finish_reason: "stop",
        timestamp: cur,
      });
    }

    const view = buildTraceSessionView({
      sessionId: "sess-long-1",
      rawMessages,
    });
    expect(view.turns).toHaveLength(5);
    expect(view.spans.length).toBeGreaterThanOrEqual(155);

    const layout = computeWaterfallLayout(view, "duration", true);
    expect(layout.breaks?.length).toBeGreaterThanOrEqual(4);
    expect(layout.foldedIdleMs).toBeGreaterThanOrEqual(3_600_000);
    // Compressed active duration stays in minutes, never raw 4300+s wall clock
    expect(layout.totalMs).toBeLessThan(300_000);
    // High-density bars use compact width rather than 2.4% overlapping blobs
    const toolBars = layout.bars.filter((b) => b.visualLane === "tool");
    expect(toolBars.length).toBe(75);
    const avgToolWidth = toolBars.reduce((acc, b) => acc + b.widthPct, 0) / toolBars.length;
    expect(avgToolWidth).toBeLessThan(1.5);
    // Bars spread across the track (not squashed into the rightmost 10%)
    expect(Math.min(...toolBars.map((b) => b.leftPct))).toBeLessThan(15);
    expect(Math.max(...toolBars.map((b) => b.leftPct + b.widthPct))).toBeGreaterThan(85);

    // Local single-turn focus isolates only Turn 3 with zero folded breaks
    const turn3Layout = computeWaterfallLayout(view, "duration", true, undefined, 3);
    expect(turn3Layout.focusedTurn).toBe(3);
    expect(turn3Layout.breaks).toHaveLength(0);
    expect(turn3Layout.bars.length).toBe(view.turns[2]!.stepCount);
    expect(turn3Layout.bars.every((b) => view.spanById[b.spanId]?.turnIndex === 3)).toBe(true);
  });

  it("mounts dsh and gemini CLI delegation spans with display labels and failure details", () => {
    const view = buildTraceSessionView({
      sessionId: "sess-trace-1",
      rawMessages: makeRawConversation(),
      cliDelegations: [
        {
          id: "cli-dsh-1",
          agent: "dsh",
          origin: "events",
          execution: "foreground",
          status: "completed",
          mode: "headless",
          promptExcerpt: "为解析器补齐回归测试",
          startedAt: (BASE_SEC + 3) * 1000,
          completedAt: (BASE_SEC + 6) * 1000,
          outputTail: "all green",
          timeline: [],
          result: { model: "deepseek-v4-pro", totalTokens: 640 },
        },
        {
          id: "cli-gem-1",
          agent: "gemini",
          origin: "fallback",
          execution: "foreground",
          status: "failed",
          mode: "print",
          promptExcerpt: "检查鉴权中间件",
          startedAt: (BASE_SEC + 8) * 1000,
          completedAt: (BASE_SEC + 9) * 1000,
          outputTail: "",
          timeline: [],
          errorText: "pty requires background=true in headless mode",
        },
      ],
    });

    const dshSpan = view.spans.find((sp) => sp.spanId === "span-cli-cli-dsh-1");
    const gemSpan = view.spans.find((sp) => sp.spanId === "span-cli-cli-gem-1");
    expect(dshSpan).toMatchObject({
      kind: "subagent",
      status: "ok",
      name: "DeepSeek Harness: 为解析器补齐回归测试",
      model: "deepseek-v4-pro",
      tokensTotal: 640,
    });
    expect(gemSpan).toMatchObject({
      kind: "subagent",
      status: "error",
      name: "Gemini CLI: 检查鉴权中间件",
      toolError: "pty requires background=true in headless mode",
      subagentSummary: "pty requires background=true in headless mode",
    });
  });
});
