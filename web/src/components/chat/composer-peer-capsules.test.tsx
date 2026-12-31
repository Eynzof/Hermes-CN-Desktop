// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubagentProgress } from "@/stores/subagents";
import type { ComposerTelemetryProps } from "./composer-types";

const controlMocks = vi.hoisted(() => ({
  steer: vi.fn(),
  stop: vi.fn(),
  stopAll: vi.fn(),
  continueSubagent: vi.fn(),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useSubagentControl: () => controlMocks,
}));

import { ComposerPeerCapsules } from "./composer-peer-capsules";

function makeTelemetry(overrides: Partial<ComposerTelemetryProps> = {}): ComposerTelemetryProps {
  return {
    running: false,
    turns: 4,
    steps: 11,
    sessionUsage: {
      model: "anthropic/claude-sonnet-4.6",
      input: 36_200,
      output: 6_600,
      prompt: 36_200,
      completion: 6_600,
      total: 42_800,
      cache_read: 32_200,
      cache_hit_pct: 89,
      avg_tps: 78,
      context_used: 62_400,
      context_max: 200_000,
      context_percent: 31,
    },
    contextUsage: {
      used: 62_400,
      max: 200_000,
      percent: 31,
      model: "anthropic/claude-sonnet-4.6",
    },
    showCompressCommand: true,
    ...overrides,
  };
}

function makeSubagent(overrides: Partial<SubagentProgress> = {}): SubagentProgress {
  const now = Date.now();
  return {
    id: "sa-1",
    parentId: null,
    goal: "核查启动链路耗时",
    model: "claude-sonnet-4.6",
    status: "running",
    taskCount: 1,
    taskIndex: 0,
    startedAt: now - 30_000,
    updatedAt: now - 1_000,
    durationSeconds: 30,
    filesRead: [],
    filesWritten: [],
    stream: [],
    ...overrides,
  };
}

