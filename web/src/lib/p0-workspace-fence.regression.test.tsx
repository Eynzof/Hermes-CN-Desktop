// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { runtime } from "@/lib/runtime";
import { activeProfileAtom } from "@/stores/ui";
import { __resetSessionProfilesForTests, noteListedSessions } from "@/lib/session-profile";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { rememberSessionWorkspace } from "@/lib/workspaces";
import { deleteSessionsInBatches, archiveSessionsInBatches } from "@/lib/session-bulk-ops";
import { deleteSessionFenced } from "@/lib/session-mutations";
import { SessionDeleteModal } from "@/components/session-actions/session-delete-modal";
import { HistoryRoute } from "@/routes/history";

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
    data: [{ name: "default" }, { name: "alpha" }],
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
  profile: string,
  title: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id,
    profile,
    title,
    source: "web",
    model: "claude-opus-4-6",
    started_at: nowSec - 120,
    ended_at: null,
    last_active: nowSec - 60,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    ...overrides,
  };
}

function setRuntimeBackend(config: {
  connectionMode: "managed" | "local" | "remote";
  apiBaseUrl?: string;
  gatewayUrl?: string;
  principal?: string;
}) {
  (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
    ...config,
    backendReady: true,
  };
}

describe("P0-3 & P0-4 regressions: workspace scoping, delete modal composite keys, and backend-switch fencing", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
    store.set(activeProfileAtom, "default");
    __resetSessionProfilesForTests();
    __resetUiStoreForTests();
  });

  it("P0-3: /history?workspace=/default in 「全部档案」 isolates bare workspace override from alpha/dup and never selects or deletes alpha/dup", async () => {
    setRuntimeBackend({ connectionMode: "managed" });
    store.set(activeProfileAtom, "default");
    vi.spyOn(runtime, "isManaged").mockReturnValue(true);

    // Legacy bare workspace mapping saved for dup -> /default
    rememberSessionWorkspace("dup", "/default");
    noteListedSessions("default", ["dup"]);
    noteListedSessions("alpha", ["dup"]);

    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    qc.setQueryData(["sessions", "default", 200, 0, "all"], {
      sessions: [makeSession("dup", "default", "Default Dup", { cwd: "/default" })],
      total: 1,
      limit: 200,
      offset: 0,
    });
    qc.setQueryData(["sessions", "alpha", 200, 0, "all"], {
      sessions: [makeSession("dup", "alpha", "Alpha Dup", { cwd: "/alpha" })],
      total: 1,
      limit: 200,
      offset: 0,
    });

    transport.fetchJSON.mockImplementation(async (path: string) => {
      if (path.includes("/mutation-snapshot")) {
        return { session_id: "dup", exists: true, runtime_revision: 1, runtime_generation: 1 };
      }
      return { sessions: [], total: 0, limit: 200, offset: 0 };
    });
    transport.deleteJSON.mockResolvedValue({ ok: true });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/history?workspace=%2Fdefault"]}>
          <HistoryRoute />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "全部档案" }));
    expect(screen.getByText("Default Dup")).toBeTruthy();
    expect(screen.queryByText("Alpha Dup")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "批量操作" }));
    fireEvent.click(screen.getByRole("button", { name: "全选筛选结果" }));
    fireEvent.click(screen.getByRole("button", { name: /删除所选/ }));
    fireEvent.click(screen.getByRole("button", { name: /确认删除/ }));

    await waitFor(() => expect(transport.deleteJSON).toHaveBeenCalledTimes(1));
    expect(String(transport.deleteJSON.mock.calls[0]?.[0])).not.toContain("profile=alpha");
  });

  it("P0-3: SessionDeleteModal uses composite keys without React duplicate-key warnings and shows owning profiles", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <SessionDeleteModal
        sessions={[
          makeSession("dup", "default", "同名对话"),
          makeSession("dup", "alpha", "同名对话"),
        ]}
        deleting={false}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );

    const dupKeyWarnings = errorSpy.mock.calls
      .map((args) => args.join(" "))
      .filter((msg) => msg.includes("same key"));
    expect(dupKeyWarnings).toHaveLength(0);
    expect(screen.getByText("default")).toBeTruthy();
    expect(screen.getByText("alpha")).toBeTruthy();
  });

  it("P0-4: aborts remaining serial delete batch and blocks DELETE between snapshot and write when backend switches", async () => {
    setRuntimeBackend({ connectionMode: "managed" });
    const calls: string[] = [];

    const result = await deleteSessionsInBatches(
      [
        { id: "s1", profile: "default" },
        { id: "s2", profile: "default" },
      ],
      async (id) => {
        calls.push(`${runtime.getConnectionMode()}:${id}`);
        // Backend switches from Managed to Remote right after s1 finishes
        setRuntimeBackend({
          connectionMode: "remote",
          apiBaseUrl: "https://remote-a.example",
        });
      },
    );

    expect(calls).toEqual(["managed:s1"]);
    expect(result.succeededTargets.map((t) => t.id)).toEqual(["s1"]);
    expect(result.failed).toHaveLength(1);
    expect((result as { abortedByConnectionSwitch?: boolean }).abortedByConnectionSwitch).toBe(true);

    // Now test switch BETWEEN snapshot and DELETE on Remote A -> Remote B
    setRuntimeBackend({
      connectionMode: "remote",
      apiBaseUrl: "https://remote-a.example",
    });
    const deleteSpy = vi.fn().mockResolvedValue({ ok: true });
    const fetchSpy = vi.fn(async () => {
      // Backend switches while snapshot is in flight!
      setRuntimeBackend({
        connectionMode: "remote",
        apiBaseUrl: "https://remote-b.example",
      });
      return { session_id: "s3", exists: true, runtime_revision: 2, runtime_generation: 1 };
    });

    await expect(
      deleteSessionFenced("s3", {
        fetchJSON: fetchSpy as unknown as <T>(path: string) => Promise<T>,
        deleteJSON: deleteSpy as unknown as <T>(path: string) => Promise<T>,
      }),
    ).rejects.toThrow(/connection_switched|连接已切换/);
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("P0-4: aborts bulk archive queue when backend switches from Remote to Managed mid-batch", async () => {
    setRuntimeBackend({
      connectionMode: "remote",
      apiBaseUrl: "https://remote-a.example",
    });
    const sent: string[] = [];
    const result = await archiveSessionsInBatches(
      [
        { id: "r1", profile: "default" },
        { id: "r2", profile: "default" },
      ],
      true,
      async (id) => {
        sent.push(`${runtime.getConnectionMode()}:${id}`);
        setRuntimeBackend({ connectionMode: "managed" });
        throw new Error("HTTP 404: Not Found");
      },
    );

    expect(sent).toEqual(["remote:r1"]);
    expect((result as { abortedByConnectionSwitch?: boolean }).abortedByConnectionSwitch).toBe(true);
    expect(result.failed).toHaveLength(2);
  });
});
