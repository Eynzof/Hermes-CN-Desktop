// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE } from "@/lib/subagent-rpc";
import { gwConnectionAtom } from "@/stores/chat";
import { subagentDrilldownLayoutAtom } from "@/stores/subagent-drilldown-layout";
import type { SubagentProgress } from "@/stores/subagents";

const controlMocks = vi.hoisted(() => ({
  steer: vi.fn(),
  stop: vi.fn(),
  stopAll: vi.fn(),
  continueSubagent: vi.fn(),
}));

const rpcMocks = vi.hoisted(() => ({
  requestSubagentTranscript: vi.fn(),
  requestSubagentTail: vi.fn(),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useSubagentControl: () => controlMocks,
}));

vi.mock("@/lib/subagent-rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/subagent-rpc")>();
  return {
    ...actual,
    requestSubagentTranscript: rpcMocks.requestSubagentTranscript,
    requestSubagentTail: rpcMocks.requestSubagentTail,
  };
});

import { __resetSubagentTranscriptUnsupportedLatchForTests } from "@/hooks/use-subagent-transcript";
import { SubagentDrilldown } from "./subagent-drilldown";

function makeSubagent(overrides: Partial<SubagentProgress> = {}): SubagentProgress {
  const now = Date.now();
  return {
    id: overrides.id ?? "sa-1",
    profile: overrides.profile ?? "default",
    parentId: null,
    goal: overrides.goal ?? "分析桌面端启动链路",
    model: overrides.model ?? "claude-sonnet-4.6",
    status: overrides.status ?? "running",
    taskCount: overrides.taskCount ?? 1,
    taskIndex: overrides.taskIndex ?? 0,
    startedAt: overrides.startedAt ?? now - 45_000,
    updatedAt: overrides.updatedAt ?? now - 1_000,
    durationSeconds: overrides.durationSeconds ?? 45,
    inputTokens: overrides.inputTokens ?? 24_800,
    outputTokens: overrides.outputTokens ?? 1_200,
    toolCount: overrides.toolCount ?? 3,
    filesRead: [],
    filesWritten: [],
    stream: overrides.stream ?? [],
    ...overrides,
  };
}

function makeOpenStore() {
  const store = createStore();
  store.set(gwConnectionAtom, "open");
  store.set(subagentDrilldownLayoutAtom, "canvas");
  return store;
}

beforeEach(() => {
  controlMocks.steer.mockReset();
  controlMocks.stop.mockReset();
  controlMocks.stopAll.mockReset();
  controlMocks.continueSubagent.mockReset();
  rpcMocks.requestSubagentTranscript.mockReset();
  rpcMocks.requestSubagentTail.mockReset();
  __resetSubagentTranscriptUnsupportedLatchForTests();
});

afterEach(() => {
  cleanup();
});

