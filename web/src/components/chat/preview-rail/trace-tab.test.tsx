// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextInventoryResult, SessionMessage } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";
import type { UiTurnStats } from "@/lib/ui-store";
import type { SubagentProgress } from "@/stores/subagents";
import type { ChatMessage } from "../chat-types";
import { MessageTimeline } from "../message-timeline";
import { PreviewRail } from "./preview-rail";
import { TraceTab } from "./trace-tab";
import { TraceChatContext, type TraceFocusRequest } from "./trace-context";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn(),
  };
});

vi.mock("@/lib/context-inventory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/context-inventory")>();
  return {
    ...actual,
    fetchContextInventory: vi.fn(),
    fetchContextItemText: vi.fn(),
  };
});

import { fetchContextInventory, fetchContextItemText } from "@/lib/context-inventory";
import { fetchJSON } from "@/lib/transport";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const BASE_SEC = 1_798_382_000;

const RAW_MESSAGES: SessionMessage[] = [
  {
    id: 11,
    session_id: "sess-ui-1",
    role: "user",
    content: "排查生产构建包体积与慢查询",
    timestamp: BASE_SEC,
  },
  {
    id: 12,
    session_id: "sess-ui-1",
    role: "assistant",
    content: "先运行生产构建分析主 chunk 分布。",
    reasoning_content: "检查 vite.config.ts 与 dist 产物分布。",
    tool_calls: [
      {
        id: "call_bash_9f2a",
        type: "function",
        function: {
          name: "bash",
          arguments: JSON.stringify({ command: "pnpm run build -- --mode analyze", timeout_ms: 60000 }),
        },
      },
    ],
    finish_reason: "tool_calls",
    timestamp: BASE_SEC + 2,
  },
  {
    id: 13,
    session_id: "sess-ui-1",
    role: "tool",
    tool_name: "bash",
    tool_call_id: "call_bash_9f2a",
    content: "vite v6.2.0 building...\ndist/assets/index-8a3f.js 1,428.42 kB\n[完整输出已落盘: ~/.hermes/outputs/call_bash_9f2a.log]",
    timestamp: BASE_SEC + 5,
  },
  {
    id: 14,
    session_id: "sess-ui-1",
    role: "assistant",
    content: "已完成构建分析，主包偏大。",
    finish_reason: "stop",
    timestamp: BASE_SEC + 8,
  },
];

const CHAT_MESSAGES: ChatMessage[] = [
  { id: "stored-11", rowId: 11, role: "user", createdAt: BASE_SEC * 1000, text: "排查生产构建包体积与慢查询" },
  {
    id: "stored-14",
    rowId: 14,
    role: "assistant",
    createdAt: (BASE_SEC + 8) * 1000,
    status: "complete",
    text: "已完成构建分析，主包偏大。",
    stats: {
      model: "claude-sonnet",
      ttftMs: 418,
      durationMs: 8000,
      tokensInput: 148200,
      tokensOutput: 3800,
      tokensTotal: 152000,
      cacheRead: 130400,
      cacheWrite: 4100,
      apiCalls: 2,
      finishReason: "stop",
    },
  },
];

const TURN_STATS: UiTurnStats[] = [
  {
    id: "ts-1",
    sessionId: "sess-ui-1",
    turnIndex: 1,
    model: "claude-sonnet",
    ttftMs: 418,
    durationMs: 8000,
    tokensInput: 148200,
    tokensOutput: 3800,
    tokensTotal: 152000,
    cacheRead: 130400,
    cacheWrite: 4100,
    costUsd: 0.041,
  },
];

const SUBAGENTS: SubagentProgress[] = [
  {
    id: "sub-sql-audit",
    parentId: null,
    goal: "sql-audit 扫描慢查询与索引",
    model: "claude-sonnet",
    status: "completed",
    taskCount: 1,
    taskIndex: 0,
    startedAt: (BASE_SEC + 3) * 1000,
    updatedAt: (BASE_SEC + 7) * 1000,
    durationSeconds: 4.0,
    toolCount: 2,
    filesRead: ["server/db/schema.sql"],
    filesWritten: [],
    summary: "orders.ts 缺少联合索引",
    stream: [{ at: (BASE_SEC + 4) * 1000, kind: "tool", text: 'read_file("server/db/schema.sql")' }],
  },
];

