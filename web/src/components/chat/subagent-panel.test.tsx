// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import ReactDOMServer from "react-dom/server";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createStore, Provider } from "jotai";
import type { CliDelegationEntry } from "@/stores/cli-delegations";
import { reduceSubagentList, subagentsBySessionAtom, type SubagentProgress } from "@/stores/subagents";

import type { SessionSwarmModeController } from "./use-session-swarm-mode";

const useSubagentControlMock = vi.fn();
const steerMock = vi.fn();
const stopMock = vi.fn();
const stopAllMock = vi.fn();

vi.mock("@/hooks/use-gateway", () => ({
  useSubagentControl: (...args: unknown[]) => {
    useSubagentControlMock(...args);
    return {
      steer: steerMock,
      stop: stopMock,
      stopAll: stopAllMock,
    };
  },
}));

import { CliDelegationDetails, SubagentPanel, SubagentPanelContent, useSessionSubagentTone } from "./subagent-panel";

afterEach(() => {
  cleanup();
  useSubagentControlMock.mockReset();
  steerMock.mockReset();
  stopMock.mockReset();
  stopAllMock.mockReset();
});

function makeSwarmMode(
  overrides: Partial<SessionSwarmModeController> = {},
): SessionSwarmModeController {
  return {
    mode: "off",
    busy: false,
    unsupported: false,
    notice: null,
    setMode: vi.fn().mockResolvedValue(undefined),
    dismissNotice: vi.fn(),
    ...overrides,
  };
}

function cliEntry(overrides: Partial<CliDelegationEntry> = {}): CliDelegationEntry {
  return {
    id: "delegation-1",
    agent: "codex",
    origin: "events",
    execution: "foreground",
    status: "completed",
    promptExcerpt: "测试委派详情",
    startedAt: 1,
    outputTail: "",
    timeline: [],
    ...overrides,
  };
}

function subagent(overrides: Partial<SubagentProgress> = {}): SubagentProgress {
  const now = Date.now();
  return {
    id: "sub-1",
    parentId: null,
    goal: "检查配置读写与单测覆盖",
    model: "huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl",
    status: "running",
    taskCount: 1,
    taskIndex: 0,
    startedAt: now - 72_000,
    updatedAt: now - 1_000,
    durationSeconds: 72,
    toolCount: 43,
    filesRead: [],
    filesWritten: [],
    stream: [],
    ...overrides,
  };
}

describe("CliDelegationDetails", () => {
  it("将会话、目录和 Token 渲染为三个独立复制行", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <CliDelegationDetails
        entry={cliEntry({
          workdir: "/private/var/folders/a/very-long-work-directory",
          result: {
            sessionId: "019fa674-7d3e-7530-b7ba-3995815e6988",
            totalTokens: 31_040,
          },
        })}
        running={false}
      />,
    );

    expect(html.match(/data-cli-detail-row=/g)).toHaveLength(3);
    expect(html.match(/data-copyable="true"/g)).toHaveLength(3);
    expect(html).toContain("会话");
    expect(html).toContain("目录");
    expect(html).toContain("Token");
    expect(html).toContain("31.0k");
    expect(html).toContain("点击复制会话");
    expect(html).toContain("点击复制目录");
    expect(html).toContain("点击复制Token");
  });

  it("运行中缺失的数据仍占三行但不可复制", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <CliDelegationDetails entry={cliEntry({ status: "running" })} running />,
    );

    expect(html.match(/data-cli-detail-row=/g)).toHaveLength(3);
    expect(html.match(/data-copyable="false"/g)).toHaveLength(3);
    expect(html).toContain("获取中");
    expect(html).toContain("统计中");
    expect(html).not.toContain("点击复制");
  });
});