describe("SubagentDrilldown (Layer 3)", () => {
  it("supports back button, Esc close (respecting overlays), sibling stepper + [/] shortcuts disabled in inputs, and persisted canvas/drawer toggle", async () => {
    const store = makeOpenStore();
    rpcMocks.requestSubagentTranscript.mockResolvedValue({
      session_id: "sess-1",
      subagent_id: "sa-err",
      available: true,
      running: false,
      next_cursor: null,
      reset: false,
      rows: [],
    });

    const siblings: SubagentProgress[] = [
      makeSubagent({ id: "sa-done", goal: "已完成任务", status: "completed", taskIndex: 2 }),
      makeSubagent({ id: "sa-run", goal: "运行中任务", status: "running", taskIndex: 1 }),
      makeSubagent({ id: "sa-err", goal: "失败任务", status: "failed", taskIndex: 0 }),
    ];

    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-run"
          subagents={siblings}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={onSelect}
          onClose={onClose}
        />
      </Provider>,
    );

    // Triage order: sa-err (1/3), sa-run (2/3), sa-done (3/3)
    expect(screen.getByTestId("drilldown-sibling-pos").textContent).toBe("2 / 3");
    expect(screen.getByTestId("subagent-drilldown").getAttribute("data-layout")).toBe("canvas");

    // Toggle layout to wide drawer and back.
    const layoutBtn = screen.getByTestId("drilldown-layout-toggle");
    expect(layoutBtn.textContent).toBe("切右侧宽抽屉");
    fireEvent.click(layoutBtn);
    expect(screen.getByTestId("subagent-drilldown").getAttribute("data-layout")).toBe("drawer");
    expect(store.get(subagentDrilldownLayoutAtom)).toBe("drawer");
    expect(layoutBtn.textContent).toBe("切画布全宽");

    // Click sibling stepper next/prev buttons.
    fireEvent.click(screen.getByRole("button", { name: "上一条子会话" }));
    expect(onSelect).toHaveBeenLastCalledWith("sa-err");
    fireEvent.click(screen.getByRole("button", { name: "下一条子会话" }));
    expect(onSelect).toHaveBeenLastCalledWith("sa-done");

    // Keyboard `[` and `]` work when focus is NOT in an input.
    onSelect.mockClear();
    fireEvent.keyDown(window, { key: "[" });
    expect(onSelect).toHaveBeenLastCalledWith("sa-err");
    fireEvent.keyDown(window, { key: "]" });
    expect(onSelect).toHaveBeenLastCalledWith("sa-done");

    // While focused in bottom input, `[` / `]` and `Esc` MUST NOT step or close drilldown.
    onSelect.mockClear();
    const input = screen.getByTestId("drilldown-composer-input") as HTMLInputElement;
    input.focus();
    fireEvent.keyDown(input, { key: "[" });
    fireEvent.keyDown(input, { key: "]" });
    fireEvent.keyDown(window, { key: "[" });
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    // Blocking nested dialog claims Esc first.
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    dialog.remove();

    // With no blocking overlay and outside inputs, Esc closes drilldown.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Back button also closes cleanly.
    rerender(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-run"
          subagents={siblings}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={onSelect}
          onClose={onClose}
        />
      </Provider>,
    );
    fireEvent.click(screen.getByTestId("drilldown-back-btn"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("renders structured transcript (brief, collapsible thinking, tool rail + H250 ToolDiffView, steer bubbles, loadMore) and quotes completed summary to main composer", async () => {
    const store = makeOpenStore();
    rpcMocks.requestSubagentTranscript
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-done",
        available: true,
        running: false,
        next_cursor: "older-cursor-1",
        reset: false,
        rows: [
          {
            row_id: 10,
            role: "assistant",
            row_kind: "message",
            reasoning: "先定位 dashboard.rs 中的轮询间隔\n再核对指数退避上限是否合理",
            text: "已定位到冷启动轮询等待过长。",
          },
          {
            row_id: 11,
            role: "tool",
            row_kind: "message",
            name: "edit_file",
            tool_call_id: "tc-edit-1",
            args: {
              path: "src/process/dashboard.rs",
              old_string: "let poll = 800;",
              new_string: "let poll = 120;",
            },
            content: JSON.stringify({ success: true }),
          },
          {
            row_id: 12,
            role: "user",
            row_kind: "message",
            display_kind: "steer",
            text: "顺便检查一下退避上限",
          },
        ],
      })
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-done",
        available: true,
        running: false,
        next_cursor: null,
        reset: false,
        rows: [
          {
            row_id: 1,
            role: "assistant",
            row_kind: "message",
            text: "更早一页的初始化分析记录",
          },
        ],
      });

    const onClose = vi.fn();
    const onQuoteToMain = vi.fn();

    render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-done"
          subagents={[
            makeSubagent({
              id: "sa-done",
              goal: "对比冷启动链路耗时",
              status: "completed",
              summary: "将首包轮询间隔从 800ms 降到 120ms 可省 1.1s。",
            }),
          ]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={onClose}
          onQuoteToMain={onQuoteToMain}
        />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("drilldown-tool-rail")).toBeTruthy();
    });

    // Brief card
    expect(screen.getByTestId("drilldown-brief-card").textContent).toContain("对比冷启动链路耗时");
    expect(screen.getByTestId("drilldown-subagent-id").textContent).toBe("sa-done");

    // Collapsible thinking block expands on click
    const thinkingToggle = screen.getByTestId("drilldown-thinking-block").querySelector("button")!;
    expect(thinkingToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("drilldown-thinking-body")).toBeNull();
    fireEvent.click(thinkingToggle);
    expect(thinkingToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("drilldown-thinking-body").textContent).toContain(
      "再核对指数退避上限是否合理",
    );

    // H250 ToolDiffView rendered inside tool rail
    const diffView = screen.getByTestId("tool-diff-view");
    expect(diffView.textContent).toContain("let poll = 800;");
    expect(diffView.textContent).toContain("let poll = 120;");

    // Steer bubble rendered distinctly
    expect(screen.getByTestId("drilldown-steer-bubble").textContent).toContain("用户插话");
    expect(screen.getByTestId("drilldown-steer-bubble").textContent).toContain("顺便检查一下退避上限");

    // Load earlier page via loadMore cursor pagination
    fireEvent.click(screen.getByTestId("drilldown-load-more"));
    await waitFor(() => {
      expect(screen.getByText("更早一页的初始化分析记录")).toBeTruthy();
    });
    expect(screen.queryByTestId("drilldown-load-more")).toBeNull();

    // Summary card quote button closes drilldown & prefills main composer
    fireEvent.click(screen.getByRole("button", { name: "在主会话引用此结论" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onQuoteToMain).toHaveBeenCalledWith(expect.stringContaining("对比冷启动链路耗时"));
  });

  it("falls back cleanly to live stream and subagent.tail when session.transcript reports available: false", async () => {
    const store = makeOpenStore();
    rpcMocks.requestSubagentTranscript.mockResolvedValue({
      session_id: "sess-1",
      subagent_id: "sa-old-core",
      available: false,
      running: true,
      next_cursor: null,
      reset: true,
      rows: [],
    });
    rpcMocks.requestSubagentTail.mockResolvedValue({
      subagent_id: "sa-old-core",
      available: true,
      text: "[step 1] cargo check --workspace\nFinished dev profile",
      truncated: true,
    });

    render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-old-core"
          subagents={[
            makeSubagent({
              id: "sa-old-core",
              status: "running",
              stream: [{ at: 1, kind: "tool", text: 'Read File("Cargo.toml")' }],
            }),
          ]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("drilldown-tail-fallback")).toBeTruthy();
    });
    expect(screen.getByTestId("drilldown-stream-fallback").textContent).toContain("Cargo.toml");
    expect(screen.getByTestId("drilldown-tail-fallback").textContent).toContain("Finished dev profile");
    expect(screen.getByTestId("drilldown-tail-fallback").textContent).toContain("已截断");
    expect(screen.getByTestId("drilldown-live-bar")).toBeTruthy();
  });

  it("handles running steer, acceptingSteer=false wind-down, finished continue + -32601 graceful fallback, and synthetic ID read-only guard", async () => {
    const store = makeOpenStore();
    rpcMocks.requestSubagentTranscript.mockResolvedValue({
      session_id: "sess-1",
      subagent_id: "sa-live",
      available: true,
      running: true,
      next_cursor: null,
      reset: false,
      rows: [],
    });
    controlMocks.steer.mockResolvedValueOnce({ status: "queued", subagent_id: "sa-live" });
    controlMocks.continueSubagent
      .mockResolvedValueOnce({
        status: "rejected",
        subagent_id: "sa-fail",
        error: SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE,
        unsupported: true,
      })
      .mockResolvedValueOnce({
        status: "continued",
        subagent_id: "sa-fail",
      });

    const onSubagentContinued = vi.fn();
    const onQuoteToMain = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-live"
          subagents={[makeSubagent({ id: "sa-live", status: "running", acceptingSteer: true })]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={onClose}
          onSubagentContinued={onSubagentContinued}
        />
      </Provider>,
    );

    const input = screen.getByTestId("drilldown-composer-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "只核对网关握手" } });
    fireEvent.click(screen.getByTestId("drilldown-composer-submit"));
    await waitFor(() => {
      expect(controlMocks.steer).toHaveBeenCalledWith("sa-live", "只核对网关握手");
    });
    expect(screen.getByText("插话已排队，将在下一轮工具边界生效。")).toBeTruthy();

    // acceptingSteer === false disables steer input/button while keeping stop button available.
    rerender(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-live"
          subagents={[makeSubagent({ id: "sa-live", status: "running", acceptingSteer: false })]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={onClose}
          onSubagentContinued={onSubagentContinued}
        />
      </Provider>,
    );
    expect((screen.getByTestId("drilldown-composer-input") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId("drilldown-stop-btn") as HTMLButtonElement).disabled).toBe(false);

    // Failed subagent: shows failure recovery card + subagent.continue composer with -32601 fallback & success refresh.
    rerender(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-fail"
          subagents={[
            makeSubagent({
              id: "sa-fail",
              goal: "检查签名耗时",
              status: "failed",
              summary: "stapler validate timeout 90s",
            }),
          ]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={onClose}
          onQuoteToMain={onQuoteToMain}
          onSubagentContinued={onSubagentContinued}
        />
      </Provider>,
    );

    expect(screen.getByTestId("drilldown-failure-card").textContent).toContain("stapler validate timeout 90s");
    fireEvent.click(screen.getByRole("button", { name: "将错误带回主会话" }));
    expect(onQuoteToMain).toHaveBeenCalledWith(expect.stringContaining("stapler validate timeout 90s"));

    const continueInput = screen.getByTestId("drilldown-composer-input") as HTMLInputElement;
    fireEvent.change(continueInput, { target: { value: "跳过联网校验再跑一次" } });
    fireEvent.click(screen.getByTestId("drilldown-composer-submit"));
    await waitFor(() => {
      expect(screen.getByText(SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE)).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("drilldown-composer-submit"));
    await waitFor(() => {
      expect(onSubagentContinued).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText("已恢复子会话上下文并继续执行…")).toBeTruthy();

    // Synthetic ID hides interactive composer & stop button and renders quiet read-only hint.
    rerender(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="delegate-tool:t1:0"
          subagents={[makeSubagent({ id: "delegate-tool:t1:0", status: "running" })]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={onClose}
        />
      </Provider>,
    );
    expect(screen.queryByTestId("drilldown-composer-input")).toBeNull();
    expect(screen.queryByTestId("drilldown-stop-btn")).toBeNull();
    expect(screen.getByTestId("drilldown-readonly-hint")).toBeTruthy();
  });

  it("auto-closes drill-down when sessionId or ownerProfile switches underneath", () => {
    const store = makeOpenStore();
    rpcMocks.requestSubagentTranscript.mockResolvedValue({
      session_id: "sess-1",
      subagent_id: "sa-1",
      available: true,
      running: false,
      next_cursor: null,
      reset: false,
      rows: [],
    });

    const onClose = vi.fn();
    const { rerender } = render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-1"
          subagents={[makeSubagent({ id: "sa-1", profile: "default", status: "completed" })]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={onClose}
        />
      </Provider>,
    );
    expect(onClose).not.toHaveBeenCalled();

    // Switch sessionId -> closes immediately.
    act(() => {
      rerender(
        <Provider store={store}>
          <SubagentDrilldown
            activeId="sa-1"
            subagents={[makeSubagent({ id: "sa-1", profile: "default", status: "completed" })]}
            sessionId="sess-2"
            ownerProfile="default"
            onSelectSubagent={vi.fn()}
            onClose={onClose}
          />
        </Provider>,
      );
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Switch ownerProfile -> closes immediately.
    act(() => {
      rerender(
        <Provider store={store}>
          <SubagentDrilldown
            activeId="sa-1"
            subagents={[makeSubagent({ id: "sa-1", profile: "work", status: "completed" })]}
            sessionId="sess-2"
            ownerProfile="work"
            onSelectSubagent={vi.fn()}
            onClose={onClose}
          />
        </Provider>,
      );
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("ignores stale steer response after switching siblings and disables [/] inside contentEditable", async () => {
    const store = makeOpenStore();
    rpcMocks.requestSubagentTranscript.mockResolvedValue({
      session_id: "sess-1",
      subagent_id: "sa-1",
      available: true,
      running: true,
      next_cursor: null,
      reset: false,
      rows: [],
    });

    let resolveSteer!: (value: unknown) => void;
    controlMocks.steer.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSteer = resolve;
        }),
    );

    const siblings = [
      makeSubagent({ id: "sa-1", goal: "子任务 1", status: "running", taskIndex: 0 }),
      makeSubagent({ id: "sa-2", goal: "子任务 2", status: "running", taskIndex: 1 }),
    ];
    const onSelect = vi.fn();

    const { rerender } = render(
      <Provider store={store}>
        <div contentEditable="true" data-testid="ce-box" />
        <SubagentDrilldown
          activeId="sa-1"
          subagents={siblings}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={onSelect}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    // contentEditable blocks [/] sibling shortcuts
    const ce = screen.getByTestId("ce-box");
    fireEvent.keyDown(ce, { key: "]" });
    expect(onSelect).not.toHaveBeenCalled();

    // Start steer on sa-1, then switch to sa-2 before steer resolves.
    const input = screen.getByTestId("drilldown-composer-input");
    fireEvent.change(input, { target: { value: "只改前端" } });
    fireEvent.click(screen.getByTestId("drilldown-composer-submit"));

    rerender(
      <Provider store={store}>
        <div contentEditable="true" data-testid="ce-box" />
        <SubagentDrilldown
          activeId="sa-2"
          subagents={siblings}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={onSelect}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    await act(async () => {
      resolveSteer({ status: "queued", subagent_id: "sa-1" });
      await Promise.resolve();
    });

    // Stale steer notice from sa-1 must NEVER bleed onto sa-2!
    expect(screen.queryByText("插话已排队，将在下一轮工具边界生效。")).toBeNull();
  });
});
