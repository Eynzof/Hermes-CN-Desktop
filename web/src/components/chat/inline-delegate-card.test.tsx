// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { subagentsBySessionAtom, type SubagentProgress } from "@/stores/subagents";
import type { ChatToolItem } from "./chat-types";
import { InlineDelegateCard } from "./inline-delegate-card";
import { SubagentChatContext } from "./subagent-panel";
import { ToolActivity } from "./tool-trace";

afterEach(() => {
  cleanup();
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
});
