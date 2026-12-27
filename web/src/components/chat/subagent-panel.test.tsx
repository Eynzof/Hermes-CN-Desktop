// @vitest-environment jsdom
import ReactDOMServer from "react-dom/server";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CliDelegationEntry } from "@/stores/cli-delegations";
import type { SubagentProgress } from "@/stores/subagents";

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
  it("filters kaomoji/thinking noise, formats batch calls, compacts model name, and shows a single live status row", () => {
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
    expect(container.querySelector('[data-model-brand="qwen"]')).toBeTruthy();
    expect(screen.getByText("1分12秒")).toBeTruthy();
    expect(screen.getByText("并行调用 3 项")).toBeTruthy();
    expect(screen.getByText("read_file ×3")).toBeTruthy();
    expect(screen.getByText("llm-settings-storage.ts")).toBeTruthy();
    expect(screen.getByTestId("subagent-live-status").textContent).toContain("正在思考下一步…");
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

  it("folds trace history beyond 5 items and lets users reveal earlier steps", () => {
    const stream = Array.from({ length: 8 }, (_, idx) => ({
      at: idx + 1,
      kind: "tool" as const,
      text: `Read File("file-${idx + 1}.ts")`,
    }));

    render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[subagent({ status: "completed", stream })]}
      />,
    );

    expect(screen.queryByText("file-1.ts")).toBeNull();
    expect(screen.getByText("file-8.ts")).toBeTruthy();

    const moreBtn = screen.getByRole("button", { name: "查看更早 3 条记录" });
    fireEvent.click(moreBtn);

    expect(screen.getByText("file-1.ts")).toBeTruthy();
    expect(screen.getByRole("button", { name: "收起更早记录" })).toBeTruthy();
  });

  it("supports steering and stopping a running subagent with accessible footer controls", async () => {
    steerMock.mockResolvedValue({ status: "queued" });
    stopMock.mockResolvedValue({ found: true });

    render(
      <SubagentPanelContent
        sessionId="sess-1"
        subagents={[subagent({ id: "sub-live", status: "running" })]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "追加指令" }));
    const textarea = screen.getByRole("textbox", { name: "子任务追加指令" });
    fireEvent.change(textarea, { target: { value: "只检查配置存储边界" } });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() => {
      expect(steerMock).toHaveBeenCalledWith("sub-live", "只检查配置存储边界");
    });
    expect(screen.getByRole("status").textContent).toBe("指令已送达，子任务会在下一步读取。");

    fireEvent.click(screen.getByRole("button", { name: "停止子任务" }));
    await waitFor(() => {
      expect(stopMock).toHaveBeenCalledWith("sub-live");
    });
    expect(screen.getByRole("status").textContent).toBe("正在停止，等子任务退出…");
  });
});
