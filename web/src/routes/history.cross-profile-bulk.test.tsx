// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { runtime } from "@/lib/runtime";
import { activeProfileAtom } from "@/stores/ui";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { HistoryRoute } from "./history";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  patchJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => getDefaultStore().get(activeProfileAtom),
  useProfiles: () => ({
    data: [{ name: "alpha" }, { name: "beta" }],
    isSuccess: true,
  }),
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

const store = getDefaultStore();

function makeSession(
  id: string,
  title: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id,
    title,
    source: "web",
    model: "claude-opus-4-6",
    started_at: nowSec - 120,
    ended_at: null,
    last_active: nowSec - 60,
    message_count: 3,
    input_tokens: 100,
    output_tokens: 50,
    estimated_cost_usd: null,
    ...overrides,
  };
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
}

describe("HistoryRoute cross-profile 「全部档案」, P0-6 composite keys, #588 bulk archive/unarchive, and H220 mobile badge", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    store.set(activeProfileAtom, "default");
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
  });

  it("shows colliding session_id across profiles in 「全部档案」 and deletes ONLY the selected (profile, session_id)", async () => {
    store.set(activeProfileAtom, "alpha");
    vi.spyOn(runtime, "isManaged").mockReturnValue(true);

    const qc = makeQueryClient();
    const alphaDup = makeSession("dup-1", "Alpha 同名会话", { profile: "alpha" });
    const betaDup = makeSession("dup-1", "Beta 同名会话", {
      profile: "beta",
      initiated_client_kind: "mobile",
    });
    qc.setQueryData(["sessions", "alpha", 200, 0, "all"], {
      sessions: [alphaDup],
      total: 1,
      limit: 200,
      offset: 0,
    });
    qc.setQueryData(["sessions", "beta", 200, 0, "all"], {
      sessions: [betaDup],
      total: 1,
      limit: 200,
      offset: 0,
    });

    transport.fetchJSON.mockImplementation(async (path: string) => {
      if (path.includes("/mutation-snapshot")) {
        return {
          session_id: "dup-1",
          exists: true,
          runtime_revision: 1,
          runtime_generation: 1,
        };
      }
      return { sessions: [], total: 0, limit: 200, offset: 0 };
    });
    transport.deleteJSON.mockResolvedValue({ ok: true });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/history"]}>
          <HistoryRoute />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Switch to 「全部档案」
    fireEvent.click(screen.getByRole("tab", { name: "全部档案" }));
    expect(screen.getByText("Alpha 同名会话")).toBeTruthy();
    expect(screen.getByText("Beta 同名会话")).toBeTruthy();
    expect(screen.getAllByTestId("history-profile-badge").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("手机端").length).toBeGreaterThanOrEqual(1);

    // Enter bulk mode and select ONLY beta/dup-1 (non-active profile with colliding ID)
    fireEvent.click(screen.getByRole("button", { name: "批量操作" }));
    const alphaCheckbox = screen.getByRole("checkbox", { name: /Alpha 同名会话/ });
    const betaCheckbox = screen.getByRole("checkbox", { name: /Beta 同名会话/ });
    fireEvent.click(betaCheckbox);
    expect((betaCheckbox as HTMLInputElement).checked).toBe(true);
    expect((alphaCheckbox as HTMLInputElement).checked).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /删除所选/ }));
    fireEvent.click(screen.getByRole("button", { name: /确认删除/ }));

    await waitFor(() => expect(transport.deleteJSON).toHaveBeenCalledTimes(1));
    const deleteUrl = String(transport.deleteJSON.mock.calls[0]?.[0] ?? "");
    expect(deleteUrl).toContain("/api/sessions/dup-1");
    expect(deleteUrl).toContain("profile=beta");
    expect(deleteUrl).not.toContain("profile=alpha");
    // Alpha's colliding session stays untouched in cache & list
    expect(screen.getByText("Alpha 同名会话")).toBeTruthy();
  });

  it("supports #588 bulk archive (active view) and bulk unarchive (archived view) grouped per profile with partial failure feedback", async () => {
    store.set(activeProfileAtom, "alpha");
    vi.spyOn(runtime, "isManaged").mockReturnValue(true);

    const qc = makeQueryClient();
    const serverByProfile: Record<string, SessionSummary[]> = {
      alpha: [
        makeSession("a-1", "Alpha 待归档", { profile: "alpha", archived: false }),
        makeSession("a-arch", "Alpha 已归档", { profile: "alpha", archived: true }),
      ],
      beta: [
        makeSession("b-1", "Beta 待归档", { profile: "beta", archived: false }),
        makeSession("b-arch", "Beta 已归档", { profile: "beta", archived: true }),
      ],
    };
    qc.setQueryData(["sessions", "alpha", 200, 0, "all"], {
      sessions: serverByProfile.alpha,
      total: 2,
      limit: 200,
      offset: 0,
    });
    qc.setQueryData(["sessions", "beta", 200, 0, "all"], {
      sessions: serverByProfile.beta,
      total: 2,
      limit: 200,
      offset: 0,
    });
    transport.fetchJSON.mockImplementation(async (path: string) => {
      const profile = new URL(path, "http://localhost").searchParams.get("profile") ?? "alpha";
      const list = serverByProfile[profile] ?? [];
      return { sessions: list, total: list.length, limit: 200, offset: 0 };
    });
    transport.postJSON.mockImplementation(async (path: string) => {
      const match = path.match(/\/api\/sessions\/([^/]+)\/archive\?profile=([^&]+)/);
      if (match) {
        const [, sid, prof] = match;
        serverByProfile[prof!] = (serverByProfile[prof!] ?? []).map((row) =>
          row.id === sid ? { ...row, archived: true } : row,
        );
      }
      return { ok: true };
    });
    transport.deleteJSON.mockImplementation(async (path: string) => {
      if (path.includes("b-arch")) throw new Error("HTTP 500: archive locked");
      const match = path.match(/\/api\/sessions\/([^/]+)\/archive\?profile=([^&]+)/);
      if (match) {
        const [, sid, prof] = match;
        serverByProfile[prof!] = (serverByProfile[prof!] ?? []).map((row) =>
          row.id === sid ? { ...row, archived: false } : row,
        );
      }
      return { ok: true };
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/history"]}>
          <HistoryRoute />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "全部档案" }));
    fireEvent.click(screen.getByRole("button", { name: "批量操作" }));
    fireEvent.click(screen.getByRole("button", { name: "全选筛选结果" }));
    fireEvent.click(screen.getByTestId("history-bulk-archive-btn"));

    await waitFor(() => expect(transport.postJSON).toHaveBeenCalledTimes(2));
    const archiveUrls = transport.postJSON.mock.calls.map((c) => String(c[0]));
    expect(archiveUrls).toEqual(
      expect.arrayContaining([
        "/api/sessions/a-1/archive?profile=alpha",
        "/api/sessions/b-1/archive?profile=beta",
      ]),
    );
    await waitFor(() => expect(screen.queryByTestId("history-bulk-archive-btn")).toBeNull());

    // Switch to archived view and run bulk unarchive with partial failure
    fireEvent.click(screen.getByRole("tab", { name: /^已归档/ }));
    fireEvent.click(screen.getByRole("button", { name: "批量操作" }));
    fireEvent.click(screen.getByRole("button", { name: "全选筛选结果" }));
    fireEvent.click(screen.getByTestId("history-bulk-unarchive-btn"));

    await waitFor(() => expect(transport.deleteJSON).toHaveBeenCalledTimes(4));
    const unarchiveUrls = transport.deleteJSON.mock.calls.map((c) => String(c[0]));
    expect(unarchiveUrls).toEqual(
      expect.arrayContaining([
        "/api/sessions/a-1/archive?profile=alpha",
        "/api/sessions/a-arch/archive?profile=alpha",
        "/api/sessions/b-1/archive?profile=beta",
        "/api/sessions/b-arch/archive?profile=beta",
      ]),
    );
    await waitFor(() => {
      expect(screen.getByTestId("history-bulk-feedback").textContent).toContain("已取消归档 3 个对话，1 个失败");
    });
  });

  it("filters mobile sessions via 「手机端」 source chip and degrades cleanly on old Core rows", () => {
    store.set(activeProfileAtom, "alpha");
    vi.spyOn(runtime, "isManaged").mockReturnValue(false);

    const qc = makeQueryClient();
    qc.setQueryData(["sessions", "alpha", 200, 0, "all"], {
      sessions: [
        makeSession("m-1", "手机发起会话", {
          profile: "alpha",
          source: "web",
          initiated_client_kind: "mobile",
        }),
        makeSession("f-1", "飞书群会话", {
          profile: "alpha",
          source: "feishu",
        }),
        makeSession("old-1", "旧内核本地会话", {
          profile: "alpha",
          source: "cli",
        }),
      ],
      total: 3,
      limit: 200,
      offset: 0,
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/history"]}>
          <HistoryRoute />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const mobileFilter = screen.getByRole("radio", { name: /手机端/ });
    fireEvent.click(mobileFilter);

    expect(screen.getByText("手机发起会话")).toBeTruthy();
    expect(screen.queryByText("飞书群会话")).toBeNull();
    expect(screen.queryByText("旧内核本地会话")).toBeNull();
  });
});
