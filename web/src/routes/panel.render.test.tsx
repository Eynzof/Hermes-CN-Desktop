// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { PanelRoute } from "./panel";

const state = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
  isLoading: false,
}));

vi.mock("@/hooks/use-sessions", () => ({
  useSessions: () => ({
    data: { sessions: state.sessions, total: state.sessions.length },
    isLoading: state.isLoading,
  }),
}));

vi.mock("@/components/panel/panel-composer", () => ({
  PanelComposer: () => <div data-testid="panel-composer" />,
}));

vi.mock("@/components/panel/first-run-checklist", () => ({
  FirstRunChecklist: ({ sessionsCount }: { sessionsCount: number }) =>
    <div data-testid="first-run-checklist">{sessionsCount}</div>,
}));

function makeSession(id: string, title: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  const now = Math.floor(Date.now() / 1000);
  return {
    id,
    title,
    model: "qwen3.8",
    started_at: now - 120,
    ended_at: now - 60,
    last_active: now - 60,
    message_count: 2,
    input_tokens: 100,
    output_tokens: 120,
    estimated_cost_usd: null,
    ...overrides,
  };
}

describe("PanelRoute 首页精简画布", () => {
  afterEach(() => {
    cleanup();
    state.sessions = [];
    state.isLoading = false;
    getDefaultStore().set(chatRuntimeBySessionAtom, {});
  });

  it("已关闭的本地空草稿不计入首次引导和今日完成数", () => {
    state.sessions = [makeSession("local-empty", "", {
      source: "gui", end_reason: "client_close", message_count: 0, input_tokens: 0, output_tokens: 0,
    })];
    render(<MemoryRouter><PanelRoute /></MemoryRouter>);
    expect(screen.getByTestId("first-run-checklist").textContent).toBe("0");
    expect(screen.getByText(/随时可以开始第一件事/)).toBeTruthy();
  });

  it("移除重复的最近对话表格与当前状态卡片，仅保留清爽 Hero + 输入框 + 新手清单", () => {
    state.sessions = [
      makeSession("s-done-1", "已完成的历史对话"),
      makeSession("s-done-2", "另一条历史对话"),
    ];

    render(
      <MemoryRouter initialEntries={["/"]}>
        <PanelRoute />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("home-origami-wing-art")).toBeTruthy();
    expect(screen.getByTestId("panel-composer")).toBeTruthy();
    expect(screen.getByTestId("first-run-checklist")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "最近对话" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "当前状态" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "正在执行" })).toBeNull();
  });

  it("存在活跃运行中的对话时首页不再重复渲染正在执行卡片，保持 Hero 与输入框居中", () => {
    state.sessions = [
      makeSession("s-running", "正在执行的分析任务", { ended_at: null }),
    ];
    getDefaultStore().set(chatRuntimeBySessionAtom, {
      "s-running": { ...createEmptyChatRuntime(1), streamStatus: "streaming" },
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <PanelRoute />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("home-origami-wing-art")).toBeTruthy();
    expect(screen.getByTestId("panel-composer")).toBeTruthy();
    expect(screen.getByText(/1 个对话进行中/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "正在执行" })).toBeNull();
    expect(screen.queryByText("正在执行的分析任务")).toBeNull();
    expect(screen.queryByRole("heading", { name: "最近对话" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "当前状态" })).toBeNull();
  });
});