const MOCK_INVENTORY: ContextInventoryResult = {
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
  ],
  deferred: [],
  estimated_total: 4200,
  context_max: 200000,
  context_percent: 2.1,
  context_used: 4200,
  context_estimated: false,
  model: "claude-sonnet",
};

function IntegratedTraceHarness({ initialPanel = "logs" }: { initialPanel?: "logs" | "files" | "subagents" | null }) {
  const [panel, setPanel] = useState<"logs" | "files" | "subagents" | null>(initialPanel);
  const [focusRequest, setFocusRequest] = useState<TraceFocusRequest | null>(null);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ConfirmProvider>
          <TraceChatContext.Provider
            value={{
              openTraceForMessage: ({ messageId, turnIndex }) => {
                setFocusRequest((prev) => ({ messageId, turnIndex, nonce: (prev?.nonce ?? 0) + 1 }));
                setPanel("logs");
              },
            }}
          >
            <MessageTimeline messages={CHAT_MESSAGES} />
          </TraceChatContext.Provider>
          {panel ? (
            <PreviewRail
              sessionId="sess-ui-1"
              workspaceRoot=""
              active={panel}
              onSelect={(next) => setPanel(next as "logs" | "files" | "subagents")}
              onClose={() => setPanel(null)}
              traceTab={{
                sessionId: "sess-ui-1",
                gatewaySessionId: "gw-ui-1",
                rawMessages: RAW_MESSAGES,
                chatMessages: CHAT_MESSAGES,
                turnStats: TURN_STATS,
                subagents: SUBAGENTS,
                contextInspector: {
                  key: "default:sess-ui-1",
                  resolveSession: async () => "gw-ui-1",
                },
                focusRequest,
              }}
              subagentTab={{
                gatewaySessionId: "gw-ui-1",
                subagents: SUBAGENTS,
                cliDelegations: [],
                activeCount: 0,
              }}
            />
          ) : null}
        </ConfirmProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("TraceTab & PreviewRail Phase 1 integration", () => {
  it("syncs waterfall clicks, list rows, 5-tab inspector, lazy Schema, and lazy untruncated tool output", async () => {
    vi.mocked(fetchContextInventory).mockResolvedValue({
      status: "ready",
      detailed: true,
      sessionId: "gw-ui-1",
      data: MOCK_INVENTORY,
    });
    vi.mocked(fetchContextItemText).mockResolvedValue({
      text: JSON.stringify(
        {
          name: "bash",
          description: "Execute a shell command in workspace cwd.",
          parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
        },
        null,
        2,
      ),
      masked: false,
    });
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.includes("/messages/13")) {
        return {
          session_id: "sess-ui-1",
          message: {
            id: 13,
            session_id: "sess-ui-1",
            role: "tool",
            content: "UNTRUNCATED FULL OUTPUT LINE 1\nUNTRUNCATED FULL OUTPUT LINE 48",
            timestamp: BASE_SEC + 5,
          },
        };
      }
      return { lines: ["2026-12-27 INFO gateway listening on 9120"] };
    });

    render(<IntegratedTraceHarness initialPanel="logs" />);

    // Tab label upgraded to 轨迹 (replaces 日志 slot), 查找 is icon-only, redundant × close removed
    expect(screen.getByRole("tab", { name: "轨迹" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "查找" }).getAttribute("data-icon-only")).toBe("true");
    expect(screen.queryByRole("button", { name: "关闭预览面板" })).toBeNull();
    expect(screen.getByTestId("preview-rail-trace-tab")).toBeTruthy();

    // Default selects first tool span (bash) and renders its 5 tabs
    expect(screen.getByTestId("trace-inspector-tab-overview")).toBeTruthy();
    expect(screen.getByTestId("trace-inspector-tab-args")).toBeTruthy();
    expect(screen.getByTestId("trace-inspector-tab-result")).toBeTruthy();
    expect(screen.getByTestId("trace-inspector-tab-schema")).toBeTruthy();
    expect(screen.getByTestId("trace-inspector-tab-timing")).toBeTruthy();

    // Switch to Schema tab -> lazy loads real JSON Schema via context_inventory("tool:bash")
    fireEvent.click(screen.getByTestId("trace-inspector-tab-schema"));
    await waitFor(() => {
      expect(screen.getByTestId("trace-tool-schema-pane").textContent).toContain("Execute a shell command");
    });

    // Switch to Result tab -> click "加载无截断完整结果" -> fetches GET /api/sessions/{id}/messages/13
    fireEvent.click(screen.getByTestId("trace-inspector-tab-result"));
    fireEvent.click(screen.getByTestId("trace-load-full-result"));
    await waitFor(() => {
      expect(screen.getByTestId("trace-tool-result-pre").textContent).toContain("UNTRUNCATED FULL OUTPUT LINE 48");
    });

    // Click parent breadcrumb from overview -> switches to parent generation span (5 generation tabs)
    fireEvent.click(screen.getByTestId("trace-inspector-tab-overview"));
    fireEvent.click(screen.getByTestId("trace-parent-crumb"));
    expect(screen.getByTestId("trace-inspector-tab-tokens").textContent).toBe("Token/缓存");

    // Click waterfall bar for bash tool -> re-selects bash tool span
    const bashBar = screen
      .getByTestId("trace-waterfall")
      .querySelector<HTMLButtonElement>('button[data-span-id="span-tool-13"]');
    expect(bashBar).toBeTruthy();
    fireEvent.click(bashBar!);
    expect(bashBar!.getAttribute("data-selected")).toBe("true");
    expect(screen.getByTestId("trace-inspector-tab-schema")).toBeTruthy();
  });

  it("toggles wide mode (4-lane waterfall) and seamlessly switches to 进程日志 subview", async () => {
    vi.mocked(fetchContextInventory).mockResolvedValue({ status: "empty" });
    vi.mocked(fetchJSON).mockResolvedValue({
      lines: ["2026-12-27 INFO daemon heartbeat ok"],
    });

    render(<IntegratedTraceHarness initialPanel="logs" />);

    // Narrow mode starts with 3 lanes (no separate subagent lane)
    expect(screen.getByTestId("trace-lane-input")).toBeTruthy();
    expect(screen.getByTestId("trace-lane-model")).toBeTruthy();
    expect(screen.getByTestId("trace-lane-tool")).toBeTruthy();
    expect(screen.queryByTestId("trace-lane-subagent")).toBeNull();

    // Expand to wide mode -> 4th subagent lane appears + button label switches to 收起宽屏
    const wideToggle = screen.getByTestId("preview-rail-wide-toggle");
    fireEvent.click(wideToggle);
    expect(wideToggle.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("trace-lane-subagent")).toBeTruthy();

    // Switch to 进程日志 subview -> renders LogsTab seamlessly
    fireEvent.click(screen.getByTestId("trace-subview-logs"));
    await waitFor(() => {
      expect(screen.getByTestId("trace-process-logs-pane")).toBeTruthy();
      expect(screen.getByText(/daemon heartbeat ok/)).toBeTruthy();
    });

    // Switch back to 会话轨迹
    fireEvent.click(screen.getByTestId("trace-subview-trace"));
    expect(screen.getByTestId("trace-waterfall")).toBeTruthy();
  });

  it("opens right Trace tab and focuses the turn when clicking 查看本轮轨迹 → inside ⓘ stats popover", async () => {
    vi.mocked(fetchContextInventory).mockResolvedValue({ status: "empty" });

    render(<IntegratedTraceHarness initialPanel={null} />);
    expect(screen.queryByTestId("preview-rail-trace-tab")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "查看详细统计" }));
    const openTraceBtn = screen.getByTestId("message-stats-open-trace");
    expect(openTraceBtn.textContent).toContain("查看本轮轨迹");

    fireEvent.click(openTraceBtn);
    await waitFor(() => {
      expect(screen.getByTestId("preview-rail-trace-tab")).toBeTruthy();
      expect(screen.getByTestId("trace-inspector")).toBeTruthy();
    });
    // Popover closed and generation span for stored-14 focused
    expect(screen.queryByRole("dialog", { name: "回复详细统计" })).toBeNull();
    expect(screen.getByTestId("trace-inspector-tab-tokens")).toBeTruthy();
  });

  it("filters spans by role pill and search query, switches to subagent console, and exports OTLP JSON", async () => {
    vi.mocked(fetchContextInventory).mockResolvedValue({ status: "empty" });
    const createObjectURL = vi.fn(() => "blob:mock-trace");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, configurable: true });

    render(<IntegratedTraceHarness initialPanel="logs" />);

    // Filter to tool spans only
    fireEvent.click(screen.getByTestId("trace-filter-tool"));
    expect(screen.getByTestId("trace-filter-tool").getAttribute("aria-pressed")).toBe("true");
    const toolRows = screen.getByTestId("trace-list-pane").querySelectorAll('button[data-span-id]');
    expect(toolRows.length).toBeGreaterThanOrEqual(1);
    for (const row of toolRows) {
      expect(row.getAttribute("data-kind")).toBe("tool");
    }

    // Search query narrows down to bash
    fireEvent.change(screen.getByTestId("trace-search-input"), { target: { value: "analyze" } });
    expect(screen.getByTestId("trace-list-pane").querySelectorAll('button[data-span-id]')).toHaveLength(1);

    // Clear search and filter to subagent, click subagent row, and jump to Subagent console tab
    fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    fireEvent.click(screen.getByTestId("trace-filter-subagent"));
    const subRow = screen
      .getByTestId("trace-list-pane")
      .querySelector<HTMLButtonElement>('button[data-kind="subagent"]');
    expect(subRow).toBeTruthy();
    fireEvent.click(subRow!);
    expect(screen.getByTestId("trace-inspector-tab-subtrace")).toBeTruthy();

    // Export OTLP / JSON button triggers blob download
    fireEvent.click(screen.getByTestId("trace-export-btn"));
    await waitFor(() => {
      expect(createObjectURL).toHaveBeenCalledTimes(1);
    });

    // Click 前往子 Agent 控制台 switches PreviewRail active tab to subagents
    fireEvent.click(screen.getByTestId("trace-goto-subagent-console"));
    expect(screen.getByTestId("preview-rail-subagents-tab")).toBeTruthy();
  });

  it("shows folded-gap indicator, toggles single-turn focus, and exposes full title tooltip on long subagent crumb", async () => {
    vi.mocked(fetchContextInventory).mockResolvedValue({ status: "empty" });
    const LONG_SUBAGENT_GOAL =
      "对应用后端核心层的状态同步、并发锁与连接生命周期做全量只读代码审查并汇总高风险问题与验证建议清单";

    const multiTurnRaw: SessionMessage[] = [
      { id: 201, session_id: "sess-multi", role: "user", content: "第一轮启动审查", timestamp: BASE_SEC },
      {
        id: 202,
        session_id: "sess-multi",
        role: "assistant",
        content: "委派子代理执行代码审查。",
        tool_calls: [
          {
            id: "call_del_long",
            type: "function",
            function: { name: "delegate_task", arguments: JSON.stringify({ goal: LONG_SUBAGENT_GOAL }) },
          },
        ],
        finish_reason: "tool_calls",
        timestamp: BASE_SEC + 2,
      },
      {
        id: 203,
        session_id: "sess-multi",
        role: "tool",
        tool_name: "delegate_task",
        tool_call_id: "call_del_long",
        content: JSON.stringify({ duration_s: 6.2, summary: "审查完成" }),
        timestamp: BASE_SEC + 9,
      },
      {
        id: 204,
        session_id: "sess-multi",
        role: "assistant",
        content: "第一轮结论已汇总。",
        finish_reason: "stop",
        timestamp: BASE_SEC + 11,
      },
      // 45-minute human idle gap before Turn 2
      { id: 205, session_id: "sess-multi", role: "user", content: "第二轮复核修复补丁", timestamp: BASE_SEC + 2711 },
      {
        id: 206,
        session_id: "sess-multi",
        role: "assistant",
        content: "检查补丁 diff。",
        tool_calls: [
          { id: "call_diff_2", type: "function", function: { name: "bash", arguments: '{"command":"git diff"}' } },
        ],
        finish_reason: "tool_calls",
        timestamp: BASE_SEC + 2713,
      },
      {
        id: 207,
        session_id: "sess-multi",
        role: "tool",
        tool_name: "bash",
        tool_call_id: "call_diff_2",
        content: JSON.stringify({ duration_s: 1.1, output: "diff clean" }),
        timestamp: BASE_SEC + 2715,
      },
      {
        id: 208,
        session_id: "sess-multi",
        role: "assistant",
        content: "第二轮复核通过。",
        finish_reason: "stop",
        timestamp: BASE_SEC + 2718,
      },
    ];

    const longSubagents: SubagentProgress[] = [
      {
        id: "sub-long-review",
        parentId: null,
        goal: LONG_SUBAGENT_GOAL,
        model: "claude-sonnet",
        status: "completed",
        taskCount: 1,
        taskIndex: 0,
        startedAt: (BASE_SEC + 3) * 1000,
        updatedAt: (BASE_SEC + 9) * 1000,
        durationSeconds: 6.2,
        toolCount: 1,
        filesRead: ["src/core/state.rs"],
        filesWritten: [],
        summary: "已检查 12 个核心模块",
        stream: [{ at: (BASE_SEC + 5) * 1000, kind: "tool", text: 'search_files("Arc<Mutex in src/")' }],
      },
    ];

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConfirmProvider>
            <PreviewRail
              sessionId="sess-multi"
              workspaceRoot=""
              active="logs"
              onSelect={() => {}}
              onClose={() => {}}
              traceTab={{
                sessionId: "sess-multi",
                rawMessages: multiTurnRaw,
                subagents: longSubagents,
              }}
            />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Folded idle gap badge + multi-turn scope switch visible
    expect(screen.getByTestId("trace-folded-gaps-badge").textContent).toContain("已折叠 1 处空闲");
    expect(screen.getByTestId("trace-scope-all").getAttribute("aria-pressed")).toBe("true");

    // Focus Turn 2 from turn header button -> waterfall scopes to Turn 2 and hides folded inter-turn gap
    fireEvent.click(screen.getByTestId("trace-focus-turn-2"));
    expect(screen.getByTestId("trace-scope-current").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("trace-folded-gaps-badge")).toBeNull();
    const scopedBars = screen.getByTestId("trace-waterfall").querySelectorAll("button[data-span-id]");
    expect(scopedBars.length).toBe(4);

    // Restore all turns
    fireEvent.click(screen.getByTestId("trace-scope-all"));
    expect(screen.getByTestId("trace-folded-gaps-badge")).toBeTruthy();

    // Select child tool span under the long Chinese subagent and check breadcrumb tooltip & metadata grid
    const subToolRow = screen
      .getByTestId("trace-list-pane")
      .querySelector<HTMLButtonElement>('button[data-span-id="span-subagent-sub-long-review-step-0"]');
    expect(subToolRow).toBeTruthy();
    fireEvent.click(subToolRow!);

    const crumb = screen.getByTestId("trace-parent-crumb");
    expect(crumb.getAttribute("title")).toContain("对应用后端核心层的状态同步");
    expect(screen.getByTestId("trace-inspector-meta")).toBeTruthy();
  });

  it("H307-6: invokes saveArtifactExport on Trace export click, handles cancel quietly, and surfaces write errors visibly", async () => {
    vi.mocked(fetchContextInventory).mockResolvedValue({ status: "empty" });
    const saveArtifactExport = vi
      .fn()
      .mockResolvedValueOnce("/tmp/hermes-trace-sess-export.json")
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("磁盘空间不足"));
    window.hermesDesktop = { saveArtifactExport } as unknown as Window["hermesDesktop"];

    try {
      const rawMessages: SessionMessage[] = [
        { id: 1, session_id: "sess-export", role: "user", content: "测试导出", timestamp: BASE_SEC },
        { id: 2, session_id: "sess-export", role: "assistant", content: "完成", timestamp: BASE_SEC + 2 },
      ];

      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <TraceTab
            sessionId="sess-export"
            rawMessages={rawMessages}
            isWide
          />
        </QueryClientProvider>,
      );

      // 1) Native save succeeds
      fireEvent.click(screen.getByTestId("trace-export-btn"));
      await waitFor(() => expect(saveArtifactExport).toHaveBeenCalledTimes(1));
      expect(saveArtifactExport.mock.calls[0]?.[0]).toBe("hermes-trace-sess-export.json");
      expect(screen.queryByRole("alert")).toBeNull();

      // 2) User cancels save dialog -> quiet, no error alert
      fireEvent.click(screen.getByTestId("trace-export-btn"));
      await waitFor(() => expect(saveArtifactExport).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole("alert")).toBeNull();

      // 3) Native save rejects -> visible error alert, no unhandled rejection
      fireEvent.click(screen.getByTestId("trace-export-btn"));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("磁盘空间不足");
    } finally {
      delete window.hermesDesktop;
    }
  });
});
