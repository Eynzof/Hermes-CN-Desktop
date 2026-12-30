// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { subagentsBySessionAtom, type SubagentProgress } from "@/stores/subagents";
import type { ChatToolItem } from "./chat-types";
import { InlineDelegateCard } from "./inline-delegate-card";
import { SubagentChatContext } from "./subagent-panel";
import { TimelineSubagentSlotProvider } from "./timeline-subagent-slot";
import { ToolActivity } from "./tool-trace";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function makeTool(overrides: Partial<ChatToolItem> = {}): ChatToolItem {
  return {
    tool_id: overrides.tool_id ?? "tool-delegate-1",
    name: overrides.name ?? "delegate_task",
    status: overrides.status ?? "done",
    startedAt: overrides.startedAt ?? 100_000,
    completedAt: overrides.completedAt ?? 120_000,
    ...overrides,
  };
}

function makeSubagent(overrides: Partial<SubagentProgress> = {}): SubagentProgress {
  return {
    id: overrides.id ?? "sa-1",
    profile: overrides.profile ?? "default",
    parentId: null,
    goal: overrides.goal ?? "默认目标",
    model: overrides.model ?? "claude-sonnet-4.6",
    status: overrides.status ?? "running",
    taskCount: overrides.taskCount ?? 1,
    taskIndex: overrides.taskIndex ?? 0,
    taskIndexAuthoritative: overrides.taskIndexAuthoritative ?? true,
    startedAt: overrides.startedAt ?? 100_000,
    updatedAt: overrides.updatedAt ?? 110_000,
    filesRead: [],
    filesWritten: [],
    stream: [],
    ...overrides,
  };
}

