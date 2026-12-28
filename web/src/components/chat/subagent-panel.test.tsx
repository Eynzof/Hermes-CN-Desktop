// @vitest-environment jsdom
import ReactDOMServer from "react-dom/server";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CliDelegationEntry } from "@/stores/cli-delegations";
import { reduceSubagentList, type SubagentProgress } from "@/stores/subagents";

const steerMock = vi.fn();
const stopMock = vi.fn();

vi.mock("@/hooks/use-gateway", () => ({
  useSubagentControl: () => ({
    steer: steerMock,
    stop: stopMock,
  }),
}));

import { CliDelegationDetails, SubagentPanelContent } from "./subagent-panel";

afterEach(() => {
  cleanup();
  steerMock.mockReset();
  stopMock.mockReset();
});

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

    // Collapsed by default: trace rows hidden, footer stop action stays accessible without steer input.
    expect(screen.queryByTestId("subagent-trace-list")).toBeNull();
    expect(screen.queryByText("llm-settings-storage.ts")).toBeNull();
    expect(screen.queryByRole("button", { name: "追加指令" })).toBeNull();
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

  it("supports stopping a running subagent without exposing a steer button or input", async () => {
    stopMock.mockResolvedValue({ found: true });

    render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[subagent({ id: "sub-live", status: "running" })]}
      />,
    );

    expect(screen.queryByRole("button", { name: "追加指令" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "子任务追加指令" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "停止子任务" }));
    await waitFor(() => {
      expect(stopMock).toHaveBeenCalledWith("sub-live");
    });
    expect(screen.getByRole("status").textContent).toBe("正在停止，等子任务退出…");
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
});
