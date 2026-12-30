// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import {
  createSessionFolder,
  getSessionFolderId,
  readSessionGroupingState,
} from "@/lib/session-folders";
import { readUncategorizedCollapsed } from "@/lib/session-folders-organize";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { __resetWorkbenchViewPrefsForTests } from "@/lib/workbench-view-prefs";

const mocks = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
  fetchJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: mocks.fetchJSON,
}));

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: () => ({
    data: {
      sessions: mocks.sessions,
      total: mocks.sessions.length,
      limit: 50,
      offset: 0,
    },
    complete: true,
  }),
  prefetchSessionMessages: vi.fn(),
  useArchiveSession: () => ({ mutate: vi.fn() }),
  useUnarchiveSession: () => ({ mutateAsync: vi.fn() }),
  useDeleteSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ setSessionTitle: vi.fn(), resumeSession: vi.fn() }),
}));

vi.mock("@/hooks/use-session-branch", () => ({
  useSessionBranch: () => ({
    branchSession: vi.fn(),
    branchingSessionId: null,
    error: "",
    clearError: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

import { WorkbenchSidebar } from "./workbench-sidebar";

function makeSession(
  id: string,
  title: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id,
    title,
    model: "gemini-4-neon",
    started_at: nowSec - 120,
    ended_at: nowSec - 60,
    last_active: nowSec - 60,
    message_count: 3,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    profile: "default",
    ...overrides,
  };
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

function renderSidebar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/tasks/s1"]}>
        <WorkbenchSidebar />
        <Routes>
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("侧栏未归类分割线、折叠胶囊与一键整理闭环 (H153)", () => {
  afterEach(() => {
    cleanup();
    const store = getDefaultStore();
    store.set(chatRuntimeBySessionAtom, {});
    store.set(subagentsBySessionAtom, {});
    store.set(cliDelegationsBySessionAtom, {});
    __resetUiStoreForTests();
    __resetWorkbenchViewPrefsForTests();
    mocks.sessions = [];
    mocks.fetchJSON.mockReset();
  });

  it("支持点击分割线折叠为「未归类 N」胶囊并持久化、含异常状态提示与新建对话按钮", () => {
    mocks.sessions = [
      makeSession("s1", "Codex 6.3 Astra 降质核验", { end_reason: "interrupted" }),
      makeSession("s2", "Astra 与 Opus 5.6 决策评估"),
      makeSession("s3", "Monoid 远程桌面串流技术调研"),
    ];

    const { unmount } = renderSidebar();
    const divider = screen.getByTestId("uncategorized-divider");
    expect(divider.getAttribute("data-collapsed")).toBe("false");
    expect(screen.getByTitle("Codex 6.3 Astra 降质核验")).toBeTruthy();

    // Collapse by clicking divider hairline area
    fireEvent.click(screen.getByTestId("uncategorized-divider-toggle"));
    expect(screen.getByTestId("uncategorized-divider").getAttribute("data-collapsed")).toBe("true");
    expect(screen.getByTestId("uncategorized-count").textContent).toBe("3");
    expect(screen.getByTestId("uncategorized-alert-badge")).toBeTruthy();
    expect(screen.queryByTitle("Codex 6.3 Astra 降质核验")).toBeNull();
    expect(readUncategorizedCollapsed()).toBe(true);

    // Persists across remount
    unmount();
    renderSidebar();
    expect(screen.getByTestId("uncategorized-divider").getAttribute("data-collapsed")).toBe("true");

    // Clicking '+' starts a new chat without expanding
    fireEvent.click(screen.getByTestId("uncategorized-new-chat-btn"));
    expect(screen.getByTestId("loc").textContent).toBe("/");

    // Clicking chevron expands back (P0-3: uses unified CollapsibleChevron)
    const chevronBtn = screen.getByTestId("uncategorized-chevron-btn");
    const chevronIcon = chevronBtn.querySelector('[data-collapsible-chevron="true"]');
    expect(chevronIcon?.getAttribute("data-open")).toBe("false");
    fireEvent.click(chevronBtn);
    expect(screen.getByTestId("uncategorized-divider").getAttribute("data-collapsed")).toBe("false");
    expect(chevronIcon?.getAttribute("data-open")).toBe("true");
    expect(screen.getByTitle("Codex 6.3 Astra 降质核验")).toBeTruthy();
  });

  it("一键整理支持加载态取消、整理建议编辑勾选、应用归入虚拟文件夹与一键撤销", async () => {
    const existing = createSessionFolder({ name: "Monoid 与 Agent 架构" })!;
    mocks.sessions = [
      makeSession("s1", "Codex 6.3 Astra 降质核验"),
      makeSession("s2", "Astra 与 Opus 5.6 决策评估"),
      makeSession("s3", "Claude-A12 接入 Monoid 规划"),
    ];

    // 1. Test cancel while analyzing (AbortController)
    let capturedSignal: AbortSignal | undefined;
    let resolveDelayed!: (value: unknown) => void;
    mocks.fetchJSON.mockImplementationOnce((_path: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise((resolve) => {
        resolveDelayed = resolve;
      });
    });

    renderSidebar();
    fireEvent.click(screen.getByTestId("uncategorized-organize-btn"));

    expect(screen.getByTestId("uncategorized-organize-btn").getAttribute("data-analyzing")).toBe("true");
    expect(screen.getByTestId("workbench-feedback-toast").textContent).toContain(
      "正在分析对话并生成整理方案…",
    );

    // Cancel mid-flight
    fireEvent.click(screen.getByTestId("uncategorized-organize-btn"));
    expect(capturedSignal?.aborted).toBe(true);
    expect(screen.getByTestId("uncategorized-organize-btn").getAttribute("data-analyzing")).toBeNull();
    expect(screen.queryByTestId("workbench-feedback-toast")).toBeNull();

    // Late resolution after cancel must NOT pop up the modal
    resolveDelayed({
      new_folders: [{ name: "迟到分组", description: "" }],
      moves: [{ session_id: "s1", folder_id: null, new_folder_name: "迟到分组" }],
    });
    await Promise.resolve();
    expect(screen.queryByTestId("organize-sessions-modal")).toBeNull();

    // 2. Full happy path: analyze -> edit name -> uncheck 1 session -> apply -> undo
    mocks.fetchJSON.mockResolvedValueOnce({
      new_folders: [{ name: "Codex 与 Claude 模型配置", description: "模型选型与配置" }],
      moves: [
        { session_id: "s1", folder_id: null, new_folder_name: "Codex 与 Claude 模型配置" },
        { session_id: "s2", folder_id: null, new_folder_name: "Codex 与 Claude 模型配置" },
        { session_id: "s3", folder_id: existing.id, new_folder_name: null },
      ],
      model: "gemini-4-flash",
    });

    fireEvent.click(screen.getByTestId("uncategorized-organize-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("organize-sessions-modal")).toBeTruthy();
    });
    expect(screen.getByTestId("organize-summary-line").textContent).toContain(
      "将整理 3 个对话，新建 1 个文件夹",
    );

    // Inline rename proposed new folder
    const nameInput = screen.getByTestId("organize-new-folder-input-Codex 与 Claude 模型配置");
    fireEvent.change(nameInput, { target: { value: "模型评测与配置" } });

    // Uncheck s2
    fireEvent.click(screen.getByTestId("organize-session-check-s2"));
    expect(screen.getByTestId("organize-summary-line").textContent).toContain(
      "将整理 2 个对话，新建 1 个文件夹",
    );

    // Apply organize
    fireEvent.click(screen.getByTestId("organize-apply-btn"));
    expect(screen.queryByTestId("organize-sessions-modal")).toBeNull();

    const createdFolder = readSessionGroupingState().folders.find(
      (f) => f.name === "模型评测与配置",
    );
    expect(createdFolder).toBeTruthy();
    expect(getSessionFolderId("s1", "default")).toBe(createdFolder!.id);
    expect(getSessionFolderId("s2", "default")).toBeNull();
    expect(getSessionFolderId("s3", "default")).toBe(existing.id);

    // Undo toast appears with inline "撤销" button
    const toast = screen.getByTestId("workbench-feedback-toast");
    expect(toast.textContent).toContain("已整理 2 个对话");
    fireEvent.click(screen.getByTestId("workbench-feedback-toast-action"));

    expect(getSessionFolderId("s1", "default")).toBeNull();
    expect(getSessionFolderId("s3", "default")).toBeNull();
    // Newly created folder is preserved on undo
    expect(
      readSessionGroupingState().folders.some((f) => f.id === createdFolder!.id),
    ).toBe(true);
  });

  it("老内核返回 404 时平滑降级到本地启发式整理并展示说明", async () => {
    mocks.sessions = [
      makeSession("s1", "Codex 6.3 降质核验"),
      makeSession("s2", "Codex 6.3 延迟测试"),
    ];
    mocks.fetchJSON.mockRejectedValueOnce(new Error("HTTP 404: Not Found"));

    renderSidebar();
    fireEvent.click(screen.getByTestId("uncategorized-organize-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("organize-sessions-modal")).toBeTruthy();
    });
    expect(screen.getByTestId("organize-fallback-banner").textContent).toContain(
      "当前内核版本暂不支持",
    );
  });

  it("Item 9: 模型 502/503/504 或网络超时且本地可聚类时直接打开整理建议弹窗；无聚类时显示清晰错误；401/403 严禁降级", async () => {
    // 1. 502 APIConnectionError with groupable sessions -> opens OrganizeSessionsModal with honest fallbackNotice
    mocks.sessions = [
      makeSession("s1", "Strata 模型排障记录", { cwd: "/work/strata" }),
      makeSession("s2", "Strata 接口超时分析", { cwd: "/work/strata" }),
    ];
    mocks.fetchJSON.mockRejectedValueOnce(new Error("HTTP 502: APIConnectionError"));

    renderSidebar();
    fireEvent.click(screen.getByTestId("uncategorized-organize-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("organize-sessions-modal")).toBeTruthy();
    });
    expect(screen.getByTestId("organize-fallback-banner").textContent).toBe(
      "当前模型暂时不可用（连不上或未配置可用模型），已改用本地目录与关键词生成整理建议；也可切到可用模型后重试。",
    );

    // 2. 503 with single unclusterable session -> does NOT open modal, shows explicit error toast
    cleanup();
    mocks.sessions = [makeSession("solo-1", "随便聊聊今天天气")];
    mocks.fetchJSON.mockRejectedValueOnce(new Error("HTTP 503: no provider configured"));

    renderSidebar();
    fireEvent.click(screen.getByTestId("uncategorized-organize-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("workbench-feedback-toast").textContent).toContain("没有可用于整理");
    });
    expect(screen.queryByTestId("organize-sessions-modal")).toBeNull();

    // 3. 401/403 auth failure -> NEVER falls back to local heuristic even with groupable sessions
    cleanup();
    mocks.sessions = [
      makeSession("s1", "Strata 模型排障记录", { cwd: "/work/strata" }),
      makeSession("s2", "Strata 接口超时分析", { cwd: "/work/strata" }),
    ];
    mocks.fetchJSON.mockRejectedValueOnce(new Error("HTTP 401: Unauthorized"));

    renderSidebar();
    fireEvent.click(screen.getByTestId("uncategorized-organize-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("workbench-feedback-toast").textContent).toContain("鉴权已失效");
    });
    expect(screen.queryByTestId("organize-sessions-modal")).toBeNull();
  });
});