describe("InlineDelegateCard (Layer 1)", () => {
  it("joins multi-child delegate_task with live store by subagent_id/delegation_id, sorts in triage order, folds completed rows, and opens Layer 3 drill-down on click", () => {
    const store = createStore();
    const onOpenSubagentDetail = vi.fn();
    const openSubagentPanel = vi.fn();

    const liveSubs: SubagentProgress[] = [
      makeSubagent({
        id: "sa-done-1",
        delegationId: "del-batch-1",
        taskCount: 4,
        taskIndex: 0,
        goal: "排查网关握手日志",
        model: "claude-haiku-4.5",
        status: "completed",
        durationSeconds: 26,
        summary: "建连仅 38ms",
      }),
      makeSubagent({
        id: "sa-done-2",
        delegationId: "del-batch-1",
        taskCount: 4,
        taskIndex: 1,
        goal: "统计缓存读写占比",
        model: "claude-haiku-4.5",
        status: "completed",
        durationSeconds: 19,
        summary: "预热预计省 58%",
      }),
      makeSubagent({
        id: "sa-run-1",
        delegationId: "del-batch-1",
        taskCount: 4,
        taskIndex: 2,
        goal: "分析桌面端启动链路",
        model: "claude-sonnet-4.6",
        status: "running",
        durationSeconds: 47,
        currentTool: "read_file",
        stream: [{ at: 105_000, kind: "tool", text: 'Read File("src/process/dashboard.rs")' }],
      }),
      makeSubagent({
        id: "sa-err-1",
        delegationId: "del-batch-1",
        taskCount: 4,
        taskIndex: 3,
        goal: "检查 CI 打包与公证耗时",
        model: "claude-haiku-4.5",
        status: "failed",
        durationSeconds: 94,
        summary: "codesign --verify 超时 90s",
      }),
    ];
    store.set(subagentsBySessionAtom, { "sess-1": liveSubs });

    const tool = makeTool({
      arguments: {
        tasks: [
          { goal: "排查网关握手日志" },
          { goal: "统计缓存读写占比" },
          { goal: "分析桌面端启动链路", mode: "fork" },
          { goal: "检查 CI 打包与公证耗时" },
        ],
      },
      summary: JSON.stringify({
        status: "dispatched",
        delegation_id: "del-batch-1",
        subagent_ids: ["sa-done-1", "sa-done-2", "sa-run-1", "sa-err-1"],
      }),
    });

    const { container } = render(
      <Provider store={store}>
        <SubagentChatContext.Provider
          value={{
            openSubagentPanel,
            openSubagentDetail: onOpenSubagentDetail,
            sessionId: "sess-1",
            ownerProfile: "default",
          }}
        >
          <InlineDelegateCard tool={tool} />
        </SubagentChatContext.Provider>
      </Provider>,
    );

    const card = screen.getByTestId("inline-delegate-card");
    expect(card.querySelector('svg[data-hermes-icon="chat-subsession"]')).not.toBeNull();
    expect(card.textContent).toContain("子会话委派（4）");
    expect(screen.getByTestId("inline-delegate-counts").textContent).toBe(
      "1 异常 · 1 运行中 · 2 已完成",
    );
    expect(card.textContent).toContain("含父前缀 Fork 共享缓存");

    // Triage ordering: failed first, running second; completed rows folded behind toggle.
    const visibleRows = screen.getAllByTestId("inline-delegate-row");
    expect(visibleRows.map((el) => el.getAttribute("data-subagent-id"))).toEqual([
      "sa-err-1",
      "sa-run-1",
    ]);
    expect(container.querySelector('[data-error="true"]')?.textContent).toContain(
      "codesign --verify 超时 90s",
    );
    expect(screen.queryByText("排查网关握手日志")).toBeNull();

    // Unfold completed rows.
    const foldBtn = screen.getByTestId("inline-delegate-completed-toggle");
    expect(foldBtn.textContent).toContain("展开已完成子任务（2）");
    fireEvent.click(foldBtn);
    expect(screen.getByText("排查网关握手日志")).toBeTruthy();
    expect(screen.getByText("统计缓存读写占比")).toBeTruthy();

    // Clicking a row opens Layer 3 drill-down directly (never forcing right sidebar open).
    fireEvent.click(visibleRows[0]!);
    expect(onOpenSubagentDetail).toHaveBeenCalledWith(
      "sa-err-1",
      expect.objectContaining({ id: "sa-err-1", status: "failed" }),
    );
    expect(openSubagentPanel).not.toHaveBeenCalled();
  });

  it("never mis-attributes another delegation that shares the exact same goal string, and isolates across profiles", () => {
    const store = createStore();
    store.set(subagentsBySessionAtom, {
      "sess-1": [
        makeSubagent({
          id: "sa-batch-2",
          profile: "default",
          delegationId: "del-2",
          goal: "检查配置读写",
          status: "running",
          startedAt: 200_000,
          stream: [{ at: 201_000, kind: "tool", text: 'Read File("batch-2-secret.ts")' }],
        }),
        makeSubagent({
          id: "sa-batch-1-other-profile",
          profile: "work",
          delegationId: "del-1",
          goal: "检查配置读写",
          status: "failed",
          summary: "work profile error must not leak into default",
          startedAt: 100_000,
        }),
      ],
    });

    // Historical Batch 1 has delegation_id "del-1" in default profile (no live default entry for del-1).
    const batch1Tool = makeTool({
      tool_id: "tool-batch-1",
      startedAt: 100_000,
      completedAt: 112_000,
      arguments: { tasks: [{ goal: "检查配置读写" }] },
      summary: JSON.stringify({
        delegation_id: "del-1",
        results: [
          {
            task_index: 0,
            subagent_id: "sa-batch-1",
            status: "completed",
            duration_seconds: 12,
            summary: "批次 1 自身的历史总结",
          },
        ],
      }),
    });

    const onOpenSubagentDetail = vi.fn();
    render(
      <Provider store={store}>
        <InlineDelegateCard
          tool={batch1Tool}
          sessionId="sess-1"
          ownerProfile="default"
          onOpenSubagentDetail={onOpenSubagentDetail}
        />
      </Provider>,
    );

    const row = screen.getByTestId("inline-delegate-row");
    expect(row.getAttribute("data-subagent-id")).toBe("sa-batch-1");
    expect(row.getAttribute("data-status")).toBe("completed");
    expect(row.textContent).toContain("批次 1 自身的历史总结");
    expect(row.textContent).not.toContain("batch-2-secret.ts");
    expect(row.textContent).not.toContain("work profile error");

    // Clicking historical row with known subagent_id opens drill-down with reconstructed fallback!
    fireEvent.click(row);
    expect(onOpenSubagentDetail).toHaveBeenCalledWith(
      "sa-batch-1",
      expect.objectContaining({
        id: "sa-batch-1",
        goal: "检查配置读写",
        status: "completed",
        summary: "批次 1 自身的历史总结",
      }),
    );
  });

  it("renders InlineDelegateCard inside ToolActivity for delegate_task while keeping non-delegate tools and control calls untouched", () => {
    const openSubagentDetail = vi.fn();
    const openSubagentPanel = vi.fn();

    render(
      <SubagentChatContext.Provider
        value={{ openSubagentPanel, openSubagentDetail, subagents: [] }}
      >
        <ToolActivity
          entries={[
            {
              kind: "tool",
              tool: makeTool({
                tool_id: "t-read",
                name: "read_file",
                arguments: { path: "src/app.ts" },
                summary: JSON.stringify({ content: "ok" }),
              }),
            },
            {
              kind: "tool",
              tool: makeTool({
                tool_id: "t-del",
                name: "delegate_task",
                arguments: { goal: "排查启动慢" },
                summary: JSON.stringify({
                  subagent_id: "sa-inline-1",
                  status: "completed",
                  summary: "已完成排查",
                }),
              }),
            },
            {
              kind: "tool",
              tool: makeTool({
                tool_id: "t-ctrl",
                name: "delegate_task",
                arguments: { action: "list" },
                summary: JSON.stringify({ subagents: [] }),
              }),
            },
          ]}
        />
      </SubagentChatContext.Provider>,
    );

    // InlineDelegateCard renders directly without needing to click "查看子 Agent".
    expect(screen.getByTestId("inline-delegate-card")).toBeTruthy();
    expect(screen.getByText("排查启动慢")).toBeTruthy();
    expect(screen.getByText("已完成排查")).toBeTruthy();

    // Non-delegate read_file tool keeps its normal collapsed ToolActivity summary untouched.
    expect(screen.getByRole("button", { name: /读取了文件/ })).toBeTruthy();
  });

  it("P0-1: treats historical background dispatched rows as completed with no runaway timer once hydrated or past dispatch window", () => {
    vi.useFakeTimers();
    const now = 1_700_000_000_000;
    vi.setSystemTime(now);

    const historicalTool = makeTool({
      tool_id: "tool-hist-bg",
      status: "done",
      startedAt: now - 3_600_000, // 1 hour ago
      completedAt: now - 3_599_500,
      arguments: { tasks: [{ goal: "离线历史后台任务" }] },
      summary: JSON.stringify({
        status: "dispatched",
        mode: "background",
        delegation_id: "del-hist-1",
        subagent_ids: ["sa-hist-1"],
        goals: ["离线历史后台任务"],
      }),
    });

    const { container } = render(
      <InlineDelegateCard
        tool={historicalTool}
        liveSubagents={[]}
        ownerProfile="default"
        hydrated
        onOpenSubagentDetail={vi.fn()}
      />,
    );

    const row = screen.getByTestId("inline-delegate-row");
    expect(row.getAttribute("data-status")).toBe("completed");
    expect(screen.getByTestId("inline-delegate-counts").textContent).toBe("1 已完成");
    // Must NEVER display a 1-hour runaway elapsed clock (`now - tool.startedAt`).
    expect(container.textContent).not.toContain("60m");
    expect(container.textContent).not.toContain("1h");

    // Freshly dispatched background call stays provisionally running ONLY before hydration settles.
    cleanup();
    const freshTool = makeTool({
      tool_id: "tool-fresh-bg",
      status: "done",
      startedAt: now - 4_000,
      completedAt: now - 3_500,
      arguments: { tasks: [{ goal: "刚派发的后台任务" }] },
      summary: JSON.stringify({
        status: "dispatched",
        mode: "background",
        delegation_id: "del-fresh-1",
        subagent_ids: ["sa-fresh-1"],
      }),
    });
    const { rerender } = render(
      <InlineDelegateCard
        tool={freshTool}
        liveSubagents={[]}
        ownerProfile="default"
        hydrated={false}
        onOpenSubagentDetail={vi.fn()}
      />,
    );
    expect(screen.getByTestId("inline-delegate-row").getAttribute("data-status")).toBe("running");

    rerender(
      <InlineDelegateCard
        tool={freshTool}
        liveSubagents={[]}
        ownerProfile="default"
        hydrated
        onOpenSubagentDetail={vi.fn()}
      />,
    );
    expect(screen.getByTestId("inline-delegate-row").getAttribute("data-status")).toBe("completed");
  });

  it("P0-2: prevents delegate_task(action:'continue') from cross-joining stale terminal state or corrupting earlier batch cards", () => {
    const earlierFinishedLive = makeSubagent({
      id: "sa-reused",
      delegationId: "del-1",
      goal: "首轮排查",
      status: "completed",
      startedAt: 100_000,
      durationSeconds: 18,
      summary: "首轮已完成",
    });
    const activeContinueLive = makeSubagent({
      id: "sa-reused",
      delegationId: "del-2",
      goal: "首轮排查",
      status: "running",
      startedAt: 200_000,
      durationSeconds: 5,
      stream: [{ at: 201_000, kind: "tool", text: 'Read File("second-run.ts")' }],
    });

    // 1. Running continue tool call (before new delegation_id returns) must NOT join the
    //    earlier terminal live entry and must preserve args.message as the displayed goal.
    const runningContinueTool = makeTool({
      tool_id: "tool-cont-run",
      status: "running",
      startedAt: 200_000,
      completedAt: undefined,
      arguments: {
        action: "continue",
        subagent_id: "sa-reused",
        message: "继续补齐回归测试",
      },
    });
    render(
      <InlineDelegateCard
        tool={runningContinueTool}
        liveSubagents={[earlierFinishedLive]}
        ownerProfile="default"
        hydrated
        onOpenSubagentDetail={vi.fn()}
      />,
    );
    const continueRow = screen.getByTestId("inline-delegate-row");
    expect(continueRow.getAttribute("data-status")).toBe("running");
    expect(continueRow.textContent).toContain("继续补齐回归测试");
    expect(continueRow.textContent).not.toContain("首轮已完成");

    // 2. Earlier completed batch card (delegation_id "del-1") must NOT be retroactively
    //    corrupted by the newer live continue entry (delegation_id "del-2") sharing sa-reused!
    cleanup();
    const earlierBatchTool = makeTool({
      tool_id: "tool-batch-old",
      status: "done",
      startedAt: 100_000,
      completedAt: 118_000,
      arguments: { tasks: [{ goal: "首轮排查" }] },
      summary: JSON.stringify({
        delegation_id: "del-1",
        results: [
          {
            task_index: 0,
            subagent_id: "sa-reused",
            status: "completed",
            duration_seconds: 18,
            summary: "首轮独立结论",
          },
        ],
      }),
    });
    render(
      <InlineDelegateCard
        tool={earlierBatchTool}
        liveSubagents={[activeContinueLive]}
        ownerProfile="default"
        hydrated
        onOpenSubagentDetail={vi.fn()}
      />,
    );
    const oldRow = screen.getByTestId("inline-delegate-row");
    expect(oldRow.getAttribute("data-status")).toBe("completed");
    expect(oldRow.textContent).toContain("首轮独立结论");
    expect(oldRow.textContent).not.toContain("second-run.ts");

    // 3. R2 P2-3: Post-dispatch continue card (tool.status === "done") must ALSO avoid
    //    joining an older live entry lacking delegationId.
    cleanup();
    const olderNoDelegationLive = makeSubagent({
      id: "sa-reused",
      delegationId: undefined,
      goal: "旧跑次",
      status: "failed",
      startedAt: 100_000,
      summary: "旧跑次遗留错误不应串入新续聊卡",
    });
    const postDispatchContinueTool = makeTool({
      tool_id: "tool-cont-done",
      status: "done",
      startedAt: 200_000,
      completedAt: 200_200,
      arguments: {
        action: "continue",
        subagent_id: "sa-reused",
        message: "续聊已派发",
      },
      summary: JSON.stringify({
        status: "dispatched",
        mode: "background",
        subagent_ids: ["sa-reused"],
      }),
    });
    render(
      <InlineDelegateCard
        tool={postDispatchContinueTool}
        liveSubagents={[olderNoDelegationLive]}
        ownerProfile="default"
        hydrated
        onOpenSubagentDetail={vi.fn()}
      />,
    );
    const postRow = screen.getByTestId("inline-delegate-row");
    expect(postRow.getAttribute("data-status")).toBe("completed");
    expect(postRow.textContent).not.toContain("旧跑次遗留错误不应串入新续聊卡");
  });

  it("P1-3: aligns result.subagent_ids sequentially across non-refused task slots when result.refused is non-empty", () => {
    const tool = makeTool({
      tool_id: "tool-refused",
      status: "done",
      arguments: {
        tasks: [{ goal: "任务 0" }, { goal: "被拒绝任务 1" }, { goal: "任务 2" }],
      },
      summary: JSON.stringify({
        status: "dispatched",
        mode: "background",
        delegation_id: "del-refused-1",
        subagent_ids: ["sa-0", "sa-2"],
        goals: ["任务 0", "被拒绝任务 1", "任务 2"],
        refused: [
          {
            task_index: 1,
            status: "failed",
            error: "max_async_children limit exceeded",
          },
        ],
      }),
    });

    const liveSubs: SubagentProgress[] = [
      makeSubagent({ id: "sa-0", delegationId: "del-refused-1", goal: "任务 0", status: "running", taskIndex: 0, taskCount: 3 }),
      makeSubagent({ id: "sa-2", delegationId: "del-refused-1", goal: "任务 2", status: "running", taskIndex: 2, taskCount: 3 }),
    ];

    render(
      <InlineDelegateCard
        tool={tool}
        liveSubagents={liveSubs}
        ownerProfile="default"
        hydrated
        onOpenSubagentDetail={vi.fn()}
      />,
    );

    const rows = screen.getAllByTestId("inline-delegate-row");
    expect(rows).toHaveLength(3);
    // Triage order: refused failed task 1 first (NO bogus subagent_id!), then running sa-0 and sa-2.
    expect(rows[0]!.getAttribute("data-status")).toBe("failed");
    expect(rows[0]!.getAttribute("data-subagent-id")).toBeNull();
    expect(rows[0]!.textContent).toContain("被拒绝任务 1");
    expect(rows[0]!.textContent).toContain("max_async_children limit exceeded");

    expect(rows[1]!.getAttribute("data-subagent-id")).toBe("sa-0");
    expect(rows[1]!.textContent).toContain("任务 0");

    expect(rows[2]!.getAttribute("data-subagent-id")).toBe("sa-2");
    expect(rows[2]!.textContent).toContain("任务 2");
  });

  it("P2-1 & P2-3: pauses elapsed timer in hidden Keep-Alive slots and renders unidentified rows static when detail opener is wired", () => {
    vi.useFakeTimers();
    const start = 1_700_000_000_000;
    vi.setSystemTime(start);

    const openSubagentPanel = vi.fn();
    const openSubagentDetail = vi.fn();

    const unidentifiedTool = makeTool({
      tool_id: "tool-no-id",
      status: "running",
      startedAt: start,
      completedAt: undefined,
      arguments: { goal: "尚无 subagent_id 的启动中任务" },
    });

    const { rerender } = render(
      <SubagentChatContext.Provider
        value={{ openSubagentPanel, openSubagentDetail, hydrated: true }}
      >
        <TimelineSubagentSlotProvider sessionId="sess-1" ownerProfile="default" active={false}>
          <InlineDelegateCard tool={unidentifiedTool} liveSubagents={[]} />
        </TimelineSubagentSlotProvider>
      </SubagentChatContext.Provider>,
    );

    // P2-3: row without subagentId renders as non-clickable div (never opens right sidebar!).
    const row = screen.getByTestId("inline-delegate-row");
    expect(row.tagName).toBe("DIV");
    fireEvent.click(row);
    expect(openSubagentPanel).not.toHaveBeenCalled();
    expect(openSubagentDetail).not.toHaveBeenCalled();

    // P2-1: hidden slot (active=false) pauses 1s timer so elapsed stays at 0s even after 12s.
    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(row.textContent).toContain("0s");
    expect(row.textContent).not.toContain("12s");

    // Activating the slot resumes the elapsed clock immediately.
    rerender(
      <SubagentChatContext.Provider
        value={{ openSubagentPanel, openSubagentDetail, hydrated: true }}
      >
        <TimelineSubagentSlotProvider sessionId="sess-1" ownerProfile="default" active>
          <InlineDelegateCard tool={unidentifiedTool} liveSubagents={[]} />
        </TimelineSubagentSlotProvider>
      </SubagentChatContext.Provider>,
    );
    expect(screen.getByTestId("inline-delegate-row").textContent).toContain("12s");
  });

  it("H281b: allows header and narrow row chips to wrap/ellipsize without overlapping Fork pill or chevron", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/chat/inline-delegate-card.module.css"),
      "utf8",
    );
    expect(css).toMatch(/\.head\s*\{[^}]*flex-wrap:\s*wrap;/s);
    expect(css).toMatch(/\.headLeft\s*\{[^}]*overflow:\s*hidden;/s);
    expect(css).toMatch(/\.headTitle\s*\{[^}]*text-overflow:\s*ellipsis;/s);
    expect(css).toMatch(/\.forkPill\s*\{[^}]*display:\s*inline-block;[^}]*text-overflow:\s*ellipsis;/s);
    expect(css).toMatch(/\.modelChip\s*\{[^}]*display:\s*inline-block;[^}]*text-overflow:\s*ellipsis;/s);
    expect(css).toMatch(/\.rowBody\s*\{[^}]*overflow:\s*hidden;/s);
  });
});
