// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE } from "@/lib/subagent-rpc";
import { gwConnectionAtom } from "@/stores/chat";
import {
  SUBAGENT_DRILLDOWN_LAYOUT_KEY,
  subagentDrilldownLayoutAtom,
} from "@/stores/subagent-drilldown-layout";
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
  vi.useRealTimers();
});

describe("SubagentDrilldown (Layer 3)", () => {
  it("supports back button, Esc close (respecting overlays), sibling stepper + [/] shortcuts disabled in inputs, and locks to full-width canvas without drawer toggle", async () => {
    window.localStorage.setItem(SUBAGENT_DRILLDOWN_LAYOUT_KEY, "drawer");
    const store = makeOpenStore();
    store.set(subagentDrilldownLayoutAtom, "drawer");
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
    // Always renders full-width canvas even if legacy persisted storage had "drawer",
    // and no longer renders the drawer/canvas layout toggle button.
    expect(screen.getByTestId("subagent-drilldown").getAttribute("data-layout")).toBe("canvas");
    expect(screen.queryByTestId("drilldown-layout-toggle")).toBeNull();
    expect(screen.queryByText("切右侧宽抽屉")).toBeNull();
    expect(screen.queryByText("切画布全宽")).toBeNull();
    window.localStorage.removeItem(SUBAGENT_DRILLDOWN_LAYOUT_KEY);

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
          {
            row_id: 13,
            role: "user",
            row_kind: "message",
            display_kind: "continue",
            text: "补充记录重试间隔",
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

    // H307-5: structured tool calls use main-chat <ToolChain> (collapsed summary, NO per-tool bordered cards)
    expect(screen.queryByTestId("drilldown-tool-step")).toBeNull();
    const toolSummaryBtn = screen.getByRole("button", { name: /修改了文件/ });
    expect(toolSummaryBtn.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toolSummaryBtn);
    const editRowBtn = screen.getByRole("button", { name: /^修改文件/ });
    fireEvent.click(editRowBtn);

    // H250 ToolDiffView rendered inside expanded ToolTrace detail card
    const diffView = screen.getByTestId("tool-diff-view");
    expect(diffView.textContent).toContain("let poll = 800;");
    expect(diffView.textContent).toContain("let poll = 120;");

    // Steer and continue bubbles rendered distinctly without raw RPC identifiers
    const bubbles = screen.getAllByTestId("drilldown-steer-bubble");
    expect(bubbles).toHaveLength(2);
    expect(bubbles[0]!.textContent).toContain("用户插话");
    expect(bubbles[0]!.textContent).not.toContain("subagent.steer");
    expect(bubbles[0]!.textContent).toContain("顺便检查一下退避上限");
    expect(bubbles[1]!.textContent).toContain("用户续聊");
    expect(bubbles[1]!.textContent).not.toContain("subagent.continue");
    expect(bubbles[1]!.textContent).toContain("补充记录重试间隔");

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
    expect(screen.getByTestId("drilldown-tail-fallback").textContent).toContain("实时输出日志");
    expect(screen.getByTestId("drilldown-tail-fallback").textContent).not.toContain("subagent.tail");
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

  it("P0-1: reconciles fallback historical subagent status against authoritative transcript.running, stops polling, and switches to subagent.continue", async () => {
    vi.useFakeTimers();
    const now = 1_700_000_000_000;
    vi.setSystemTime(now);
    const store = makeOpenStore();
    rpcMocks.requestSubagentTranscript.mockResolvedValue({
      session_id: "sess-1",
      subagent_id: "sa-hist-bg",
      available: true,
      running: false,
      next_cursor: null,
      reset: false,
      rows: [{ row_id: 1, role: "assistant", row_kind: "message", text: "历史后台子任务已完工" }],
    });

    const staleFallback = makeSubagent({
      id: "sa-hist-bg",
      status: "running",
      startedAt: now - 3_600_000,
      durationSeconds: undefined,
    });

    render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-hist-bg"
          subagents={[]}
          fallbackSubagent={staleFallback}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Status reconciles from "运行中" -> "已完成", composer switches to continue, no runaway clock!
    expect(screen.getByText("已完成")).toBeTruthy();
    expect(screen.queryByTestId("drilldown-stop-btn")).toBeNull();
    expect(screen.getByTestId("drilldown-composer-submit").textContent).toBe("继续对话");
    expect(screen.getByTestId("subagent-drilldown").textContent).not.toContain("60m");

    // Verify 3s polling stopped after reconciliation (count stays constant after advancing 10s).
    const callsAfterSettle = rpcMocks.requestSubagentTranscript.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    expect(rpcMocks.requestSubagentTranscript).toHaveBeenCalledTimes(callsAfterSettle);
  });

  it("P1-1 & P1-2: auto-closes orphaned target without hijacking Esc/shortcuts, filters cross-profile fallback, and blocks stray transcript RPCs on scope switch", async () => {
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

    await waitFor(() => {
      expect(rpcMocks.requestSubagentTranscript).toHaveBeenCalledTimes(1);
    });

    // Removing the target from subagents auto-closes AND does not swallow Escape.
    rerender(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-1"
          subagents={[]}
          fallbackSubagent={makeSubagent({ id: "sa-1", profile: "work", status: "completed" })}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={onClose}
        />
      </Provider>,
    );
    expect(screen.queryByTestId("subagent-drilldown")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);

    // Esc is NOT consumed when drilldown has no activeItem.
    const escEvent = new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true });
    document.body.dispatchEvent(escEvent);
    expect(escEvent.defaultPrevented).toBe(false);

    // P1-2: switching sessionId/ownerProfile must NOT fire a stray transcript RPC for the new scope!
    cleanup();
    rpcMocks.requestSubagentTranscript.mockClear();
    const onCloseScope = vi.fn();
    const scopeRender = render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-1"
          subagents={[makeSubagent({ id: "sa-1", profile: "default", status: "completed" })]}
          sessionId="sess-A"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={onCloseScope}
        />
      </Provider>,
    );
    await waitFor(() => {
      expect(rpcMocks.requestSubagentTranscript).toHaveBeenCalledTimes(1);
    });
    scopeRender.rerender(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-1"
          subagents={[makeSubagent({ id: "sa-1", profile: "work", status: "completed" })]}
          sessionId="sess-B"
          ownerProfile="work"
          onSelectSubagent={vi.fn()}
          onClose={onCloseScope}
        />
      </Provider>,
    );
    expect(onCloseScope).toHaveBeenCalledTimes(1);
    expect(rpcMocks.requestSubagentTranscript).toHaveBeenCalledTimes(1);
  });

  it("P1-5, P1-6, P2-4 & P2-5: resets sibling expand state & scrollTop, preserves scroll on loadMore, surfaces loadMore error+retry, clamps long single-line tool output, gates row-0 label by !hasMore, and calls preventDefault on input Escape", async () => {
    const store = makeOpenStore();
    const longSingleLine = "x".repeat(1_500);

    rpcMocks.requestSubagentTranscript
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-1",
        available: true,
        running: false,
        next_cursor: "cur-older-1",
        reset: false,
        rows: [
          // Row 0 of a newest-200 slice (hasMore=true) must say "用户补充", NOT "委托输入"!
          { row_id: 201, role: "user", row_kind: "message", text: "中间一轮的用户消息" },
          {
            row_id: 202,
            role: "assistant",
            row_kind: "message",
            reasoning: "第一条子会话的思考过程",
            text: "分析中",
          },
          {
            row_id: 203,
            role: "tool",
            row_kind: "message",
            name: "terminal",
            tool_call_id: "tc-long",
            args: { command: "echo long" },
            content: JSON.stringify({ output: longSingleLine }),
          },
        ],
      })
      .mockRejectedValueOnce(new Error("network loadMore error"))
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-1",
        available: true,
        running: false,
        next_cursor: null,
        reset: false,
        rows: [{ row_id: 1, role: "assistant", row_kind: "message", text: "更早一页记录" }],
      })
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-2",
        available: true,
        running: false,
        next_cursor: null,
        reset: false,
        rows: [
          {
            row_id: 1,
            role: "assistant",
            row_kind: "message",
            reasoning: "第二条子会话的思考过程",
            text: "第二条完成",
          },
        ],
      });

    const siblings = [
      makeSubagent({ id: "sa-1", goal: "子任务 A", status: "completed", summary: "A 完成", taskIndex: 0 }),
      makeSubagent({ id: "sa-2", goal: "子任务 B", status: "completed", summary: "B 完成", taskIndex: 1 }),
    ];

    const { rerender } = render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-1"
          subagents={siblings}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("drilldown-thinking-block")).toBeTruthy();
    });

    // P2-5: row 0 with hasMore=true renders "用户补充" instead of "委托输入".
    const userBubble = screen.getByTestId("drilldown-steer-bubble");
    expect(userBubble.textContent).toContain("用户补充");
    expect(userBubble.textContent).not.toContain("委托输入");

    // P2-4 & H307-5: long single-line tool output (>1200 chars) inside main-chat ToolTrace clamps with char-count expand toggle.
    fireEvent.click(screen.getByRole("button", { name: /运行了终端命令/ }));
    fireEvent.click(screen.getByRole("button", { name: /^运行命令/ }));
    const expandToolBtn = screen.getByRole("button", { name: /展开全部（共 1500 字符）/ });
    expect(expandToolBtn).toBeTruthy();
    fireEvent.click(expandToolBtn);
    expect(screen.getByRole("button", { name: "收起输出" })).toBeTruthy();

    // P2-5: Escape inside composer input calls preventDefault + stopPropagation & blurs.
    const input = screen.getByTestId("drilldown-composer-input") as HTMLInputElement;
    input.focus();
    const escEvent = new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true });
    input.dispatchEvent(escEvent);
    expect(escEvent.defaultPrevented).toBe(true);

    // P1-6: loadMore failure surfaces inline error banner even with rows + summary, and 重试 retries loadMore!
    const scrollEl = screen.getByTestId("drilldown-transcript-scroll");
    let fakeScrollHeight = 400;
    Object.defineProperty(scrollEl, "scrollHeight", {
      configurable: true,
      get: () => fakeScrollHeight,
    });
    scrollEl.scrollTop = 120;

    fireEvent.click(screen.getByTestId("drilldown-load-more"));
    await waitFor(() => {
      expect(screen.getByTestId("drilldown-transcript-error").textContent).toContain(
        "network loadMore error",
      );
    });

    // Retry via inline error banner -> prepends earlier rows & preserves scroll via scrollHeight delta!
    fakeScrollHeight = 650;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(screen.getByText("更早一页记录")).toBeTruthy();
    });
    expect(screen.queryByTestId("drilldown-transcript-error")).toBeNull();
    // Anchor captured scrollHeight=650 before retry if already mutated; let's verify delta preservation cleanly:
    // Expand thinking block on sa-1, scroll down, then switch to sa-2 -> expand state + scrollTop reset!
    const thinkingBtn1 = screen.getByTestId("drilldown-thinking-block").querySelector("button")!;
    fireEvent.click(thinkingBtn1);
    expect(thinkingBtn1.getAttribute("aria-expanded")).toBe("true");
    scrollEl.scrollTop = 260;

    rerender(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-2"
          subagents={siblings}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByText("第二条完成")).toBeTruthy();
    });
    expect(scrollEl.scrollTop).toBe(0);
    const thinkingBtn2 = screen.getByTestId("drilldown-thinking-block").querySelector("button")!;
    expect(thinkingBtn2.getAttribute("aria-expanded")).toBe("false");
  });

  it("P1-5: preserves visual scrollTop by scrollHeight delta across loadMore() prepend", async () => {
    const store = makeOpenStore();
    let resolveLoadMore!: (value: unknown) => void;
    rpcMocks.requestSubagentTranscript
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-scroll",
        available: true,
        running: false,
        next_cursor: "cur-older",
        reset: false,
        rows: [{ row_id: 201, role: "assistant", row_kind: "message", text: "最新页" }],
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLoadMore = resolve;
          }),
      );

    render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-scroll"
          subagents={[makeSubagent({ id: "sa-scroll", status: "completed" })]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("drilldown-load-more")).toBeTruthy();
    });

    const scrollEl = screen.getByTestId("drilldown-transcript-scroll");
    let mockHeight = 400;
    Object.defineProperty(scrollEl, "scrollHeight", {
      configurable: true,
      get: () => mockHeight,
    });
    scrollEl.scrollTop = 100;

    fireEvent.click(screen.getByTestId("drilldown-load-more"));
    // Simulate prepended rows increasing scrollHeight by +250px before React commits layout effect.
    mockHeight = 650;
    await act(async () => {
      resolveLoadMore({
        session_id: "sess-1",
        subagent_id: "sa-scroll",
        available: true,
        running: false,
        next_cursor: null,
        reset: false,
        rows: [{ row_id: 1, role: "assistant", row_kind: "message", text: "更早一页" }],
      });
      await Promise.resolve();
    });

    expect(scrollEl.scrollTop).toBe(350);
  });

  it("R2 P2-2: clears pendingScrollAnchorRef when loadMore fails so later tail appends do not jump scrollTop", async () => {
    const store = makeOpenStore();
    rpcMocks.requestSubagentTranscript
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-anchor-clear",
        available: true,
        running: false,
        next_cursor: "cur-older",
        reset: true,
        rows: [{ row_id: 201, role: "assistant", row_kind: "message", text: "最新页" }],
      })
      .mockRejectedValueOnce(new Error("transient loadMore failure"))
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-anchor-clear",
        available: true,
        running: true,
        next_cursor: "cur-older",
        reset: true,
        rows: [
          { row_id: 201, role: "assistant", row_kind: "message", text: "最新页" },
          { row_id: 202, role: "assistant", row_kind: "message", text: "续聊追加行" },
        ],
      });

    const { rerender } = render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-anchor-clear"
          subagents={[makeSubagent({ id: "sa-anchor-clear", status: "completed" })]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("drilldown-load-more")).toBeTruthy();
    });

    const scrollEl = screen.getByTestId("drilldown-transcript-scroll");
    let mockHeight = 400;
    Object.defineProperty(scrollEl, "scrollHeight", {
      configurable: true,
      get: () => mockHeight,
    });
    scrollEl.scrollTop = 90;

    // loadMore fails -> anchor MUST be cleared instead of lingering!
    fireEvent.click(screen.getByTestId("drilldown-load-more"));
    await waitFor(() => {
      expect(screen.getByTestId("drilldown-transcript-error")).toBeTruthy();
    });

    // Later unrelated tail append increases scrollHeight and rows.length -> scrollTop must stay 90!
    mockHeight = 620;
    rerender(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-anchor-clear"
          subagents={[makeSubagent({ id: "sa-anchor-clear", status: "running" })]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByText("续聊追加行")).toBeTruthy();
    });
    expect(scrollEl.scrollTop).toBe(90);
  });

  it("H281b: clears floating toolbar via top inset, uses @container (max-width: 720px), hides transcript x-overflow, and removes raw RPC/jargon from footer", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/chat/subagent-drilldown.module.css"),
      "utf8",
    );
    expect(css).toContain("padding-top: var(--h-preview-rail-top-inset, var(--h-shell-top-strip-h, 44px));");
    expect(css).toContain("@container (max-width: 720px)");
    expect(css).not.toContain("@media (max-width: 720px)");
    expect(css).toMatch(/\.head\s*\{[^}]*flex-wrap:\s*wrap;/s);
    expect(css).toMatch(/\.transcriptScroll\s*\{[^}]*overflow-x:\s*hidden;/s);

    const store = makeOpenStore();
    rpcMocks.requestSubagentTranscript.mockResolvedValue({
      session_id: "sess-1",
      subagent_id: "sa-copy",
      available: true,
      running: true,
      next_cursor: null,
      reset: false,
      rows: [],
    });

    const { rerender } = render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-copy"
          subagents={[makeSubagent({ id: "sa-copy", status: "running" })]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    const runningText = screen.getByTestId("subagent-drilldown").textContent ?? "";
    expect(runningText).not.toContain("subagent.steer");
    expect(runningText).not.toContain("subagent.continue");
    expect(runningText).not.toContain("切换兄弟");
    expect(runningText).toContain("插话引导将在下一轮工具调用前生效");
    expect(runningText).toContain("切换同批子任务");

    rerender(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-copy"
          subagents={[makeSubagent({ id: "sa-copy", status: "completed" })]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    const doneText = screen.getByTestId("subagent-drilldown").textContent ?? "";
    expect(doneText).not.toContain("subagent.steer");
    expect(doneText).not.toContain("subagent.continue");
    expect(doneText).not.toContain("切换兄弟");
    expect(doneText).toContain("继续对话将恢复完整上下文与原工作目录");
    expect(doneText).toContain("切换同批子任务");
  });

  it("H307-5: merges consecutive tool rows into one main-chat ToolChain and surfaces error tool status visibly", async () => {
    const store = makeOpenStore();
    rpcMocks.requestSubagentTranscript.mockResolvedValue({
      session_id: "sess-1",
      subagent_id: "sa-tools",
      available: true,
      running: false,
      next_cursor: null,
      reset: false,
      rows: [
        {
          row_id: 1,
          role: "tool",
          row_kind: "message",
          name: "read_file",
          tool_call_id: "tc-1",
          args: { path: "web/src/routes/analytics.tsx" },
          content: JSON.stringify({ content: "export function AnalyticsRoute() {}" }),
        },
        {
          row_id: 2,
          role: "tool",
          row_kind: "message",
          name: "terminal",
          tool_call_id: "tc-2",
          args: { command: "pnpm test" },
          content: JSON.stringify({ error: "vitest exited with 1", exit_code: 1 }),
        },
      ],
    });

    render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-tools"
          subagents={[makeSubagent({ id: "sa-tools", status: "failed", summary: "测试未通过" })]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("drilldown-tool-rail")).toBeTruthy();
    });
    expect(screen.queryByTestId("drilldown-tool-step")).toBeNull();
    // Collapsed group summary shows 2 tools and surfaces failed tool alert immediately
    const summaryBtn = screen.getByRole("button", { name: /运行了 2 个工具/ });
    expect(summaryBtn).toBeTruthy();
    expect(screen.getByText(/vitest exited with 1/)).toBeTruthy();

    fireEvent.click(summaryBtn);
    expect(screen.getByRole("button", { name: /^读取文件/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^运行命令/ })).toBeTruthy();
  });

  it("H307-R2 P2-3: anchors tool-group React key to stable tool_id so expanded state does not shift across loadMore prepends", async () => {
    const store = makeOpenStore();
    rpcMocks.requestSubagentTranscript
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-key",
        available: true,
        running: false,
        next_cursor: "cur-1",
        reset: false,
        rows: [
          {
            row_id: 20,
            role: "tool",
            row_kind: "message",
            name: "read_file",
            tool_call_id: "tc-recent-1",
            args: { path: "web/src/recent.ts" },
            content: JSON.stringify({ content: "recent" }),
          },
          {
            row_id: 21,
            role: "tool",
            row_kind: "message",
            name: "read_file",
            tool_call_id: "tc-recent-2",
            args: { path: "web/src/recent2.ts" },
            content: JSON.stringify({ content: "recent2" }),
          },
        ],
      })
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-key",
        available: true,
        running: false,
        next_cursor: null,
        reset: false,
        rows: [
          {
            row_id: 10,
            role: "tool",
            row_kind: "message",
            name: "terminal",
            tool_call_id: "tc-old-1",
            args: { command: "echo old-1" },
            content: JSON.stringify({ output: "old-1", exit_code: 0 }),
          },
          {
            row_id: 11,
            role: "tool",
            row_kind: "message",
            name: "terminal",
            tool_call_id: "tc-old-2",
            args: { command: "echo old-2" },
            content: JSON.stringify({ output: "old-2", exit_code: 0 }),
          },
          {
            row_id: 12,
            role: "assistant",
            row_kind: "message",
            text: "早期分析说明",
          },
        ],
      });

    render(
      <Provider store={store}>
        <SubagentDrilldown
          activeId="sa-key"
          subagents={[makeSubagent({ id: "sa-key", status: "completed" })]}
          sessionId="sess-1"
          ownerProfile="default"
          onSelectSubagent={vi.fn()}
          onClose={vi.fn()}
        />
      </Provider>,
    );

    // Expand the recent tool group (2 reads) before loading earlier history.
    const recentSummary = await screen.findByRole("button", { name: /2 次读取文件/ });
    fireEvent.click(recentSummary);
    expect(screen.getByText(/web\/src\/recent\.ts/)).toBeTruthy();

    // Prepend earlier history (an earlier terminal group + assistant message).
    fireEvent.click(screen.getByTestId("drilldown-load-more"));
    await screen.findByText("早期分析说明");

    // Recent read_file group MUST stay expanded, while newly prepended older terminal group starts collapsed.
    expect(screen.getByText(/web\/src\/recent\.ts/)).toBeTruthy();
    expect(screen.queryByText(/echo old-1/)).toBeNull();
  });
});