describe("SubagentPanelContent modern redesign", () => {
  it("collapses tool trace by default, keeps model/live status/actions visible, and expands filtered trace on click", () => {
    const { container } = render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[
          subagent({
            stream: [
              { at: 1, kind: "thinking", text: "ヽ(>∀<☆)☆ reasoning..." },
              { at: 2, kind: "tool", text: 'Read File("llm-settings-storage.ts")' },
              { at: 3, kind: "progress", text: "🔀 [set 1 · 3/3] read_file, read_file, read_file" },
              { at: 4, kind: "thinking", text: "(¬■_■) musing..." },
              { at: 5, kind: "tool", text: 'Read File("actions.ts")' },
              { at: 6, kind: "thinking", text: "۹(⊙●ᴗ●⊙)۶ mulling..." },
            ],
          }),
        ]}
      />,
    );

    const panelText = container.textContent ?? "";
    expect(panelText).not.toContain("reasoning...");
    expect(panelText).not.toContain("musing...");
    expect(panelText).not.toContain("mulling...");
    expect(panelText).not.toContain("ヽ(>∀<☆)☆");
    expect(panelText).not.toContain("🔀");

    expect(screen.getByText("Qwen4-35B")).toBeTruthy();
    const brandIcon = container.querySelector('[data-model-brand="qwen"]');
    expect(brandIcon?.getAttribute("width")).toBe("12");
    expect(brandIcon?.getAttribute("height")).toBe("12");
    expect(screen.getByText("1分12秒")).toBeTruthy();
    expect(screen.getByTestId("subagent-live-status").textContent).toContain("正在思考下一步…");

    // Collapsed by default: trace rows hidden, inline steer & stop controls stay accessible.
    expect(screen.queryByTestId("subagent-trace-list")).toBeNull();
    expect(screen.queryByText("llm-settings-storage.ts")).toBeNull();
    expect(screen.getByLabelText("给子任务插话纠偏")).toBeTruthy();
    expect(screen.getByRole("button", { name: "停止子任务" })).toBeTruthy();

    const toggleBtn = screen.getByRole("button", { name: "查看 43 次工具调用" });
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
    const headerToggle = screen.getByRole("button", { name: "展开工具调用明细" });
    expect(headerToggle.getAttribute("aria-expanded")).toBe("false");

    // Expand via inline trigger: full trace appears inside unified Collapsible and chevrons rotate to data-open="true".
    expect(toggleBtn.querySelector("[data-collapsible-chevron]")?.getAttribute("data-open")).toBe("false");
    fireEvent.click(toggleBtn);
    const traceList = screen.getByTestId("subagent-trace-list");
    expect(traceList).toBeTruthy();
    expect(traceList.closest("[data-collapsible]")?.getAttribute("data-open")).toBe("true");
    expect(screen.getByText("并行调用 3 项")).toBeTruthy();
    expect(screen.getByText("读取文件 ×3")).toBeTruthy();
    expect(screen.getByText("llm-settings-storage.ts")).toBeTruthy();
    const expandedToggle = screen.getByRole("button", { name: "收起工具调用" });
    expect(expandedToggle.getAttribute("aria-expanded")).toBe("true");
    expect(expandedToggle.querySelector("[data-collapsible-chevron]")?.getAttribute("data-open")).toBe("true");
    expect(screen.getByRole("button", { name: "收起工具调用明细" }).getAttribute("aria-expanded")).toBe("true");

    // Collapse via top-right header chevron: single shared state collapses cleanly.
    fireEvent.click(screen.getByRole("button", { name: "收起工具调用明细" }));
    expect(screen.queryByTestId("subagent-trace-list")).toBeNull();
    expect(screen.getByRole("button", { name: "查看 43 次工具调用" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("clamps long goals to 2 lines with an inline expand/collapse toggle", () => {
    const longGoal =
      "审查桌面端前端核心模块：核对路由鉴权守卫、设置存储兼容性、表单输入校验、错误边界降级方案以及关键组件的单元测试覆盖率，产出结构化审查报告。";

    const { container } = render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[subagent({ goal: longGoal })]}
      />,
    );

    const goalEl = container.querySelector('[data-clamped="true"]');
    expect(goalEl?.textContent).toBe(longGoal);

    const toggle = screen.getByRole("button", { name: "展开目标" });
    fireEvent.click(toggle);
    expect(container.querySelector('[data-clamped="true"]')).toBeNull();
    expect(screen.getByRole("button", { name: "收起" })).toBeTruthy();
  });

  it("keeps completed summary visible while collapsed and reveals full tool trace on demand", () => {
    const stream = [
      ...Array.from({ length: 8 }, (_, idx) => ({
        at: idx + 1,
        kind: "tool" as const,
        text: `Read File("file-${idx + 1}.ts")`,
      })),
      { at: 9, kind: "summary" as const, text: "已完成 8 处关键文件审查" },
    ];

    render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[subagent({ status: "completed", toolCount: undefined, stream })]}
      />,
    );

    // Summary is visible even when tool calls are collapsed by default.
    expect(screen.getByText("已完成 8 处关键文件审查")).toBeTruthy();
    expect(screen.queryByText("file-1.ts")).toBeNull();
    expect(screen.queryByText("file-8.ts")).toBeNull();

    const toggle = screen.getByRole("button", { name: "查看 8 次工具调用" });
    fireEvent.click(toggle);

    // Expanding shows the complete trace directly without a second nested fold button.
    expect(screen.getByText("file-1.ts")).toBeTruthy();
    expect(screen.getByText("file-8.ts")).toBeTruthy();
    expect(screen.getByRole("button", { name: "收起工具调用" })).toBeTruthy();
  });

  it("supports inline steer and stopping a running subagent", async () => {
    steerMock.mockResolvedValueOnce({ status: "queued", subagent_id: "sub-live" });
    steerMock.mockResolvedValueOnce({ status: "rejected", subagent_id: "sub-live" });
    stopMock.mockResolvedValue({ found: true });

    render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[subagent({ id: "sub-live", status: "running" })]}
      />,
    );

    const steerInput = screen.getByLabelText("给子任务插话纠偏") as HTMLInputElement;
    fireEvent.change(steerInput, { target: { value: "只检查前端路由权限" } });
    fireEvent.click(screen.getByRole("button", { name: "插话" }));
    await waitFor(() => {
      expect(steerMock).toHaveBeenCalledWith("sub-live", "只检查前端路由权限");
    });
    expect(screen.getByRole("status").textContent).toBe("插话已排队，将在下一轮工具边界生效。");
    expect(steerInput.value).toBe("");

    fireEvent.change(steerInput, { target: { value: "再补一条" } });
    fireEvent.click(screen.getByRole("button", { name: "插话" }));
    await waitFor(() => {
      expect(steerMock).toHaveBeenCalledWith("sub-live", "再补一条");
    });
    expect(screen.getByRole("status").textContent).toBe("插话未送达，子任务可能已结束。");

    fireEvent.click(screen.getByRole("button", { name: "停止子任务" }));
    await waitFor(() => {
      expect(stopMock).toHaveBeenCalledWith("sub-live");
    });
    expect(screen.getByRole("status").textContent).toBe("正在停止，等子任务退出…");
  });

  it("P1-2, P2-9, P2-11: threads ownerProfile to useSubagentControl, disables steer when acceptingSteer is false, and resets stopping state on resume", async () => {
    stopMock.mockResolvedValue({ found: true });

    const { rerender } = render(
      <SubagentPanelContent
        sessionId="sess-work"
        ownerProfile="work"
        subagents={[subagent({ id: "sub-live", status: "running", acceptingSteer: false })]}
      />,
    );

    expect(useSubagentControlMock).toHaveBeenCalledWith("sess-work", "work");
    expect((screen.getByLabelText("给子任务插话纠偏") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "插话" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("当前子任务正在收尾，暂不接受插话。")).toBeTruthy();

    // Stop enters disabled stopping state.
    fireEvent.click(screen.getByRole("button", { name: "停止子任务" }));
    await waitFor(() => {
      expect((screen.getByRole("button", { name: "正在停止…" }) as HTMLButtonElement).disabled).toBe(true);
    });

    // Transitions to interrupted/completed (showControls=false), then back to running (continued).
    rerender(
      <SubagentPanelContent
        sessionId="sess-work"
        ownerProfile="work"
        subagents={[subagent({ id: "sub-live", status: "interrupted", acceptingSteer: true })]}
      />,
    );
    rerender(
      <SubagentPanelContent
        sessionId="sess-work"
        ownerProfile="work"
        subagents={[subagent({ id: "sub-live", status: "running", acceptingSteer: true })]}
      />,
    );

    // Stopping state and stale notice are cleanly reset!
    expect((screen.getByRole("button", { name: "停止子任务" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText("正在停止，等子任务退出…")).toBeNull();
    expect((screen.getByLabelText("给子任务插话纠偏") as HTMLInputElement).disabled).toBe(false);
  });

  it("renders non-empty fenced JSON code block content from subagent.complete payload", () => {
    const rawSummary = [
      "```json",
      "{",
      '  "summary": "后端核心路径整体清晰，主要瓶颈位于主线程同步调用与锁内文件读写。",',
      '  "findings": [',
      "    {",
      '      "severity": "critical",',
      '      "file": "src/service/worker.rs",',
      '      "title": "同步子进程调用阻塞主事件循环"',
      "    }",
      "  ]",
      "}",
    ].join("\n");

    const now = Date.now();
    const started = reduceSubagentList(
      [],
      {
        subagent_id: "sa-perf-1",
        goal: "对后端服务做性能专项评审，产出结构化 findings。",
        model: "qwen4-35b-instruct",
        task_count: 4,
        task_index: 0,
      },
      true,
      "subagent.start",
      now - 60_000,
    );
    const completed = reduceSubagentList(
      started,
      {
        subagent_id: "sa-perf-1",
        status: "completed",
        duration_seconds: 1633,
        tool_count: 83,
        summary: rawSummary,
      },
      false,
      "subagent.complete",
      now - 5_000,
    );

    const { container } = render(
      <SubagentPanelContent sessionId="sess-1" subagents={completed} />,
    );

    const codeBlock = container.querySelector('[data-streamdown="code-block"]');
    expect(codeBlock).toBeTruthy();
    expect(codeBlock?.getAttribute("data-language")).toBe("json");

    const codeBody = container.querySelector('[data-streamdown="code-block-body"]');
    expect(codeBody).toBeTruthy();
    const bodyText = codeBody?.textContent?.trim() ?? "";
    expect(bodyText.length).toBeGreaterThan(0);
    expect(bodyText).toContain('"summary"');
    expect(bodyText).toContain("后端核心路径整体清晰");
    expect(bodyText).toContain("src/service/worker.rs");
  });

  it("recovers legacy flattened single-line fenced JSON and omits empty trailing fences", () => {
    const { container } = render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[
          subagent({
            id: "sub-flattened",
            status: "completed",
            stream: [
              {
                at: 1,
                kind: "summary",
                text: '```json { "summary": "单行折叠样本也能正常渲染", "findings": [] }…',
              },
            ],
          }),
          subagent({
            id: "sub-empty-fence",
            status: "completed",
            stream: [],
            summary: "已完成静态检查。\n\n```json\n",
          }),
        ]}
      />,
    );

    const codeBodies = Array.from(container.querySelectorAll('[data-streamdown="code-block-body"]'));
    expect(codeBodies).toHaveLength(1);
    expect(codeBodies[0]?.textContent).toContain("单行折叠样本也能正常渲染");
    expect(screen.getByText("已完成静态检查。")).toBeTruthy();
  });

  it("renders dsh and gemini CLI delegations with matching brand icons and error summary", () => {
    const { container } = render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[]}
        cliDelegations={[
          cliEntry({
            id: "dsh-1",
            agent: "dsh",
            mode: "headless",
            status: "completed",
            promptExcerpt: "使用 DeepSeek Harness 补充单测",
          }),
          cliEntry({
            id: "gem-1",
            agent: "gemini",
            mode: "print",
            status: "failed",
            promptExcerpt: "使用 Gemini CLI 审查鉴权模块",
            errorText: "pty requires background=true in headless mode",
          }),
        ]}
      />,
    );

    expect(container.textContent).toContain("外部编程 Agent · 2 个");
    expect(container.textContent).toContain("DeepSeek Harness");
    expect(container.textContent).toContain("Gemini CLI");
    expect(container.textContent).toContain("pty requires background=true in headless mode");
    expect(container.querySelector('[data-model-brand="deepseek"]')).toBeTruthy();
    expect(container.querySelector('[data-model-brand="gemini"]')).toBeTruthy();
  });

  it("prefers entry.errorText over an earlier non-error timeline result summary when delegation fails", () => {
    const { container } = render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[]}
        cliDelegations={[
          cliEntry({
            id: "multi-turn-fail",
            agent: "codex",
            status: "failed",
            promptExcerpt: "多轮执行后异常退出",
            timeline: [
              { kind: "result", numTurns: 1, outputTokens: 120, isError: false },
            ],
            errorText: "sandbox terminated with exit code 137",
          }),
        ]}
      />,
    );

    expect(container.textContent).toContain("sandbox terminated with exit code 137");
    expect(container.querySelector('[data-error="true"]')?.textContent).toContain(
      "sandbox terminated with exit code 137",
    );
  });

  it("displays highest-severity aggregate tone badge, folds completed subagents when active items exist, and slices latest 3 when all completed", () => {
    const now = Date.now();
    // Case A: Active + failed + completed -> badge is 'failed', completed folded under '已完成（2）'.
    render(
      <SubagentPanel
        sessionId="sess-triage"
        onClose={() => {}}
        subagents={[
          subagent({ id: "done-1", goal: "已完成任务 1", status: "completed", updatedAt: now - 5_000 }),
          subagent({ id: "done-2", goal: "已完成任务 2", status: "completed", updatedAt: now - 4_000 }),
          subagent({ id: "run-1", goal: "正在运行任务", status: "running", updatedAt: now - 2_000 }),
          subagent({ id: "fail-1", goal: "失败任务", status: "failed", updatedAt: now - 1_000 }),
        ]}
      />,
    );

    const badges = screen.getAllByTestId("subagent-aggregate-tone");
    expect(badges.every((el) => el.getAttribute("data-tone") === "failed")).toBe(true);
    expect(screen.getByText("失败任务")).toBeTruthy();
    expect(screen.getByText("正在运行任务")).toBeTruthy();
    // Completed subagents are folded away while active/failed items exist.
    expect(screen.queryByText("已完成任务 1")).toBeNull();
    const foldToggle = screen.getByTestId("subagent-completed-toggle");
    expect(foldToggle.textContent).toContain("已完成（2）");

    fireEvent.click(foldToggle);
    expect(screen.getByText("已完成任务 1")).toBeTruthy();
    expect(screen.getByText("已完成任务 2")).toBeTruthy();
    cleanup();

    // Case B: 5 completed subagents (no active/failed) -> shows latest 3 + '展开其余 2 条'.
    render(
      <SubagentPanelContent
        sessionId="sess-all-done"
        subagents={Array.from({ length: 5 }, (_, i) =>
          subagent({
            id: `c-${i + 1}`,
            goal: `历史任务 ${i + 1}`,
            status: "completed",
            startedAt: now - (10 - i) * 1_000,
            updatedAt: now - (10 - i) * 1_000,
          }),
        )}
      />,
    );

    // Latest 3 (c-5, c-4, c-3) shown directly; older 2 folded.
    expect(screen.getByText("历史任务 5")).toBeTruthy();
    expect(screen.getByText("历史任务 4")).toBeTruthy();
    expect(screen.getByText("历史任务 3")).toBeTruthy();
    expect(screen.queryByText("历史任务 2")).toBeNull();
    expect(screen.queryByText("历史任务 1")).toBeNull();

    const moreBtn = screen.getByTestId("subagent-completed-toggle");
    expect(moreBtn.textContent).toContain("展开其余 2 条");
    fireEvent.click(moreBtn);
    expect(screen.getByText("历史任务 2")).toBeTruthy();
    expect(screen.getByText("历史任务 1")).toBeTruthy();
  });

  it("provides 上一条 / 下一条 (2 / 5) sibling stepper controls when inspecting an expanded subagent card", () => {
    const now = Date.now();
    const siblings = Array.from({ length: 5 }, (_, i) =>
      subagent({
        id: `sib-${i + 1}`,
        goal: `并行子任务 ${i + 1}`,
        status: i < 2 ? "running" : "completed",
        taskCount: 5,
        taskIndex: i,
        startedAt: now - (10 - i) * 1_000,
        updatedAt: now - (10 - i) * 1_000,
        stream: [{ at: i + 1, kind: "tool", text: `Read File("file-${i + 1}.ts")` }],
      }),
    );

    render(<SubagentPanelContent sessionId="sess-step" subagents={siblings} />);

    // Expand the first running card (1 / 5).
    const firstCard = document.querySelector<HTMLElement>('[data-subagent-id="sib-1"]')!;
    fireEvent.click(firstCard.querySelector<HTMLButtonElement>('[data-testid="subagent-trace-toggle"]')!);

    expect(screen.getByTestId("subagent-sibling-position").textContent).toBe("1 / 5");
    expect(screen.getByText("file-1.ts")).toBeTruthy();
    expect((screen.getByRole("button", { name: "上一条" }) as HTMLButtonElement).disabled).toBe(true);

    // Step forward -> 2 / 5 (sib-2 expands in place, sib-1 collapses).
    fireEvent.click(screen.getByRole("button", { name: "下一条" }));
    expect(screen.getByTestId("subagent-sibling-position").textContent).toBe("2 / 5");
    expect(screen.getByText("file-2.ts")).toBeTruthy();
    expect(screen.queryByText("file-1.ts")).toBeNull();

    // Step forward into completed slice (3 / 5) -> automatically unfolds completed group and inspects sib-5 (newest completed)!
    fireEvent.click(screen.getByRole("button", { name: "下一条" }));
    expect(screen.getByTestId("subagent-sibling-position").textContent).toBe("3 / 5");
    expect(screen.getByText("file-5.ts")).toBeTruthy();

    // Step backward -> returns to 2 / 5.
    fireEvent.click(screen.getByRole("button", { name: "上一条" }));
    expect(screen.getByTestId("subagent-sibling-position").textContent).toBe("2 / 5");
    expect(screen.getByText("file-2.ts")).toBeTruthy();
  });

  it("P1-4 & P2-4: resets expandedId/completedOpen on session switch, scrolls stepped card into view, and aligns useSessionSubagentTone with first non-empty candidate", () => {
    const now = Date.now();
    const scrollIntoViewMock = vi.fn();
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;

    try {
      const sessASubs = [
        subagent({ id: "a-1", goal: "A1", status: "running", updatedAt: now - 1_000, stream: [{ at: 1, kind: "tool", text: 'Read("a1.ts")' }] }),
        subagent({ id: "a-2", goal: "A2", status: "completed", updatedAt: now - 2_000, stream: [{ at: 2, kind: "tool", text: 'Read("a2.ts")' }] }),
      ];
      const sessBSubs = [
        subagent({ id: "a-1", goal: "B1", status: "running", updatedAt: now - 1_000, stream: [{ at: 1, kind: "tool", text: 'Read("b1.ts")' }] }),
        subagent({ id: "b-2", goal: "B2", status: "completed", updatedAt: now - 2_000, stream: [{ at: 2, kind: "tool", text: 'Read("b2.ts")' }] }),
      ];

      const { rerender } = render(<SubagentPanelContent sessionId="sess-A" subagents={sessASubs} />);

      const firstCard = document.querySelector<HTMLElement>('[data-subagent-id="a-1"]')!;
      fireEvent.click(firstCard.querySelector<HTMLButtonElement>('[data-testid="subagent-trace-toggle"]')!);
      fireEvent.click(screen.getByRole("button", { name: "下一条" }));
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "nearest" });
      expect(screen.getByTestId("subagent-completed-toggle").getAttribute("aria-expanded")).toBe("true");

      rerender(<SubagentPanelContent sessionId="sess-B" subagents={sessBSubs} />);
      expect(screen.queryByTestId("subagent-sibling-stepper")).toBeNull();
      expect(screen.getByTestId("subagent-completed-toggle").getAttribute("aria-expanded")).toBe("false");
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
    }

    const store = createStore();
    store.set(subagentsBySessionAtom, {
      "sess-live": [subagent({ id: "done-1", status: "completed" })],
      "sess-stale": [subagent({ id: "fail-old", status: "failed" })],
    });
    function ToneProbe() {
      const tone = useSessionSubagentTone(["sess-live", "sess-stale"]);
      return <div data-testid="tone-probe">{tone}</div>;
    }
    render(
      <Provider store={store}>
        <ToneProbe />
      </Provider>,
    );
    expect(screen.getByTestId("tone-probe").textContent).toBe("idle");
  });

  it("renders the compact Swarm mode switcher in both empty and active states with captions and old-Core notice", () => {
    const setMode = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[]}
        swarmMode={makeSwarmMode({ mode: "off", setMode })}
      />,
    );

    expect(screen.getByTestId("preview-rail-subagents-empty")).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "蜂群模式" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "关闭" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Swarm" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Zerg" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "蜂群" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "狂暴" })).toBeNull();
    expect(screen.queryByText("主动拆分独立子任务并行委派")).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: "Swarm" }));
    expect(setMode).toHaveBeenCalledWith("swarm");

    rerender(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[subagent({ id: "sub-1", status: "running" })]}
        swarmMode={makeSwarmMode({ mode: "swarm", setMode })}
      />,
    );
    expect(screen.getByRole("radio", { name: "Swarm" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("主动拆分独立子任务并行委派")).toBeTruthy();

    rerender(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[subagent({ id: "sub-1", status: "running" })]}
        swarmMode={makeSwarmMode({ mode: "zerg", setMode })}
      />,
    );
    expect(screen.getByRole("radio", { name: "Zerg" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("高并发多波次编队 · Token 消耗较高")).toBeTruthy();

    rerender(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[]}
        swarmMode={makeSwarmMode({
          mode: "off",
          unsupported: true,
          notice: "当前内核暂不支持蜂群模式，升级内核后可用。",
          setMode,
        })}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("当前内核暂不支持蜂群模式，升级内核后可用。");
    expect((screen.getByRole("radio", { name: "Swarm" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("H322: expands Swarm/Zerg mode guide card by default when empty, auto-collapses when active, and supports click switching & xQc easter egg", () => {
    const setMode = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <SubagentPanelContent
        sessionId="sess-guide"
        subagents={[]}
        swarmMode={makeSwarmMode({ mode: "off", setMode })}
      />,
    );

    const toggleBtn = screen.getByRole("button", { name: "模式说明" });
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");

    const card = screen.getByTestId("swarm-mode-guide-card");
    expect(card.textContent).toContain("Swarm it · 蜂群编队");
    expect(card.textContent).toContain("/swarm");
    expect(card.textContent).toContain("Zerg it · 虫海拉满");
    expect(card.textContent).toContain("/zerg");
    expect(card.textContent).toContain("xQc");
    expect(card.textContent).toContain("Swarm it / Zerg it");

    const swarmItem = screen.getByTestId("swarm-guide-mode-swarm");
    const zergItem = screen.getByTestId("swarm-guide-mode-zerg");
    expect(swarmItem.getAttribute("aria-pressed")).toBe("false");
    expect(zergItem.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(zergItem);
    expect(setMode).toHaveBeenCalledWith("zerg");

    rerender(
      <SubagentPanelContent
        sessionId="sess-guide"
        subagents={[]}
        swarmMode={makeSwarmMode({ mode: "zerg", setMode })}
      />,
    );
    expect(screen.getByTestId("swarm-guide-mode-zerg").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("swarm-guide-mode-zerg").getAttribute("data-selected")).toBe("true");
    expect(screen.getByTestId("swarm-guide-mode-swarm").getAttribute("aria-pressed")).toBe("false");

    // Once subagents start appearing, guide auto-collapses so it never crowds the live list.
    rerender(
      <SubagentPanelContent
        sessionId="sess-guide"
        subagents={[subagent({ id: "sub-live-1", status: "running" })]}
        swarmMode={makeSwarmMode({ mode: "zerg", setMode })}
      />,
    );
    expect(screen.getByRole("button", { name: "模式说明" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("swarm-mode-guide-card")).toBeNull();

    // User can still toggle the guide card open/closed manually while active.
    fireEvent.click(screen.getByRole("button", { name: "模式说明" }));
    expect(screen.getByRole("button", { name: "模式说明" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("swarm-mode-guide-card")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "模式说明" }));
    expect(screen.getByRole("button", { name: "模式说明" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("swarm-mode-guide-card")).toBeNull();
  });

  it("H322 R2: preserves manual guide collapse across cold-draft sessionId bind, handles active->empty->active cycles, and resets cleanly on cross-session switch", () => {
    const setMode = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <SubagentPanelContent
        sessionId={undefined}
        subagents={[]}
        swarmMode={makeSwarmMode({ mode: "off", setMode })}
      />,
    );

    // Cold draft starts expanded; user manually collapses it.
    expect(screen.getByRole("button", { name: "模式说明" }).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "模式说明" }));
    expect(screen.getByRole("button", { name: "模式说明" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("swarm-mode-guide-card")).toBeNull();

    // First sessionId bind on the same cold draft must NOT reopen the user-collapsed card.
    rerender(
      <SubagentPanelContent
        sessionId="gw-cold-1"
        subagents={[]}
        swarmMode={makeSwarmMode({ mode: "off", setMode })}
      />,
    );
    expect(screen.getByRole("button", { name: "模式说明" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("swarm-mode-guide-card")).toBeNull();

    // Active -> Empty -> Active transitions follow `!hasItems`.
    rerender(
      <SubagentPanelContent
        sessionId="gw-cold-1"
        subagents={[subagent({ id: "sub-1", status: "running" })]}
        swarmMode={makeSwarmMode({ mode: "swarm", setMode })}
      />,
    );
    expect(screen.getByRole("button", { name: "模式说明" }).getAttribute("aria-expanded")).toBe("false");

    rerender(
      <SubagentPanelContent
        sessionId="gw-cold-1"
        subagents={[]}
        swarmMode={makeSwarmMode({ mode: "swarm", setMode })}
      />,
    );
    expect(screen.getByRole("button", { name: "模式说明" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("swarm-mode-guide-card")).toBeTruthy();

    rerender(
      <SubagentPanelContent
        sessionId="gw-cold-1"
        subagents={[subagent({ id: "sub-2", status: "running" })]}
        swarmMode={makeSwarmMode({ mode: "swarm", setMode })}
      />,
    );
    expect(screen.getByRole("button", { name: "模式说明" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("swarm-mode-guide-card")).toBeNull();

    // Manually expand while active, then switch to another active session -> immediately collapsed with no stale state.
    fireEvent.click(screen.getByRole("button", { name: "模式说明" }));
    expect(screen.getByTestId("swarm-mode-guide-card")).toBeTruthy();

    rerender(
      <SubagentPanelContent
        sessionId="gw-2"
        subagents={[subagent({ id: "sub-other", status: "running" })]}
        swarmMode={makeSwarmMode({ mode: "zerg", setMode })}
      />,
    );
    expect(screen.getByRole("button", { name: "模式说明" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("swarm-mode-guide-card")).toBeNull();

    // Switch to an empty session -> immediately expanded.
    rerender(
      <SubagentPanelContent
        sessionId="gw-3"
        subagents={[]}
        swarmMode={makeSwarmMode({ mode: "off", setMode })}
      />,
    );
    expect(screen.getByRole("button", { name: "模式说明" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("swarm-mode-guide-card")).toBeTruthy();
  });

  it("H322: enforces zero box-shadow, zero hardcoded colors, zero :focus-visible outlines, safe empty centering, and disabled cursor", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "./subagent-swarm-bar.module.css"), "utf8");
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(clean).not.toMatch(/\bbox-shadow\s*:/i);
    expect(clean).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(clean).not.toMatch(/\brgba?\s*\(/i);
    expect(clean).not.toMatch(/:focus-visible[^{]*\{[^}]*\boutline\s*:/i);
    expect(clean).toMatch(/\.guideModes\s+\.guideMode:disabled\s*\{[^}]*cursor:\s*not-allowed\s*;/);

    const panelCss = fs.readFileSync(path.resolve(__dirname, "./subagent-panel.module.css"), "utf8");
    const cleanPanelCss = panelCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(cleanPanelCss).toMatch(/\.empty\s*\{[^}]*(?:place-content|align-content):\s*safe\s+center\s*;/);
  });

  it("shows honest summary counts and triggers stopAll only for controllable running subagents", async () => {
    stopAllMock.mockResolvedValue({
      interrupted: 2,
      total: 2,
      subagent_ids: ["sub-a", "sub-b"],
    });

    render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[
          subagent({ id: "sub-a", status: "running", inputTokens: 1200, outputTokens: 300 }),
          subagent({ id: "sub-b", status: "running", inputTokens: 500, outputTokens: 0 }),
          subagent({ id: "delegate-tool:t1", status: "running" }),
          subagent({ id: "sub-done", status: "completed" }),
          subagent({ id: "sub-fail", status: "failed" }),
        ]}
      />,
    );

    expect(screen.getByText("运行中 3 · 已完成 1 · 失败 1 · 2.0k tok")).toBeTruthy();
    const stopAllBtn = screen.getByRole("button", { name: "全部停止" });
    fireEvent.click(stopAllBtn);

    await waitFor(() => {
      expect(stopAllMock).toHaveBeenCalledWith(["sub-a", "sub-b"]);
    });
    expect(screen.getByRole("status").textContent).toBe("已请求停止 2 个子任务…");
  });

  it("hides 全部停止 when only delegate-tool or finished subagents are present", () => {
    render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[
          subagent({ id: "delegate-tool:only", status: "running" }),
          subagent({ id: "sub-done", status: "completed" }),
        ]}
      />,
    );

    expect(screen.getByText("运行中 1 · 已完成 1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "全部停止" })).toBeNull();
  });

  it("clears stopAll status notice once controllable running subagents finish", async () => {
    stopAllMock.mockResolvedValue({
      interrupted: 1,
      total: 1,
      subagent_ids: ["sub-a"],
    });

    const { rerender } = render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[subagent({ id: "sub-a", status: "running" })]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "全部停止" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toBe("已请求停止 1 个子任务…");
    });

    rerender(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[subagent({ id: "sub-a", status: "completed" })]}
      />,
    );
    expect(screen.queryByText("已请求停止 1 个子任务…")).toBeNull();
  });

  it("ignores stale stopAll rejection when sessionId changes mid-flight", async () => {
    let rejectStopAll!: (error: unknown) => void;
    stopAllMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectStopAll = reject;
        }),
    );

    const { rerender } = render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[subagent({ id: "sub-a", status: "running" })]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "全部停止" }));
    expect(screen.getByRole("button", { name: "正在停止全部子任务…" })).toBeTruthy();

    rerender(
      <SubagentPanelContent
        sessionId="sess-2"
        subagents={[subagent({ id: "sub-b", status: "running" })]}
      />,
    );
    expect(screen.getByRole("button", { name: "全部停止" })).toBeTruthy();

    await act(async () => {
      rejectStopAll(new Error("stale stopAll error"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByText("stale stopAll error")).toBeNull();
    expect(screen.getByRole("button", { name: "全部停止" })).toBeTruthy();
  });

  it("reports user-interrupted subagents separately as 已停止 without raising 异常 tone", () => {
    const { rerender } = render(
      <SubagentPanelContent
        sessionId="sess-stopped"
        subagents={[
          subagent({ id: "sub-1", status: "interrupted" }),
          subagent({ id: "sub-2", status: "interrupted" }),
        ]}
      />,
    );

    expect(screen.getByText("已停止 2")).toBeTruthy();
    expect(screen.queryByText(/失败/)).toBeNull();
    expect(screen.queryByTestId("subagent-aggregate-tone")).toBeNull();
    expect(document.querySelector('[data-aggregate-tone="idle"]')).toBeTruthy();

    rerender(
      <SubagentPanelContent
        sessionId="sess-mixed"
        subagents={[
          subagent({ id: "sub-1", status: "interrupted" }),
          subagent({ id: "sub-2", status: "interrupted" }),
          subagent({ id: "sub-3", status: "failed" }),
        ]}
      />,
    );

    expect(screen.getByText("已停止 2 · 失败 1")).toBeTruthy();
    const failedBadges = screen.getAllByTestId("subagent-aggregate-tone");
    expect(failedBadges.every((el) => el.getAttribute("data-tone") === "failed")).toBe(true);
  });

  it("supports roving tabIndex and arrow/Home/End keyboard navigation in SwarmModeBar radiogroup", () => {
    const setMode = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <SubagentPanelContent
        sessionId="sess-kbd"
        subagents={[]}
        swarmMode={makeSwarmMode({ mode: "off", setMode })}
      />,
    );

    const offBtn = screen.getByRole("radio", { name: "关闭" }) as HTMLButtonElement;
    const swarmBtn = screen.getByRole("radio", { name: "Swarm" }) as HTMLButtonElement;
    const zergBtn = screen.getByRole("radio", { name: "Zerg" }) as HTMLButtonElement;

    expect(offBtn.tabIndex).toBe(0);
    expect(swarmBtn.tabIndex).toBe(-1);
    expect(zergBtn.tabIndex).toBe(-1);

    offBtn.focus();
    fireEvent.keyDown(offBtn, { key: "ArrowRight" });
    expect(document.activeElement).toBe(swarmBtn);
    expect(setMode).toHaveBeenLastCalledWith("swarm");

    rerender(
      <SubagentPanelContent
        sessionId="sess-kbd"
        subagents={[]}
        swarmMode={makeSwarmMode({ mode: "zerg", setMode })}
      />,
    );
    expect(zergBtn.tabIndex).toBe(0);
    expect(offBtn.tabIndex).toBe(-1);

    zergBtn.focus();
    fireEvent.keyDown(zergBtn, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(swarmBtn);
    expect(setMode).toHaveBeenLastCalledWith("swarm");

    fireEvent.keyDown(zergBtn, { key: "Home" });
    expect(document.activeElement).toBe(offBtn);
    expect(setMode).toHaveBeenLastCalledWith("off");

    fireEvent.keyDown(offBtn, { key: "End" });
    expect(document.activeElement).toBe(zergBtn);
  });

  it("H266: empty state copy lists Antigravity CLI (AGY) instead of legacy Gemini CLI", () => {
    render(<SubagentPanelContent sessionId="sess-empty" subagents={[]} />);
    const empty = screen.getByTestId("preview-rail-subagents-empty");
    expect(empty.textContent).toContain("Antigravity CLI (AGY)");
    expect(empty.textContent).not.toContain("Gemini CLI");
  });

  it("H273: exposes 完整对话 ↗ action on native subagent rows to jump into Layer 3 drill-down while keeping SwarmModeBar intact", () => {
    const onOpenSubagentDetail = vi.fn();
    render(
      <SubagentPanelContent
        sessionId="sess-workbench"
        ownerProfile="default"
        subagents={[
          subagent({ id: "sa-wb-1", goal: "审查网关连接状态机", status: "running" }),
          subagent({ id: "sa-wb-2", goal: "已完成分析", status: "completed" }),
        ]}
        swarmMode={makeSwarmMode({ mode: "swarm" })}
        onOpenSubagentDetail={onOpenSubagentDetail}
      />,
    );

    expect(screen.getByRole("radiogroup", { name: "蜂群模式" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "完整对话 ↗" }));
    expect(onOpenSubagentDetail).toHaveBeenCalledWith("sa-wb-1");
  });

  it("H273 P2-5: ignores stale SubagentFooter steer/stop response after subagent finishes", async () => {
    let resolveSteer!: (value: unknown) => void;
    steerMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSteer = resolve;
        }),
    );

    const { rerender } = render(
      <SubagentPanelContent
        sessionId="sess-footer-race"
        subagents={[subagent({ id: "sub-race-1", status: "running", acceptingSteer: true })]}
      />,
    );

    const input = screen.getByPlaceholderText("插话纠偏…");
    fireEvent.change(input, { target: { value: "改查接口" } });
    fireEvent.click(screen.getByRole("button", { name: "插话" }));

    // Subagent finishes while steer is still in-flight -> controls disappear and seq bumps.
    rerender(
      <SubagentPanelContent
        sessionId="sess-footer-race"
        subagents={[subagent({ id: "sub-race-1", status: "completed" })]}
      />,
    );

    await act(async () => {
      resolveSteer({ status: "queued", subagent_id: "sub-race-1" });
      await Promise.resolve();
    });

    // Stale steer notice must NOT render onto the completed card!
    expect(screen.queryByText(/插话已排队/)).toBeNull();
  });
});