beforeEach(() => {
  controlMocks.steer.mockReset();
  controlMocks.stop.mockReset();
  controlMocks.stopAll.mockReset();
  controlMocks.continueSubagent.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("ComposerPeerCapsules & ComposerSubagentPopover (H272 v3)", () => {
  it("renders ONLY the compact Context micro-capsule when there are zero subagents", () => {
    const { container } = render(
      <ComposerPeerCapsules
        telemetry={makeTelemetry()}
        subagents={{ sessionId: "sess-1", subagents: [] }}
      />,
    );

    expect(screen.queryByTestId("composer-subagent-capsule")).toBeNull();
    expect(screen.queryByTestId("composer-telemetry-ribbon")).toBeNull();
    expect(screen.queryByTestId("telemetry-collapse-btn")).toBeNull();

    const ctxBtn = screen.getByTestId("telemetry-context-capsule");
    expect(ctxBtn.textContent).toContain("上下文");
    expect(ctxBtn.textContent).toContain("31%");
    // No outer token count or expand/collapse chevron.
    expect(ctxBtn.textContent).not.toContain("42.8K");
    expect(ctxBtn.textContent).not.toContain("tok");
    expect(container.querySelector('[data-hermes-icon="ctrl-chevron-down"]')).toBeNull();
    expect(container.querySelector('[data-hermes-icon="ctrl-chevron-up"]')).toBeNull();
  });

  it("renders mixed failed + running + completed state with bespoke ChatSubsessionIcon, triage order, and folded completed items", async () => {
    const now = Date.now();
    const onOpenDetail = vi.fn();
    render(
      <ComposerPeerCapsules
        telemetry={makeTelemetry()}
        subagents={{
          sessionId: "sess-1",
          onOpenSubagentDetail: onOpenDetail,
          subagents: [
            makeSubagent({ id: "done-1", goal: "已完成握手日志", status: "completed", updatedAt: now - 5_000 }),
            makeSubagent({ id: "done-2", goal: "已完成缓存统计", status: "completed", updatedAt: now - 4_000 }),
            makeSubagent({ id: "run-1", goal: "分析桌面端启动链路", status: "running", updatedAt: now - 2_000 }),
            makeSubagent({ id: "run-2", goal: "核查缓存作用域", status: "running", updatedAt: now - 1_500 }),
            makeSubagent({
              id: "err-1",
              goal: "检查 CI 打包与公证耗时",
              status: "failed",
              summary: "codesign 超时 90s",
              updatedAt: now - 1_000,
            }),
          ],
        }}
      />,
    );

    const subCapsule = screen.getByTestId("composer-subagent-capsule");
    expect(subCapsule.getAttribute("data-tone")).toBe("err");
    expect(subCapsule.querySelector('svg[data-hermes-icon="chat-subsession"]')).not.toBeNull();
    expect(subCapsule.textContent).toContain("子会话");
    expect(subCapsule.textContent).toContain("1 异常");
    expect(subCapsule.textContent).toContain("2 运行");

    fireEvent.click(subCapsule);
    const popover = screen.getByTestId("composer-subagent-popover");
    expect(popover).toBeTruthy();

    // Triage ordering: failed first, then running; completed folded under 已完成 (2).
    const items = Array.from(popover.querySelectorAll('[data-testid="subagent-popover-item"]'));
    expect(items.map((el) => el.getAttribute("data-subagent-id"))).toEqual([
      "err-1",
      "run-1",
      "run-2",
    ]);
    expect(screen.queryByText("已完成握手日志")).toBeNull();

    const foldToggle = screen.getByTestId("subagent-popover-completed-toggle");
    expect(foldToggle.textContent).toContain("已完成 (2)");
    fireEvent.click(foldToggle);
    expect(screen.getByText("已完成握手日志")).toBeTruthy();
    expect(screen.getByText("已完成缓存统计")).toBeTruthy();

    // Clicking 打开完整对话 ↗ invokes onOpenSubagentDetail(id) and closes popover.
    fireEvent.click(screen.getByRole("button", { name: "打开完整对话 ↗" }));
    expect(onOpenDetail).toHaveBeenCalledWith("err-1");
    expect(screen.queryByTestId("composer-subagent-popover")).toBeNull();
  });

  it("supports running-only tone, inline steer with status feedback, stop, and stopAll", async () => {
    controlMocks.steer.mockResolvedValueOnce({ status: "queued", subagent_id: "run-1" });
    controlMocks.stop.mockResolvedValueOnce({ found: true, subagent_id: "run-1" });
    controlMocks.stopAll.mockResolvedValueOnce({
      interrupted: 2,
      total: 2,
      subagent_ids: ["run-1", "run-2"],
    });

    const now = Date.now();
    render(
      <ComposerPeerCapsules
        telemetry={makeTelemetry()}
        subagents={{
          sessionId: "sess-1",
          subagents: [
            makeSubagent({ id: "run-1", goal: "审查重连状态机", status: "running", startedAt: now - 40_000 }),
            makeSubagent({ id: "run-2", goal: "审查虚拟滚动", status: "running", startedAt: now - 20_000 }),
          ],
        }}
      />,
    );

    const subCapsule = screen.getByTestId("composer-subagent-capsule");
    expect(subCapsule.getAttribute("data-tone")).toBe("run");
    expect(subCapsule.textContent).toContain("2 运行");

    fireEvent.click(subCapsule);
    const input = screen.getByLabelText("原地插话纠偏");
    fireEvent.change(input, { target: { value: "重点检查 visibilitychange 卸载" } });
    fireEvent.click(screen.getByRole("button", { name: "插话" }));

    await waitFor(() => {
      expect(controlMocks.steer).toHaveBeenCalledWith("run-1", "重点检查 visibilitychange 卸载");
    });
    expect(screen.getByText("插话已排队，将在下一轮工具边界生效。")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    await waitFor(() => {
      expect(controlMocks.stop).toHaveBeenCalledWith("run-1");
    });

    fireEvent.click(screen.getByRole("button", { name: "全部停止" }));
    await waitFor(() => {
      expect(controlMocks.stopAll).toHaveBeenCalledWith(["run-1", "run-2"]);
    });
    expect(screen.getByText("已请求停止 2 个子会话…")).toBeTruthy();
  });

  it("H307-4: renders calm muted done pill and omits inline continue form for finished or failed subagents (directing users to full detail view)", async () => {
    const onOpenDetail = vi.fn();

    render(
      <ComposerPeerCapsules
        telemetry={makeTelemetry()}
        subagents={{
          sessionId: "sess-1",
          onOpenSubagentDetail: onOpenDetail,
          subagents: [
            makeSubagent({ id: "done-1", goal: "基准组 A", status: "completed", summary: "完成" }),
            makeSubagent({ id: "done-2", goal: "实验组 B", status: "completed", summary: "完成" }),
          ],
        }}
      />,
    );

    const subCapsule = screen.getByTestId("composer-subagent-capsule");
    expect(subCapsule.getAttribute("data-tone")).toBe("done");
    expect(subCapsule.textContent).toContain("子会话");
    expect(subCapsule.textContent).toContain("2");
    expect(subCapsule.textContent).not.toContain("异常");
    expect(subCapsule.textContent).not.toContain("运行");

    fireEvent.click(subCapsule);
    expect(screen.queryByLabelText("续聊指令")).toBeNull();
    expect(screen.queryByLabelText("从断点继续指令")).toBeNull();
    expect(screen.queryByRole("button", { name: "续聊" })).toBeNull();
    expect(screen.queryByRole("button", { name: "从断点继续" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "打开完整对话 ↗" }));
    expect(onOpenDetail).toHaveBeenCalledWith("done-1");
  });

  it("enforces strict mutual exclusion between Subagent popover and Context popover", async () => {
    render(
      <ComposerPeerCapsules
        telemetry={makeTelemetry()}
        subagents={{
          sessionId: "sess-1",
          subagents: [makeSubagent({ id: "run-1", status: "running" })],
        }}
      />,
    );

    const subBtn = screen.getByTestId("composer-subagent-capsule");
    const ctxBtn = screen.getByTestId("telemetry-context-capsule");

    await act(async () => {
      fireEvent.click(subBtn);
    });
    expect(screen.getByTestId("composer-subagent-popover")).toBeTruthy();
    expect(document.body.querySelector('[role="dialog"][aria-label="上下文窗口"]')).toBeNull();

    // Opening Context closes Subagent popover.
    await act(async () => {
      fireEvent.click(ctxBtn);
    });
    expect(screen.queryByTestId("composer-subagent-popover")).toBeNull();
    expect(document.body.querySelector('[role="dialog"][aria-label="上下文窗口"]')).not.toBeNull();

    // Opening Subagent closes Context popover.
    await act(async () => {
      fireEvent.click(subBtn);
    });
    expect(screen.getByTestId("composer-subagent-popover")).toBeTruthy();
    expect(document.body.querySelector('[role="dialog"][aria-label="上下文窗口"]')).toBeNull();

    // Pressing Escape closes the open popover cleanly.
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
    expect(screen.queryByTestId("composer-subagent-popover")).toBeNull();
  });

  it("P1-4: allows collapsing the auto-expanded first row without snapping back open, and resets completed fold on session switch", () => {
    const now = Date.now();
    const { rerender } = render(
      <ComposerPeerCapsules
        telemetry={makeTelemetry()}
        subagents={{
          sessionId: "sess-1",
          subagents: [
            makeSubagent({ id: "run-1", goal: "第一条运行中子任务", status: "running", startedAt: now - 20_000 }),
            makeSubagent({ id: "done-1", goal: "已完成子任务", status: "completed", startedAt: now - 30_000 }),
          ],
        }}
      />,
    );

    fireEvent.click(screen.getByTestId("composer-subagent-capsule"));
    // Row 0 auto-expands on initial closed -> open transition.
    expect(screen.getByTestId("subagent-popover-controls")).toBeTruthy();

    // Clicking row 0 toggles it collapsed and keeps it collapsed!
    fireEvent.click(screen.getByRole("button", { name: /第一条运行中子任务/ }));
    expect(screen.queryByTestId("subagent-popover-controls")).toBeNull();

    // Unfold completed items, then switch sessionId -> completed fold resets cleanly.
    fireEvent.click(screen.getByTestId("subagent-popover-completed-toggle"));
    expect(screen.getByText("已完成子任务")).toBeTruthy();

    rerender(
      <ComposerPeerCapsules
        telemetry={makeTelemetry()}
        subagents={{
          sessionId: "sess-2",
          subagents: [
            makeSubagent({ id: "run-2", goal: "会话二运行中任务", status: "running", startedAt: now - 10_000 }),
            makeSubagent({ id: "done-2", goal: "会话二已完成任务", status: "completed", startedAt: now - 15_000 }),
          ],
        }}
      />,
    );
    expect(screen.queryByText("会话二已完成任务")).toBeNull();
  });

  it("P1-5 & P2-9: omits continue form for synthetic delegation:* rows and disables steer when acceptingSteer is false", () => {
    const now = Date.now();
    render(
      <ComposerPeerCapsules
        telemetry={makeTelemetry()}
        subagents={{
          sessionId: "sess-1",
          subagents: [
            makeSubagent({
              id: "delegation:del-42:0",
              goal: "持久失败异步委派",
              status: "failed",
              summary: "timeout 90s",
              startedAt: now - 40_000,
            }),
            makeSubagent({
              id: "sa-winding-down",
              goal: "正在收尾的子任务",
              status: "running",
              acceptingSteer: false,
              startedAt: now - 20_000,
            }),
          ],
        }}
      />,
    );

    fireEvent.click(screen.getByTestId("composer-subagent-capsule"));

    // Row 0 is the synthetic delegation:* row -> auto-expanded, NO continue form, detail trigger still works.
    expect(screen.queryByLabelText("从断点继续指令")).toBeNull();
    expect(screen.queryByRole("button", { name: "从断点继续" })).toBeNull();
    expect(screen.getByRole("button", { name: "打开完整对话 ↗" })).toBeTruthy();

    // Expand running row with acceptingSteer === false -> steer input & submit disabled, stop stays enabled.
    fireEvent.click(screen.getByRole("button", { name: /正在收尾的子任务/ }));
    expect((screen.getByLabelText("原地插话纠偏") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "插话" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "停止" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText("当前子会话正在收尾，暂不接受插话。")).toBeTruthy();
  });

  it("H281b: stacks popover rowTitle/rowSub vertically with >=4px gap and wraps peer capsules cleanly on narrow columns", () => {
    const popoverCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/chat/composer-subagent-popover.module.css"),
      "utf8",
    );
    expect(popoverCss).toMatch(
      /\.rowMain\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*4px;/s,
    );
    expect(popoverCss).toMatch(/\.rowTitle\s*\{[^}]*display:\s*block;/s);
    expect(popoverCss).toMatch(/\.rowSub\s*\{[^}]*display:\s*block;/s);

    const peerCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/chat/composer-peer-capsules.module.css"),
      "utf8",
    );
    expect(peerCss).toMatch(/\.peerRow\s*\{[^}]*flex-wrap:\s*wrap;/s);
    expect(peerCss).toMatch(/\.peerRow\s*\{[^}]*max-width:\s*100%;/s);

    // H307-7: anchor composer top backdrop scrim near composer box lip when peer capsules float above.
    const detailCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/detail.module.css"),
      "utf8",
    );
    expect(detailCss).toContain('[data-testid="composer-peer-capsules"]');
    expect(detailCss).not.toContain('[data-testid="composer-telemetry-ear"]');
    expect(detailCss).toMatch(
      /composer-peer-capsules[\s\S]*?\.composerBackdrop\s*\{[^}]*top:\s*20px;/s,
    );
  });
});
